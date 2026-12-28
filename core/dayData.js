/**
 * BEST WEATHER — Ein Kalendertag der Vorhersage
 * Stundenreihen eines Tages und die Wetterlage, die diesen Tag am besten beschreibt. Auch der Push-Dienst
 * nutzt diese Texte, deshalb ohne Zugriff auf Seite oder Speicher.
 */

import { SNOW_CM_PER_MM, glazeLevel, phaseFromCode } from './physics/precipAndComfort.js';
import { getDayHourlyStartIndex } from './timeUtils.js';

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const sum = (values) => values.reduce((total, v) => total + (finite(v) ? v : 0), 0);
const clockToHours = (iso) => {
  const m = /T(\d{2}):(\d{2})/.exec(String(iso || ''));
  return m ? Number(m[1]) + Number(m[2]) / 60 : null;
};
const isSnowCode = (c) => (c >= 71 && c <= 77) || c === 85 || c === 86;

/**
 * Ergänzt die Tageswerte, die sich aus den Stundenwerten ergeben. Mengen, Böen und Wahrscheinlichkeiten stehen am Ende der Stunde, die sie beschreiben;
 * zum Tag gehören deshalb die Einträge von 01:00 bis 24:00 Uhr. Fehlt mehr als ein Fünftel, bleibt der Tageswert leer.
 */
export function summarizeDays(given, hourly) {
  const days = new Map();
  hourly.time.forEach((t, i) => {
    const key = String(t).slice(0, 10);
    if (!days.has(key)) days.set(key, { from: i, hours: 0 });
    days.get(key).hours++;
  });
  const perDay = (key, reduce, shift = 0) => given.time.map((t) => {
    const day = days.get(String(t).slice(0, 10));
    if (!day) return null;
    const values = (hourly[key] || []).slice(day.from + shift, day.from + day.hours + shift).filter(finite);
    return values.length >= day.hours * 0.8 ? reduce(values) : null;
  });
  const max = (v) => Math.max(...v);
  const min = (v) => Math.min(...v);
  const total = (v) => Math.round(v.reduce((a, b) => a + b, 0) * 100) / 100;
  /** Tageswert des Modells, nie milder als die Stundenwerte im Diagramm */
  const withGiven = (key, fromHours, reduce) => fromHours.map((v, d) => {
    const known = [given[key]?.[d], v].filter(finite);
    return known.length ? reduce(known) : null;
  });
  return {
    ...given,
    temperature_2m_max: withGiven('temperature_2m_max', perDay('temperature_2m', max), max),
    temperature_2m_min: withGiven('temperature_2m_min', perDay('temperature_2m', min), min),
    apparent_temperature_max: perDay('apparent_temperature', max),
    apparent_temperature_min: perDay('apparent_temperature', min),
    wind_speed_10m_max: perDay('wind_speed_10m', max),
    uv_index_max: perDay('uv_index', max),
    wind_gusts_10m_max: perDay('wind_gusts_10m', max, 1),
    precipitation_sum: perDay('precipitation', total, 1),
    precipitation_hours: perDay('precipitation', (v) => v.filter((mm) => mm >= 0.1).length, 1),
    precipitation_probability_max: perDay('precipitation_probability', max, 1),
    snowfall_sum: perDay('snowfall', total, 1),
    sunshine_duration: perDay('sunshine_duration', total, 1),
    daylight_duration: given.time.map((_, d) => {
      const seconds = (Date.parse(`${given.sunset?.[d]}:00Z`) - Date.parse(`${given.sunrise?.[d]}:00Z`)) / 1000;
      return Number.isFinite(seconds) ? seconds : null;
    })
  };
}

