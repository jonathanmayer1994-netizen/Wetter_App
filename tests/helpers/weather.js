/** Bausteine für Vorhersagen im Test. Zeiten ohne Zusatz sind Ortszeiten wie bei Open-Meteo. */

/** Stundenstempel ganzer Tage, z. B. `hoursOf('2026-07-01', 2)` für 48 Stunden */
export function hoursOf(firstDay, days = 1, extraHours = 0) {
  const start = Date.parse(`${firstDay}T00:00:00Z`);
  return Array.from({ length: days * 24 + extraHours }, (_, i) => new Date(start + i * 3600000).toISOString().slice(0, 16));
}

/** Reihe zu `time`: fester Wert mit Ausnahmen je Index oder eine Funktion des Index */
export const series = (time, base, exceptions = {}) => time.map((t, i) => (typeof base === 'function' ? base(i, t) : (exceptions[i] ?? base)));

/** Eintrag am Ende der genannten Stunde: So stempelt Open-Meteo Mengen, Böen und Wettercodes. */
export const during = (hours, value) => Object.fromEntries(hours.map((h) => [h + 1, value]));

/** Trockener, ruhiger Tag; einzelne Reihen lassen sich ersetzen. */
export function forecast({ day = '2026-07-01', days = 1, offset = 7200, hourly = {}, daily = {}, ...rest } = {}) {
  const time = hoursOf(day, days, 1);
  const keys = Array.from({ length: days }, (_, d) => new Date(Date.parse(`${day}T00:00:00Z`) + d * 86400000).toISOString().slice(0, 10));
  const calm = {
    temperature_2m: 15, relative_humidity_2m: 60, precipitation: 0, precipitation_probability: 0, weather_code: 1, wind_speed_10m: 8, wind_gusts_10m: 15,
    wind_direction_10m: 270, snowfall: 0, cloud_cover: 20, sunshine_duration: 0, cape: 0, pressure_msl: 1015, uv_index: 0
  };
  const rows = Object.fromEntries(Object.entries(calm).map(([key, value]) => [key, series(time, value)]));
  return {
    utc_offset_seconds: offset,
    hourly: { time, ...rows, is_day: time.map((t) => (Number(t.slice(11, 13)) >= 6 && Number(t.slice(11, 13)) < 21 ? 1 : 0)), ...hourly },
    daily: { time: keys, sunrise: keys.map((k) => `${k}T05:30`), sunset: keys.map((k) => `${k}T21:15`), daylight_duration: keys.map(() => 15.75 * 3600), ...daily },
    ...rest
  };
}

/** Ortszeit als Zeitpunkt, z. B. `at('2026-07-01T14:20')` bei zwei Stunden Vorsprung */
export const at = (local, offset = 7200) => Date.parse(`${local}:00Z`) - offset * 1000;
