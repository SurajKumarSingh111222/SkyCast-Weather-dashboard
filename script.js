/* =====================================================================
   SkyCast · script.js
   ---------------------------------------------------------------------
   Sections
     1. Configuration (API key and constants)
     2. DOM references and application state
     3. Error class and fetch helpers
     4. API calls (current weather, forecast, UV index)
     5. Geolocation wrapper
     6. Data processing (grouping forecast into days)
     7. Formatting and unit conversion
     8. Rendering (DOM updates)
     9. UI helpers (loader, messages, theme)
    10. Event handlers and initialisation
   ===================================================================== */


/* ---------- 1. CONFIGURATION ------------------------------------------ */

/*
  =====================================================================
  🔑  PASTE YOUR OPENWEATHERMAP API KEY BETWEEN THE QUOTES BELOW
  ---------------------------------------------------------------------
  1. Create a free account at https://openweathermap.org/api
  2. Copy your key from https://home.openweathermap.org/api_keys
  3. Replace YOUR_OPENWEATHERMAP_API_KEY with it (keep the quotes).
  =====================================================================
*/
const API_KEY = '23b9417fa6a372bf3e7c31ae9b49d91b';

const API_BASE_URL = 'https://api.openweathermap.org/data/2.5';         // Current weather + 5-day/3-hour forecast
const ONE_CALL_URL = 'https://api.openweathermap.org/data/3.0/onecall'; // UV index (One Call API 3.0)
const ICON_BASE_URL = 'https://openweathermap.org/img/wn';

// Keys used for localStorage (remembers last city + unit preference)
const STORAGE_KEYS = {
  lastCity: 'skycast.lastCity',
  unit: 'skycast.unit',
};

const UNITS = {
  METRIC: 'metric',     // °C, km/h, km
  IMPERIAL: 'imperial', // °F, mph, mi
};

const WIND_DIRECTIONS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
];

// Weather groups that look like "fog/haze" and share the mist theme
const MIST_CONDITIONS = ['mist', 'smoke', 'haze', 'dust', 'fog', 'sand', 'ash', 'squall', 'tornado'];


/* ---------- 2. DOM REFERENCES & STATE --------------------------------- */

const $ = (id) => document.getElementById(id);

// Cache DOM elements once so we do not query the page repeatedly
const els = {
  form: $('search-form'),
  input: $('city-input'),
  searchBtn: $('search-btn'),
  locationBtn: $('location-btn'),
  unitButtons: document.querySelectorAll('.unit-btn'),
  chips: document.querySelectorAll('.chip'),
  message: $('message'),
  welcome: $('welcome-state'),
  currentSection: $('current-section'),
  cityName: $('city-name'),
  countryName: $('country-name'),
  dateTime: $('date-time'),
  weatherIcon: $('weather-icon'),
  temperature: $('temperature'),
  condition: $('condition'),
  feelsLike: $('feels-like'),
  tempMax: $('temp-max'),
  tempMin: $('temp-min'),
  detailsSection: $('details-section'),
  detailsGrid: $('details-grid'),
  forecastSection: $('forecast-section'),
  forecastGrid: $('forecast-grid'),
  loader: $('loader'),
  loaderText: $('loader-text'),
};

/*
  Single source of truth for the dashboard.
  Data is stored in metric units. Switching °C/°F only changes how the
  cached data is displayed, so no extra API requests are needed.
*/
const state = {
  unit: UNITS.METRIC,
  current: null,       // raw response from the Current Weather API
  forecast: null,      // processed 5-day forecast (array of days)
  forecastError: null, // error message if the forecast request failed
  uvIndex: null,       // UV index number, or null if unavailable
  todayKey: null,      // 'YYYY-MM-DD' for "today" in the searched city
};

// Incremented on every new request. Used to ignore stale responses when the
// user triggers several searches quickly (a classic race-condition guard).
let latestRequestId = 0;

// Built-in browser API that turns country codes ("GB") into names ("United Kingdom")
const regionNames = 'DisplayNames' in Intl
  ? new Intl.DisplayNames(['en'], { type: 'region' })
  : null;


/* ---------- 3. ERROR CLASS & FETCH HELPERS ---------------------------- */