/**
 * 24 Stunden eines Tages; Eintrag h beschreibt die Zeit von h bis h + 1 Uhr. Temperatur, Wolken und Wind gelten zu Beginn der Stunde.
 * Mengen, Wahrscheinlichkeit, Böen und Wettercode stempelt Open-Meteo mit dem Ende der Stunde, sie stehen deshalb im folgenden Eintrag.
 * Fehlende Werte sind null. Sonnenzeiten als Dezimalstunden der Ortszeit.
 */
export function getDayHours(daily, hourly, dayIndex) {
  const dateKey = String(daily?.time?.[dayIndex] || '').slice(0, 10);
  const start = getDayHourlyStartIndex(dateKey, dayIndex, hourly);
  const isSameDay = (h) => String(hourly?.time?.[start + h] || '').startsWith(dateKey);
  const series = (key, shift = 0) => Array.from({ length: 24 }, (_, h) => (isSameDay(h) && finite(hourly?.[key]?.[start + h + shift]) ? hourly[key][start + h + shift] : null));
  const during = (key) => series(key, 1);
  const sunrise = clockToHours(daily?.sunrise?.[dayIndex]);
  const sunset = clockToHours(daily?.sunset?.[dayIndex]);
  const isUpAtEnd = during('is_day');
  // In der Stunde des Auf- oder Untergangs zählt, was überwiegt
  const isDay = series('is_day').map((v, h) => (v !== null && (v === isUpAtEnd[h] || sunrise === null) ? v === 1 : (sunrise !== null && h + 0.5 >= sunrise && h + 0.5 <= sunset)));
  return {
    dateKey, start, isDay, sunrise, sunset,
    sunriseText: String(daily?.sunrise?.[dayIndex] || '').slice(11, 16) || '–',
    sunsetText: String(daily?.sunset?.[dayIndex] || '').slice(11, 16) || '–',
    temps: series('temperature_2m'), apparent: series('apparent_temperature'), clouds: series('cloud_cover'), humidity: series('relative_humidity_2m'),
    freezing: series('freezing_level_height'), wind: series('wind_speed_10m'),
    sunSec: during('sunshine_duration'), precip: during('precipitation'), pop: during('precipitation_probability'), snow: during('snowfall'),
    codes: during('weather_code'), gusts: during('wind_gusts_10m')
  };
}

/** Gefahr durch gefrierenden Regen je Stunde eines Tages aus `getDayHours`, siehe `glazeLevel`. */
export const glazeByHour = (day) => day.codes.map((code, h) => glazeLevel(code, day.precip[h], day.snow[h]));

/** Sonnenstunden und Anteil an der möglichen Dauer. */
export function getDaySunshine(daily, day, dayIndex) {
  const total = daily?.sunshine_duration?.[dayIndex];
  const seconds = finite(total) ? total : (day.sunSec.some((v) => v !== null) ? sum(day.sunSec) : null);
  const daylight = finite(daily?.daylight_duration?.[dayIndex]) ? daily.daylight_duration[dayIndex] : (day.sunset !== null ? (day.sunset - day.sunrise) * 3600 : null);
  return { hours: seconds === null ? null : seconds / 3600, ratio: seconds !== null && daylight > 0 ? Math.min(1, seconds / daylight) : null };
}

/**
 * Wetterlage des Tages. Maßgeblich sind die hellen Stunden; Glatteis und Gewitter gelten rund um die Uhr.
 * @returns {{ icon: string, label: string, synopNote: string }}
 */
