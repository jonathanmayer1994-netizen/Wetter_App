/**
 * BEST WEATHER — Täglicher Bericht
 *
 * Zwei Zeilen für den Sperrbildschirm: oben Wetterlage, Temperatur und Sonne, darunter Niederschlag und
 * was heute auffällt. Jede Angabe stammt aus der Vorhersage; was fehlt, wird weggelassen. Läuft
 * unverändert in App und Push-Dienst, deshalb ohne Zugriff auf die Seite.
 */

import { snowLineWhenWet } from './alpinePhysics.js';
import { describeDay, getDayHours, getDaySunshine, glazeByHour } from './dayData.js';
import { describeUv, finite, formatNumber } from './metrics.js';
import { describePollenOutlook } from './pollenEngine.js';

const WAKING_HOURS = [6, 22];
const sum = (values) => values.reduce((total, v) => total + (finite(v) ? v : 0), 0);

/** "6 h Sonne, vor allem vormittags" */
function describeSunshine(daily, day, dayIndex) {
  const { hours } = getDaySunshine(daily, day, dayIndex);
  if (hours === null) return null;
  if (hours < 1) return 'kaum Sonne';
  const known = sum(day.sunSec);
  const morningShare = hours >= 2 && known > 0 ? sum(day.sunSec.slice(0, 13)) / known : 0.5;
  const when = morningShare >= 0.75 ? ', vor allem vormittags' : (morningShare <= 0.25 ? ', vor allem nachmittags' : '');
  return `${Math.round(hours)} h Sonne${when}`;
}

/** Die drei nassesten Stunden, wenn darin der größte Teil fällt. */
function wettestSpan(precip, total) {
  let best = { start: 0, amount: 0 };
  for (let h = 0; h <= 21; h++) {
    const amount = sum(precip.slice(h, h + 3));
    if (amount > best.amount) best = { start: h, amount };
  }
  return total >= 1 && best.amount >= total * 0.6 ? `, vor allem von ${best.start} bis ${best.start + 3} Uhr` : '';
}

/** Schneefallgrenze in den nassen Stunden, wenn sie über dem Ort und noch in Reichweite der Berge liegt. */
function describeSnowLine(hourly, day, placeElevation) {
  const range = snowLineWhenWet(hourly, day.start + WAKING_HOURS[0], day.start + WAKING_HOURS[1]);
  if (!range || !(placeElevation >= 400)) return null;
  const line = Math.round(range.min / 50) * 50;
  return line > placeElevation + 100 && line <= 2000 ? `Schnee ab etwa ${formatNumber(line)} m` : null;
}

function describePrecipitation(daily, hourly, day, dayIndex, placeElevation) {
  const total = daily.precipitation_sum?.[dayIndex];
  if (!finite(total)) return [];
  const pop = daily.precipitation_probability_max?.[dayIndex];
  const chance = finite(pop) ? `, Risiko ${Math.round(pop)} %` : '';
  if (total < 0.3) return [pop >= 40 ? `Meist trocken${chance}` : 'Trocken'];

  const when = wettestSpan(day.precip, total);
  const snowCm = daily.snowfall_sum?.[dayIndex];
  // 1 mm Wasser entspricht bei Open-Meteo 0,7 cm Schnee
  if (snowCm >= 0.5 && snowCm / 0.7 >= total * 0.7) return [`❄️ ${formatNumber(snowCm, snowCm < 10 ? 1 : 0)} cm Neuschnee${when}${chance}`];
  const amount = `${formatNumber(total, total < 10 ? 1 : 0)} mm`;
  if (snowCm >= 0.5) return [`🌨️ ${amount} Regen und Schnee${when}${chance}`];
  return [`🌧️ ${amount} Regen${when}${chance}`, describeSnowLine(hourly, day, placeElevation)].filter(Boolean);
}

/** Gefahren und Besonderheiten des Tages. */
function describeHighlights(daily, day, dayIndex) {
  const highlights = [];
  const [from, until] = WAKING_HOURS;
  const firstHour = (test) => day.codes.findIndex((c, h) => h >= from && h < until && test(c));
  const glaze = glazeByHour(day);
  const icy = [2, 1].map((level) => glaze.findIndex((v, h) => v === level && h >= from && h < until));
  if (icy[0] >= 0) highlights.push(`🧊 Glatteis möglich ab etwa ${icy[0]} Uhr`);
  else if (icy[1] >= 0) highlights.push('🧊 Glätte durch Sprühregen möglich');
  const storm = firstHour((c) => c >= 95);
  if (storm >= 0) {
    const hail = day.codes.slice(from, until).some((c) => c === 96 || c === 99);
    highlights.push(`⚡ Gewitter${hail ? ' mit Hagel' : ''} möglich ab etwa ${storm} Uhr`);
  }
  const gust = daily.wind_gusts_10m_max?.[dayIndex];
  if (gust >= 50) highlights.push(`💨 Böen bis ${Math.round(gust)} km/h`);
  const max = daily.temperature_2m_max?.[dayIndex];
  if (max >= 30) highlights.push(`🥵 Hitze bis ${Math.round(max)} °C`);
  const uv = describeUv(daily.uv_index_max?.[dayIndex]);
  if (uv?.uv >= 6) highlights.push(`UV-Index ${uv.uv} (${uv.label.toLowerCase()})`);
  return highlights;
}

/**
 * Bericht für einen Tag oder null, wenn die Vorhersage diesen Tag nicht enthält.
 * @param {{ location?: any, rules?: any, pollenOutlook?: any }} deviceConfig
 * @param {any} weather Antwort von Open-Meteo
 * @param {{ dateString: string }} timeInfo Kalendertag am Ort
 */
export function buildDailyReport(deviceConfig, weather, timeInfo) {
  const { daily, hourly } = weather || {};
  const { dateString } = timeInfo;
  const dayIndex = (daily?.time || []).findIndex((t) => String(t).slice(0, 10) === dateString);
  const min = daily?.temperature_2m_min?.[dayIndex];
  const max = daily?.temperature_2m_max?.[dayIndex];
  if (dayIndex < 0 || !finite(min) || !finite(max)) return null;

  const location = deviceConfig.location || {};
  const name = location.name || 'Dein Standort';
  const placeElevation = finite(location.elevation) ? location.elevation : weather.elevation;
  const day = getDayHours(daily, hourly, dayIndex);

  const first = [describeDay(daily, hourly, dayIndex).label, `${Math.round(min)} bis ${Math.round(max)} °C`, describeSunshine(daily, day, dayIndex)];
  const second = [...describePrecipitation(daily, hourly, day, dayIndex, placeElevation), ...describeHighlights(daily, day, dayIndex)];
  const outlook = deviceConfig.pollenOutlook;
  if (outlook?.level >= 2) second.push(describePollenOutlook(outlook, name).title);

  const id = `briefing-${dateString}`;
  return {
    id,
    type: 'briefing',
    title: `Heute in ${name}`,
    body: [first, second].map((line) => line.filter(Boolean).join(' • ')).filter(Boolean).join('\n'),
    tag: id,
    data: { url: './', tab: 'tab-overview', type: 'briefing', id, dateString }
  };
}