/** Custom error type for friendly, user-facing messages. */
class WeatherError extends Error {
  constructor(message) {
    super(message);
    this.name = 'WeatherError';
  }
}

/** Returns true when the user has replaced the placeholder API key. */
function isApiKeyConfigured() {
  return typeof API_KEY === 'string'
    && API_KEY.trim() !== ''
    && API_KEY !== 'YOUR_OPENWEATHERMAP_API_KEY';
}

/**
 * Builds a full API URL with query parameters.
 * URLSearchParams takes care of encoding (spaces, commas, etc.).
 */
function buildUrl(baseUrl, params = {}) {
  const url = new URL(baseUrl);
  const allParams = { ...params, appid: API_KEY, units: UNITS.METRIC };
  Object.entries(allParams).forEach(([key, value]) => url.searchParams.set(key, value));
  return url.toString();
}

/**
 * Generic fetch wrapper:
 *  - Catches network failures (no internet, DNS errors, CORS issues).
 *  - Parses the JSON body.
 *  - Converts HTTP error codes into friendly messages.
 */
async function fetchJSON(url, cityLabel = '') {
  let response;
  try {
    response = await fetch(url);
  } catch (networkError) {
    throw new WeatherError('Network error. Please check your internet connection and try again.');
  }

  let data = null;
  try {
    data = await response.json();
  } catch {
    // Response body was not JSON. We still handle the status code below.
  }

  if (!response.ok) {
    throw new WeatherError(describeApiError(response.status, data, cityLabel));
  }
  return data;
}

/** Maps HTTP status codes from OpenWeatherMap to readable messages. */
function describeApiError(status, data, cityLabel) {
  const apiDetail = data?.message ? ` (${data.message})` : '';

  switch (status) {
    case 400:
      return `Bad request${apiDetail}. Please check what you entered.`;
    case 401:
      return 'Invalid API key. Check the key in script.js. New keys can take up to 2 hours to activate.';
    case 404:
      return cityLabel
        ? `City ${cityLabel} was not found. Check the spelling or try "City, CountryCode" (e.g. "Paris, FR").`
        : 'Location not found.';
    case 429:
      return 'Too many requests. You have reached the API rate limit. Please wait a minute and try again.';
    default:
      return status >= 500
        ? 'The weather service is temporarily unavailable. Please try again later.'
        : `Unexpected API error (HTTP ${status})${apiDetail}.`;
  }
}


/* ---------- 4. API CALLS ---------------------------------------------- */

/** Current weather. Pass either { q: 'London' } or { lat, lon }. */
async function fetchCurrentWeather(params, cityLabel = '') {
  return fetchJSON(buildUrl(`${API_BASE_URL}/weather`, params), cityLabel);
}

/** 5-day / 3-hour forecast (40 entries, every 3 hours). */
async function fetchForecast(lat, lon) {
  return fetchJSON(buildUrl(`${API_BASE_URL}/forecast`, { lat, lon }));
}

/**
 * UV index (One Call API 3.0). This needs a subscription on OpenWeatherMap.
 * If it fails, we return null and the UI shows "N/A" instead of breaking.
 */
async function fetchUvIndex(lat, lon) {
  try {
    const data = await fetchJSON(
      buildUrl(ONE_CALL_URL, { lat, lon, exclude: 'minutely,hourly,daily,alerts' })
    );
    return typeof data?.current?.uvi === 'number' ? data.current.uvi : null;
  } catch (error) {
    console.info(`UV index unavailable: ${error.message}`);
    return null;
  }
}


/* ---------- 5. GEOLOCATION -------------------------------------------- */

/**
 * Wraps the callback-based Geolocation API in a Promise so it works with async/await.
 * Resolves with the coords object { latitude, longitude, ... }.
 */
function getCurrentPosition() {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) {
      reject(new WeatherError('Your browser does not support geolocation. Please search for a city instead.'));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => resolve(position.coords),
      (error) => reject(new WeatherError(describeGeoError(error))),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 5 * 60 * 1000 }
    );
  });
}

