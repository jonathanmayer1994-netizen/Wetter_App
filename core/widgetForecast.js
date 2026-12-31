/**
 * BEST WEATHER — Wetter für Widgets, Sperrbildschirm und Siri der iOS-App
 *
 * `npm run build:ios` bündelt dieses Modul als `native/widget.js`. Swift lädt die Daten und führt es ohne WebView aus
 * (JavaScriptCore). Dadurch gelten überall dieselben Regeln und Texte wie in der App. Kein DOM, kein Netzwerk.
 * Die Vorhersage behält Swift einige Stunden, das Radar kommt jedes Mal neu.
 */

import { describeConditions, formatRate, hourAt, weatherAt } from './conditions.js';
import { formatTemp } from './domUtils.js';
import { buildForecastUrl, prepareForecast } from './forecast.js';
import { describeRainCourse, rainStepsFromModel, roundTo5 } from './nowcastEngine.js';
import { describePhase } from './physics/precipAndComfort.js';
import { parsePointRadar, radarRateAt, rainRadarUrl } from './rainRadar.js';
import { locationTimeMs, runningTimeIndex, toLocationClockHM, toLocationDateKey } from './timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Zwei Stunden lang alle 15 Minuten eine Ansicht, danach stündlich. */
const FINE_STEPS = 8;
const LAST_HOUR = 12;
const HOURS_AHEAD = 6;
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** Bildzeichen von Apple zu den Symbolen der App. */
const SYMBOLS = {
  '☀️': 'sun.max.fill', '🌤️': 'cloud.sun.fill', '⛅': 'cloud.sun.fill', '☁️': 'cloud.fill', '🌙': 'moon.stars.fill', '🌙☁️': 'cloud.moon.fill',
  '🌦️': 'cloud.sun.rain.fill', '🌧️': 'cloud.rain.fill', '🌨️': 'cloud.snow.fill', '❄️': 'cloud.snow.fill', '🌫️': 'cloud.fog.fill',
  '⛈️': 'cloud.bolt.rain.fill', '🧊': 'cloud.sleet.fill'
};
const symbolOf = ({ icon, phase }) => (phase === 'sleet' || phase === 'freezing_rain' ? 'cloud.sleet.fill' : SYMBOLS[icon] || 'cloud.fill');

/** Adressen für einen Ort. Gebraucht werden der laufende Tag und die Stunden danach. */
export function widgetUrls({ lat, lon, elevation = null }, nowMs) {
  if (!finite(lat) || !finite(lon)) return null;
  const radar = rainRadarUrl({ lat, lon }, nowMs);
  return { forecast: buildForecastUrl({ lat, lon, elevation }, { isWidget: true }), ...(radar ? { radar } : {}) };
}

/** „Jetzt“ ist die laufende Viertelstunde, auch wenn die Vorhersage schon Stunden alt ist. */
function withRunningQuarter(forecast, nowMs) {
  const time = (forecast?.minutely_15?.time || []).filter((t) => locationTimeMs(t, forecast.utc_offset_seconds) <= nowMs).pop();
  return !time || time === forecast.current?.time ? forecast : { ...forecast, current: { time, interval: 15 * 60 } };
}

/** Regen der nächsten zwei Stunden aus dem Radar, sonst aus dem Wettermodell. */
function rainAt(weather, radar, ms) {
  const clock = (t) => toLocationClockHM(t, weather.utc_offset_seconds);
  const fromRadar = (radar?.steps || []).filter((s) => s.ms > ms - 5 * MINUTE);
  let source = 'radar';
  let steps = fromRadar;
  // Ein Widget steht länger da: Feste Uhrzeiten bleiben richtig, „in etwa 20 Minuten“ nicht
  let course = describeRainCourse(steps, ms, { weather, clock, withMinutes: false });
  // Reicht das Radar nicht mehr eine halbe Stunde voraus, gilt das Modell
  if (!course || steps[steps.length - 1].ms < ms + 30 * MINUTE) {
    source = 'model';
    steps = rainStepsFromModel(weather, ms);
    course = describeRainCourse(steps, ms, { weather, clock, withMinutes: false });
  }
  if (!course) return null;
  const { status, phase, text, startMs, endMs, peak } = course;
  const noun = describePhase(phase).longLabel;
  const near = (t) => clock(roundTo5(t));
  const until = near(steps[steps.length - 1].ms);
  const short = {
    dry: `Trocken bis ${until}`,
    starts: `${noun} ab ${near(startMs)}`,
    stops: `${noun} bis ${near(endMs)}`,
    continues: `${noun} bis nach ${until}`
  }[status];
  const top = Math.max(2.5, peak);
  return {
    status, source, text, short, startMs, endMs,
    lastMs: steps[steps.length - 1].ms,
    peak: peak >= 0.1 ? `bis ${formatRate(peak)}` : null,
    until: `${until} Uhr`,
    stamp: source === 'radar' ? `DWD-Radar ${clock(radar.runMs)} Uhr` : 'Wettermodell',
    bars: steps.map((s) => (s.rate >= 0.1 ? Math.max(0.08, Math.round((s.rate / top) * 100) / 100) : 0))
  };
}