export function describeDay(daily, hourly, dayIndex) {
  const day = getDayHours(daily, hourly, dayIndex);
  const glaze = Math.max(...glazeByHour(day));
  const result = (icon, label, synopNote) => ({
    icon, label, synopNote: glaze === 1 ? `${synopNote}. Gefrierender Sprühregen ist möglich, Wege können vereisen` : synopNote
  });
  if (!day.temps.some((v) => v !== null)) return result('–', 'Keine Daten', 'Für diesen Tag liegt keine Vorhersage vor');

  const bright = day.isDay.map((v, h) => (v ? h : -1)).filter((h) => h >= 0);
  const hours = bright.length ? bright : day.temps.map((_, h) => h);
  const pick = (series, list = hours) => list.map((h) => series[h]);
  const before = day.temps.map((_, h) => h).filter((h) => h < hours[0]);
  const after = day.temps.map((_, h) => h).filter((h) => h > hours[hours.length - 1]);
  const codes = pick(day.codes);

  if (glaze === 2) return result('🌧️', 'Gefrierender Regen', 'Gefrierender Regen: Straßen und Wege können spiegelglatt werden');
  if (day.codes.some((c) => c >= 95)) {
    const hail = day.codes.some((c) => c === 96 || c === 99);
    const isNight = !codes.some((c) => c >= 95);
    return result('⛈️', `${hail ? 'Gewitter und Hagel' : 'Gewitter'}${isNight ? ' nachts' : ''}`, 'Gewitter mit stürmischen Böen möglich');
  }

  const sun = getDaySunshine(daily, day, dayIndex);
  const sunHours = sun.hours ?? 0;
  const ratio = sun.ratio ?? 0;
  const sunText = `${sunHours >= 10 ? Math.round(sunHours) : sunHours.toFixed(1).replace('.', ',')} h Sonne`;
  const isSunny = ratio >= 0.5 || sunHours >= 5;
  const sunIcon = ratio >= 0.7 ? '☀️' : '🌤️';
  const rainSum = finite(daily?.precipitation_sum?.[dayIndex]) ? daily.precipitation_sum[dayIndex] : sum(day.precip);
  const snowSum = finite(daily?.snowfall_sum?.[dayIndex]) ? daily.snowfall_sum[dayIndex] : sum(day.snow);
  const [dayRain, morningRain, eveningRain] = [hours, before, after].map((list) => sum(pick(day.precip, list)));
  const [daySnow, morningSnow, eveningSnow] = [hours, before, after].map((list) => sum(pick(day.snow, list)));

  // Es zählt, was überwiegt
  const snowMm = snowSum / SNOW_CM_PER_MM;
  const liquidMm = Math.max(0, rainSum - snowMm);
  const snowHours = day.snow.filter((v, h) => v > 0 || isSnowCode(day.codes[h])).length;
  const isMixed = Math.min(snowMm, liquidMm) >= 0.5 && Math.min(snowMm, liquidMm) >= 0.25 * (snowMm + liquidMm);
  const phases = day.codes.map((code, h) => (day.precip[h] >= 0.1 ? phaseFromCode(code, { precipMm: day.precip[h], snowCm: day.snow[h] }) : null)).filter(Boolean);
  const isSleet = phases.filter((phase) => phase === 'sleet').length > phases.length / 2;
  const sleet = () => result('🌨️', 'Schneeregen', 'Schnee und Regen vermischt, Glätte möglich');

  if (snowMm >= liquidMm && (snowSum >= 0.2 || snowHours >= 3)) {
    if (isSunny) {
      if ((daySnow < 0.4 && dayRain < 0.8) || morningSnow + eveningSnow >= snowSum * 0.7) {
        return eveningSnow > morningSnow * 1.3 && eveningSnow >= 0.3
          ? result(sunIcon, 'Sonnig, abends Schnee', `Tagsüber ${sunText}, abends oder nachts Schnee`)
          : result(sunIcon, 'Sonnig, nachts Schnee', `Tagsüber ${sunText}, nachts Schnee`);
      }
      return result('🌤️', 'Sonne und Schnee', `${sunText}, dazwischen Schneeschauer`);
    }
    if (ratio >= 0.3) return result('🌨️', 'Sonne und Schnee', 'Sonnige Abschnitte im Wechsel mit Schneeschauern');
    if (snowSum >= 5) return result('❄️', 'Kräftiger Schnee', 'Viel Neuschnee, glatte Straßen');
    if (isSleet) return sleet();
    if (isMixed) return result('🌨️', 'Schnee und Regen', 'Schnee und Regen wechseln sich ab, Glätte möglich');
    if (snowSum >= 1.5 || snowHours >= 5) return result('❄️', 'Schneefall', 'Glatte Straßen und Wege möglich');
    return result('🌨️', codes.some((c) => c === 85 || c === 86) ? 'Schneeschauer' : 'Leichter Schneefall', 'Zeitweise etwas Schnee');
  }

  const wetHours = pick(day.precip).filter((v) => v >= 0.25).length;
  if (rainSum >= 0.3 || wetHours >= 1) {
    const noun = isSleet ? 'Schneeregen' : 'Regen';
    if (isSunny) {
      if ((dayRain < 0.6 && wetHours <= 1) || morningRain + eveningRain >= rainSum * 0.7) {
        return eveningRain > morningRain * 1.3 && eveningRain >= 0.5
          ? result(sunIcon, `Sonnig, abends ${noun}`, `Tagsüber ${sunText}, abends ${noun}`)
          : result(sunIcon, `Sonnig, nachts ${noun}`, `Tagsüber ${sunText}, ${noun} vor allem nachts`);
      }
      return result('🌦️', 'Sonne und Schauer', `${sunText} im Wechsel mit Schauern`);
    }
    if (ratio >= 0.3) return result('🌦️', 'Sonne und Schauer', 'Wechselhaft mit sonnigen Abschnitten');
    if (isSleet) return sleet();
    if (isMixed) return result('🌨️', 'Regen und Schnee', 'Regen und Schnee wechseln sich ab, Glätte möglich');
    if (rainSum >= 20) return result('🌧️', 'Viel Regen', `Etwa ${Math.round(rainSum)} mm Regen`);
    if (wetHours >= 5 || day.precip.filter((v) => v >= 0.25).length >= 7) return result('🌧️', 'Dauerregen', 'Es regnet über viele Stunden');
    if (rainSum >= 2) return result('🌧️', 'Regnerisch', 'Immer wieder Regen');
    return codes.some((c) => c >= 80 && c <= 82)
      ? result('🌦️', 'Regenschauer', 'Dazwischen bleibt es trocken')
      : result('🌧️', 'Leichter Regen', 'Er fällt nur zeitweise');
  }

  const isFog = (h) => day.codes[h] === 45 || day.codes[h] === 48;
  if ([10, 11, 12, 13, 14, 15, 16].filter(isFog).length >= 4 && sunHours < 2) return result('🌫️', 'Dichter Nebel', 'Nebel oder Hochnebel bis in den Nachmittag');
  if ([5, 6, 7, 8, 9].some(isFog) && (ratio >= 0.4 || sunHours >= 3.5)) {
    return result('🌤️', ratio >= 0.65 || sunHours >= 5.5 ? 'Frühnebel, sonnig' : 'Frühnebel, heiter', `Nach dem Frühnebel ${sunText}`);
  }

  const known = pick(day.clouds).filter(finite);
  const clouds = known.length ? sum(known) / known.length : (codes.includes(3) ? 90 : 50);
  if (ratio >= 0.68 || (sunHours >= 5.5 && clouds <= 35) || clouds <= 20) return result('☀️', 'Sonnig', sunText);
  if (ratio >= 0.45 || sunHours >= 4 || clouds <= 50) return result('🌤️', ratio >= 0.6 || sunHours >= 5 ? 'Heiter' : 'Überwiegend heiter', `${sunText} bei lockeren Wolken`);
  if (ratio >= 0.2 || sunHours >= 1.5 || clouds <= 75) return result('⛅', 'Teils wolkig', `Wolken und ${sunText}`);
  if (sunHours >= 0.5 || clouds < 85) return result('⛅', 'Stark bewölkt', 'Meist dichte Wolken, kaum Sonne');
  return result('☁️', 'Bedeckt', 'Geschlossene Wolkendecke');
}