/** Turns GeolocationPositionError codes into helpful messages. */
function describeGeoError(error) {
  switch (error.code) {
    case 1: // PERMISSION_DENIED
      return 'Location permission was denied. Allow location access in your browser settings, or search for a city instead.';
    case 2: // POSITION_UNAVAILABLE
      return 'Your location could not be determined. Please try again or search manually.';
    case 3: // TIMEOUT
      return 'Getting your location timed out. Please try again.';
    default:
      return 'An unknown error occurred while getting your location.';
  }
}


/* ---------- 6. DATA PROCESSING ---------------------------------------- */

/**
 * The forecast API returns 3-hour slots. This groups them by local date and
 * returns one summary per day: min/max temperature and a representative icon.
 */
function summarizeDailyForecast(forecastData, todayKey) {
  const offset = forecastData.city?.timezone ?? 0; // seconds from UTC for the searched city
  const days = new Map();

  forecastData.list.forEach((entry) => {
    // Shift the timestamp by the city's offset. Then the UTC getters
    // return the city's local date and time, not the viewer's.
    const local = new Date((entry.dt + offset) * 1000);
    const key = local.toISOString().slice(0, 10); // 'YYYY-MM-DD'
    const hour = local.getUTCHours();

    if (!days.has(key)) {
      days.set(key, {
        key,
        date: local,
        min: Infinity,
        max: -Infinity,
        icon: '',
        description: '',
        bestHourGap: Infinity,
      });
    }

    const day = days.get(key);
    day.min = Math.min(day.min, entry.main.temp_min);
    day.max = Math.max(day.max, entry.main.temp_max);

    // Use the slot closest to midday to represent the day's weather
    const gapToNoon = Math.abs(hour - 12);
    if (gapToNoon < day.bestHourGap) {
      day.bestHourGap = gapToNoon;
      day.icon = entry.weather[0].icon;
      day.description = entry.weather[0].description;
    }
  });

  return [...days.values()]
    .slice(0, 5)                                    // keep five days
    .map((day) => ({ ...day, isToday: day.key === todayKey }));
}

/** Returns 'YYYY-MM-DD' for a Unix timestamp in the city's timezone. */
function getLocalDateKey(unixSeconds, offsetSeconds) {
  return new Date((unixSeconds + offsetSeconds) * 1000).toISOString().slice(0, 10);
}


/* ---------- 7. FORMATTING & UNIT CONVERSION --------------------------- */

const celsiusToFahrenheit = (c) => (c * 9) / 5 + 32;

/** Converts a Celsius value to the currently selected unit. */
function convertTemp(celsius, unit) {
  return unit === UNITS.IMPERIAL ? celsiusToFahrenheit(celsius) : celsius;
}

/** e.g. 21.6 → "22°C" or "71°F" */
function formatTemp(celsius, unit) {
  const symbol = unit === UNITS.IMPERIAL ? 'F' : 'C';
  return `${Math.round(convertTemp(celsius, unit))}°${symbol}`;
}

/** API gives m/s. Metric shows km/h, imperial shows mph. */
function formatWindSpeed(metersPerSecond, unit) {
  if (typeof metersPerSecond !== 'number') return 'N/A';
  return unit === UNITS.IMPERIAL
    ? `${(metersPerSecond * 2.23694).toFixed(1)} mph`
    : `${(metersPerSecond * 3.6).toFixed(1)} km/h`;
}

/** API gives meters. Metric shows km, imperial shows miles. */
function formatVisibility(meters, unit) {
  if (typeof meters !== 'number') return 'N/A';
  return unit === UNITS.IMPERIAL
    ? `${(meters / 1609.344).toFixed(1)} mi`
    : `${(meters / 1000).toFixed(1)} km`;
}

/** Converts degrees (0–360) into a compass label such as "NW (315°)". */
function formatWindDirection(degrees) {
  if (typeof degrees !== 'number') return 'N/A';
  const index = Math.round(degrees / 22.5) % 16;
  return `${WIND_DIRECTIONS[index]} (${Math.round(degrees)}°)`;
}

/** Full local date and time for the searched city. */
function formatLocalDateTime(unixSeconds, offsetSeconds) {
  return new Date((unixSeconds + offsetSeconds) * 1000).toLocaleString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC', // the timestamp is already shifted to city time
  });
}