/** Alles, was ein Widget zu einem Zeitpunkt zeigt; null, wenn die Vorhersage ihn nicht abdeckt. */
function viewAt(weather, radar, ms, nowMs, unit) {
  const point = weatherAt(weather, ms, radarRateAt(radar, ms), nowMs);
  if (!point || !finite(point.temp)) return null;
  const degrees = (value) => formatTemp(value, { withUnit: false, unit });
  const { hourly, daily, utc_offset_seconds: offset } = weather;
  const now = describeConditions(point);
  const day = daily.time.findIndex((t) => String(t).slice(0, 10) === toLocationDateKey(ms, offset));
  const first = runningTimeIndex(hourly.time, offset, ms) + 1;
  const hours = [];
  for (let i = first; first > 0 && i < Math.min(hourly.time.length - 1, first + HOURS_AHEAD); i++) {
    const hour = hourAt(hourly, i);
    const state = describeConditions(hour);
    hours.push({
      clock: `${Number(String(hourly.time[i]).slice(11, 13))} Uhr`, symbol: symbolOf(state), label: state.label, temp: degrees(hour.temp),
      chance: hour.pop > 15 ? `${Math.round(hour.pop)} %` : null
    });
  }
  return {
    ms, temp: degrees(point.temp), label: now.label, symbol: symbolOf(now),
    high: day < 0 ? null : degrees(daily.temperature_2m_max?.[day]), low: day < 0 ? null : degrees(daily.temperature_2m_min?.[day]),
    rain: rainAt(weather, radar, ms), hours
  };
}

/** Was Siri sagt, in ganzen Sätzen. */
function speak(place, view) {
  const degrees = (text) => `${text.replace('°', '').replace('-', 'minus ')} Grad`;
  const range = view.high && view.low && view.high !== '–' && view.low !== '–' ? ` Heute liegen die Werte zwischen ${degrees(view.low)} und ${degrees(view.high)}.` : '';
  const { rain } = view;
  return {
    weather: `${place}: ${view.label} bei ${degrees(view.temp)}.${range}${rain && rain.status !== 'dry' ? ` ${rain.text}.` : ''}`,
    rain: rain ? `${place}: ${rain.text}${rain.source === 'model' ? ' laut Wettermodell' : ''}.` : `Für ${place} gibt es gerade keine Angaben zum Regen.`
  };
}

/**
 * Ansichten für die nächsten Stunden; iOS blendet sie zur jeweiligen Zeit ein.
 * @param {{ place: { name: string }, unit?: string, forecast: any, radar?: any, nowMs: number, loadedMs?: number }} input Antworten der
 *   Dienste; loadedMs: wann die Vorhersage geladen wurde
 * @returns {{ place: string, asOf: string, credit: string, entries: any[], spoken: { weather: string, rain: string } } | null} null ohne brauchbare Vorhersage
 */
export function buildWidget({ place, unit = 'celsius', forecast, radar = null, nowMs, loadedMs = nowMs }) {
  const weather = prepareForecast(withRunningQuarter(forecast, nowMs));
  const running = weather ? runningTimeIndex(weather.hourly.time, weather.utc_offset_seconds, nowMs) : -1;
  if (running < 0) return null;
  const rain = radar ? parsePointRadar(radar, nowMs) : null;
  const quarter = Math.floor(nowMs / (15 * MINUTE)) * 15 * MINUTE;
  const hour = locationTimeMs(weather.hourly.time[running], weather.utc_offset_seconds);
  const times = [nowMs];
  for (let i = 1; i <= FINE_STEPS; i++) times.push(quarter + i * 15 * MINUTE);
  for (let h = 3; h <= LAST_HOUR; h++) times.push(hour + h * HOUR);
  const entries = times.map((ms) => viewAt(weather, rain, ms, nowMs, unit)).filter(Boolean);
  if (!entries.length) return null;
  return {
    place: place.name,
    asOf: `${toLocationClockHM(loadedMs, weather.utc_offset_seconds)} Uhr`,
    credit: rain ? 'Open-Meteo · DWD' : 'Open-Meteo',
    entries,
    spoken: speak(place.name, entries[0])
  };
}