/** Local clock time such as "6:42 AM" for sunrise and sunset. */
function formatTime(unixSeconds, offsetSeconds) {
  return new Date((unixSeconds + offsetSeconds) * 1000).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

function formatWeekday(date) {
  return date.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
}

function formatShortDate(date) {
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** "scattered clouds" → "Scattered Clouds" */
function titleCase(text = '') {
  return text.replace(/\b\w/g, (char) => char.toUpperCase());
}

/** Country code → full name, e.g. "GB" → "United Kingdom". */
function getCountryName(code) {
  if (!code) return '';
  try {
    return regionNames ? regionNames.of(code) : code;
  } catch {
    return code;
  }
}

/** Icon URL, e.g. "10d" → https://openweathermap.org/img/wn/10d@2x.png */
function iconUrl(iconCode, size = '2x') {
  return `${ICON_BASE_URL}/${iconCode}@${size}.png`;
}

/** Chooses a background theme from the condition and day or night icon. */
function getThemeName(conditionMain, iconCode) {
  const condition = conditionMain.toLowerCase();
  const isNight = iconCode.endsWith('n');

  if (condition === 'thunderstorm') return 'storm';
  if (condition === 'drizzle' || condition === 'rain') return 'rain';
  if (condition === 'snow') return 'snow';
  if (MIST_CONDITIONS.includes(condition)) return 'mist';
  if (condition === 'clouds') return isNight ? 'night' : 'cloudy';
  return isNight ? 'night' : 'clear';
}

/** Describes the UV index level and colour. */
function describeUv(uv) {
  if (typeof uv !== 'number') {
    return { value: 'N/A', label: 'Needs One Call plan', cls: '' };
  }
  const value = uv.toFixed(1);
  if (uv < 3)  return { value, label: 'Low',       cls: 'uv-low' };
  if (uv < 6)  return { value, label: 'Moderate',  cls: 'uv-moderate' };
  if (uv < 8)  return { value, label: 'High',      cls: 'uv-high' };
  if (uv < 11) return { value, label: 'Very High', cls: 'uv-very-high' };
  return { value, label: 'Extreme', cls: 'uv-extreme' };
}

/** Escapes text before inserting it with innerHTML to prevent XSS. */
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}


/* ---------- 8. RENDERING (DOM UPDATES) -------------------------------- */

/** Shows or hides sections based on whether we have data. */
function renderDashboard() {
  const { current } = state;

  if (!current) {
    els.welcome.classList.remove('hidden');
    els.currentSection.classList.add('hidden');
    els.detailsSection.classList.add('hidden');
    els.forecastSection.classList.add('hidden');
    return;
  }

  const condition = current.weather[0];
  document.body.dataset.theme = getThemeName(condition.main, condition.icon);

  els.welcome.classList.add('hidden');
  els.currentSection.classList.remove('hidden');
  els.detailsSection.classList.remove('hidden');
  els.forecastSection.classList.remove('hidden');

  renderCurrentWeather();
  renderDetails();
  renderForecast();
}

/** Hero card: city, country, date, icon, temperature, and condition. */
function renderCurrentWeather() {
  const d = state.current;
  const unit = state.unit;
  const condition = d.weather[0];

  els.cityName.textContent = d.name || 'Unknown location';
  els.countryName.textContent = getCountryName(d.sys?.country);
  els.dateTime.textContent = formatLocalDateTime(d.dt, d.timezone);

  els.weatherIcon.src = iconUrl(condition.icon, '4x');
  els.weatherIcon.alt = titleCase(condition.description);

  els.temperature.textContent = formatTemp(d.main.temp, unit);
  els.condition.textContent = titleCase(condition.description);
  els.feelsLike.textContent = formatTemp(d.main.feels_like, unit);
  els.tempMax.textContent = formatTemp(d.main.temp_max, unit);
  els.tempMin.textContent = formatTemp(d.main.temp_min, unit);

  document.title = `${d.name} · SkyCast`;
}

/** Builds the detail cards (humidity, wind, pressure, UV, sunrise, etc.). */
function renderDetails() {
  const { current: d, unit, uvIndex } = state;
  const uv = describeUv(uvIndex);

  const cards = [
    { icon: '💧', label: 'Humidity',       value: `${d.main.humidity}%` },
    { icon: '💨', label: 'Wind Speed',     value: formatWindSpeed(d.wind?.speed, unit) },
    { icon: '🧭', label: 'Wind Direction', value: formatWindDirection(d.wind?.deg) },
    { icon: '🌡️', label: 'Pressure',       value: `${d.main.pressure} hPa` },
    { icon: '👁️', label: 'Visibility',     value: formatVisibility(d.visibility, unit) },
    { icon: '☁️', label: 'Cloud Cover',    value: `${d.clouds?.all ?? 0}%` },
    { icon: '🔆', label: 'UV Index',       value: uv.value, sub: uv.label, subClass: uv.cls },
    { icon: '🌅', label: 'Sunrise',        value: formatTime(d.sys.sunrise, d.timezone) },
    { icon: '🌇', label: 'Sunset',         value: formatTime(d.sys.sunset, d.timezone) },
  ];

  els.detailsGrid.innerHTML = cards.map(renderDetailCard).join('');
}

/** Returns the HTML for one detail card. */
function renderDetailCard({ icon, label, value, sub = '', subClass = '' }) {
  return `
    <article class="card detail-card">
      <span class="detail-icon" aria-hidden="true">${icon}</span>
      <div>
        <p class="detail-label">${escapeHTML(label)}</p>
        <p class="detail-value">${escapeHTML(value)}</p>
        ${sub ? `<p class="detail-sub ${subClass}">${escapeHTML(sub)}</p>` : ''}
      </div>
    </article>`;
}

/** Builds the 5-day forecast cards. */
function renderForecast() {
  const { forecast, forecastError, todayKey, unit } = state;

  if (!forecast) {
    els.forecastGrid.innerHTML = `
      <p class="empty-note">${escapeHTML(forecastError || 'Forecast is unavailable right now.')}</p>`;
    return;
  }

  els.forecastGrid.innerHTML = forecast.map((day) => `
    <article class="card forecast-card">
      <h3 class="forecast-day">${day.isToday ? 'Today' : escapeHTML(formatWeekday(day.date))}</h3>
      <p class="forecast-date">${escapeHTML(formatShortDate(day.date))}</p>
      <img
        class="forecast-icon"
        src="${iconUrl(day.icon, '2x')}"
        alt="${escapeHTML(titleCase(day.description))}"
        width="72" height="72" loading="lazy"
      />
      <p class="forecast-desc">${escapeHTML(titleCase(day.description))}</p>
      <div class="forecast-temps">
        <span class="max" title="Maximum">▲ ${formatTemp(day.max, unit)}</span>
        <span class="min" title="Minimum">▼ ${formatTemp(day.min, unit)}</span>
      </div>
    </article>`).join('');
}


/* ---------- 9. UI HELPERS --------------------------------------------- */

/** Shows or hides the loading overlay and disables the action buttons. */
function setLoading(isLoading, text = 'Fetching weather data…') {
  els.loader.classList.toggle('hidden', !isLoading);
  els.loaderText.textContent = text;
  els.searchBtn.disabled = isLoading;
  els.locationBtn.disabled = isLoading;
}

/** Displays a message. type is 'error', 'info', or 'success'. */
function showMessage(text, type = 'info') {
  els.message.textContent = text;
  els.message.className = `message ${type}`;
}

function hideMessage() {
  els.message.textContent = '';
  els.message.className = 'message hidden';
}

/** Keeps the unit buttons' visual and ARIA state in sync. */
function syncUnitButtons() {
  els.unitButtons.forEach((button) => {
    const isActive = button.dataset.unit === state.unit;
    button.classList.toggle('active', isActive);
    button.setAttribute('aria-pressed', String(isActive));
  });
}


/* ---------- 10. CORE REQUEST FLOW & EVENT HANDLERS -------------------- */

/**
 * Runs a weather request and handles the loader, errors, and rendering.
 *  - loadingText: text shown in the overlay
 *  - task: async function that returns the current-weather data
 * Returns true on success, false otherwise.
 */
async function runWeatherRequest(loadingText, task) {
  if (!isApiKeyConfigured()) {
    showMessage('⚠️ API key not set. Open script.js and paste your OpenWeatherMap key into API_KEY.', 'error');
    return false;
  }

  const requestId = ++latestRequestId;
  setLoading(true, loadingText);
  hideMessage();

  try {
    // Step 1: current weather (required)
    const current = await task();
    if (requestId !== latestRequestId) return false; // a newer search has started

    // Step 2: forecast and UV index in parallel (both optional)
    const { lat, lon } = current.coord;
    const [forecastResult, uvResult] = await Promise.allSettled([
      fetchForecast(lat, lon),
      fetchUvIndex(lat, lon),
    ]);
    if (requestId !== latestRequestId) return false;

    // Step 3: store the results and render
    const todayKey = getLocalDateKey(current.dt, current.timezone);

    state.current = current;
    state.todayKey = todayKey;
    state.forecast = forecastResult.status === 'fulfilled'
      ? summarizeDailyForecast(forecastResult.value, todayKey)
      : null;
    state.forecastError = forecastResult.status === 'rejected'
      ? forecastResult.reason?.message
      : null;
    state.uvIndex = uvResult.status === 'fulfilled' ? uvResult.value : null;

    renderDashboard();
    return true;
  } catch (error) {
    if (requestId === latestRequestId) {
      const message = error instanceof WeatherError
        ? error.message
        : `Something went wrong: ${error.message}`;
      showMessage(`❌ ${message}`, 'error');
      console.error(error);
    }
    return false;
  } finally {
    if (requestId === latestRequestId) setLoading(false);
  }
}

/** Searches weather by city name. */
async function searchCity(rawInput) {
  const city = rawInput.trim();

  if (!city) {
    showMessage('👋 Please type a city name in the search bar first.', 'info');
    els.input.focus();
    return;
  }

  const success = await runWeatherRequest(
    `Fetching weather for ${city}…`,
    () => fetchCurrentWeather({ q: city }, `"${city}"`)
  );

  // Remember the city only after a successful search
  if (success) {
    els.input.value = city;
    localStorage.setItem(STORAGE_KEYS.lastCity, city);
  }
}

/** Uses the browser's geolocation to fetch weather for the user's coordinates. */
async function searchByLocation() {
  await runWeatherRequest('Detecting your location…', async () => {
    const coords = await getCurrentPosition();
    els.loaderText.textContent = 'Fetching weather for your location…';
    return fetchCurrentWeather({
      lat: coords.latitude.toFixed(4),
      lon: coords.longitude.toFixed(4),
    });
  });
}

/**
 * Switches between °C and °F.
 * No API call is made. The cached data is re-rendered with the new unit.
 */
function setUnit(unit) {
  if (unit === state.unit) return;

  state.unit = unit;
  localStorage.setItem(STORAGE_KEYS.unit, unit);
  syncUnitButtons();

  if (state.current) renderDashboard();
}

/** Sets up event listeners, restores saved preferences, and loads the last city. */
function init() {
  // Restore saved unit preference
  const savedUnit = localStorage.getItem(STORAGE_KEYS.unit);
  if (savedUnit === UNITS.METRIC || savedUnit === UNITS.IMPERIAL) {
    state.unit = savedUnit;
  }
  syncUnitButtons();

  // Search form: handles both the Search button click and the Enter key
  els.form.addEventListener('submit', (event) => {
    event.preventDefault();
    searchCity(els.input.value);
  });

  // Escape clears the search box
  els.input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') els.input.value = '';
  });

  els.locationBtn.addEventListener('click', searchByLocation);

  els.unitButtons.forEach((button) => {
    button.addEventListener('click', () => setUnit(button.dataset.unit));
  });

  // Popular-city chips on the welcome card
  els.chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      els.input.value = chip.dataset.city;
      searchCity(chip.dataset.city);
    });
  });

  // Warn early if the API key is missing
  if (!isApiKeyConfigured()) {
    showMessage('⚠️ API key not set. Open script.js and paste your OpenWeatherMap key into API_KEY.', 'error');
  }

  // Reload the last searched city, if there is one
  const lastCity = localStorage.getItem(STORAGE_KEYS.lastCity);
  if (lastCity) {
    els.input.value = lastCity;
    searchCity(lastCity);
  }
}

document.addEventListener('DOMContentLoaded', init);