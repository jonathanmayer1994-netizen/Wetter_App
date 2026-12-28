/**
 * BEST WEATHER — Amtliche Wetterwarnungen
 *
 * Fragt den Dienst, der für einen Punkt zuständig ist, und bringt die Antwort in ein Format. 'ok' heißt: Der
 * zuständige Dienst hat vollständig geantwortet. „Keine Warnung“ und „nicht geprüft“ sind damit nie verwechselt.
 *
 * DWD (über Bright Sky), GeoSphere Austria, NWS (USA), Environment Canada und in der iOS-App MeteoAlarm für
 * Schweiz/Liechtenstein, Italien, Frankreich und Slowenien. MeteoAlarm lässt keine Abfrage aus dem Browser zu,
 * deshalb verlinkt die Web-App nur. MET Norway verlangt eine Kontaktadresse in der Kennung des Programms, die ein
 * Browser nicht senden kann; auch Norwegen ist deshalb nur verlinkt.
 */

import { locateWarningArea } from './geo/areaLookup.js';
import { pointInGeoJsonGeom, pointInRing } from './geo/terrain.js';

const CANADA_URL = 'https://weather.gc.ca/mainmenu/alert_menu_e.html';
const NORWAY_URL = 'https://www.yr.no/en/map/warnings';

export const WARNING_LEVELS = Object.freeze({
  1: { name: 'Gelb', color: '#facc15', textColor: '#000000' },
  2: { name: 'Orange', color: '#fb923c', textColor: '#000000' },
  3: { name: 'Rot', color: '#dc2626', textColor: '#ffffff' },
  4: { name: 'Violett', color: '#7e22ce', textColor: '#ffffff' }
});

/** Diesen Text verlangen die Nutzungsbedingungen von MeteoAlarm. */
const METEOALARM_NOTICE = 'Time delays between this website and the www.meteoalarm.org website are possible. For the most up-to-date awareness information as published by the participating National Meteorological and Hydrological Services, please refer to www.meteoalarm.org.';

const METEOALARM_COUNTRIES = Object.freeze({
  CH: { feed: 'switzerland', name: 'MeteoSchweiz / MeteoAlarm' },
  IT: { feed: 'italy', name: 'Aeronautica Militare / MeteoAlarm' },
  FR: { feed: 'france', name: 'Météo-France / MeteoAlarm' },
  SI: { feed: 'slovenia', name: 'ARSO / MeteoAlarm' }
});

/** Namen, die in den Meldungen anders lauten als in der Gebietsdatei. */
const AREA_ALIASES = Object.freeze({
  emiliaeromagna: ['emiliaromagna'],
  parisetpetitecouronne: ['paris', 'hautsdeseine', 'seinesaintdenis', 'valdemarne']
});

/** @type {Array<[RegExp, string]>} */
const METEOALARM_TYPES = [
  [/avalanche/i, 'Lawinen'], [/thunderstorm/i, 'Gewitter'], [/rain[- ]?flood/i, 'Regen und Überflutung'],
  [/flood/i, 'Hochwasser'], [/snow|ice|icing/i, 'Schnee und Glätte'], [/wind|gale|storm/i, 'Wind'],
  [/rain/i, 'Regen'], [/fog/i, 'Nebel'], [/high.?temp|heat/i, 'Hitze'], [/low.?temp|cold|frost/i, 'Kälte'],
  [/coastal/i, 'Küstenereignis'], [/fire/i, 'Waldbrand'], [/dust/i, 'Staub']
];

const GEOSPHERE_TYPES = { 1: 'Wind', 2: 'Regen', 3: 'Schnee', 4: 'Glatteis', 5: 'Gewitter', 6: 'Hitze', 7: 'Kälte' };
const CAP_LEVELS = { minor: 1, moderate: 2, severe: 3, extreme: 4 };
const inBox = (lat, lon, [latMin, latMax, lonMin, lonMax]) => lat >= latMin && lat <= latMax && lon >= lonMin && lon <= lonMax;
const parseMs = (value) => {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : null;
};
const text = (value) => String(value ?? '').replace(/\r/g, '').trim();
const letters = (value) => text(value).toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');

const SMALL_WORDS = new Set(['mit', 'und', 'starker', 'starkes', 'starke', 'starkem', 'schwerer', 'schweres', 'schwere', 'schweren', 'strenger', 'leichter',
  'heftiger', 'heftigem', 'ergiebiger', 'extrem', 'extremer', 'extremes', 'extreme', 'extremem', 'extremen', 'orkanartige', 'orkanartigen', 'sehr']);

/** Der DWD schreibt Ereignisse in Großbuchstaben: Aus „STARKES GEWITTER“ wird „Starkes Gewitter“. */
function readableEvent(name) {
  if (name !== name.toUpperCase()) return name;
  return name.toLowerCase().split(' ')
    .map((word, i) => (i > 0 && SMALL_WORDS.has(word) ? word : word.replace(/(^|-)\p{L}/gu, (c) => c.toUpperCase()))).join(' ');
}

/** Laufende und angekündigte Warnungen, die schwerste zuerst, dann nach Beginn. */
function tidy(warnings, nowMs) {
  const seen = new Set();
  return warnings
    .filter((w) => w && !(w.expiresMs !== null && w.expiresMs <= nowMs))
    .filter((w) => {
      const key = [w.level, w.event, w.onsetMs, w.expiresMs, w.description].join('|');
      return seen.has(key) ? false : seen.add(key);
    })
    .sort((a, b) => b.level - a.level || (a.onsetMs ?? 0) - (b.onsetMs ?? 0));
}

export function parseBrightSkyAlerts(json) {
  if (!json?.location || !Array.isArray(json.alerts)) return null;
  return json.alerts.filter((a) => a.status !== 'test').map((a) => ({
    agency: 'Deutscher Wetterdienst',
    level: CAP_LEVELS[a.severity] || 1,
    event: readableEvent(text(a.event_de || a.event_en)),
    headline: text(a.headline_de || a.headline_en),
    description: text(a.description_de),
    instruction: text(a.instruction_de),
    onsetMs: parseMs(a.onset || a.effective),
    expiresMs: parseMs(a.expires),
    sentMs: parseMs(a.effective),
    url: 'https://www.dwd.de/warnungen',
    lang: 'de'
  }));
}

export function parseGeoSphereWarnings(json) {
  const list = json?.properties?.warnings;
  if (!Array.isArray(list)) return null;
  return list.map(({ properties: p }) => {
    const raw = p?.rawinfo || {};
    return {
      agency: 'GeoSphere Austria',
      level: Math.min(3, Math.max(1, Number(raw.wlevel ?? p?.warnstufeid) || 1)),
      event: GEOSPHERE_TYPES[raw.wtype ?? p?.warntypid] || 'Wetterwarnung',
      headline: text(p?.text),
      description: [p?.meteotext, p?.auswirkungen].map(text).filter(Boolean).join('\n\n'),
      instruction: text(p?.empfehlungen),
      onsetMs: Number(raw.start) ? Number(raw.start) * 1000 : null,
      expiresMs: Number(raw.end) ? Number(raw.end) * 1000 : null,
      sentMs: parseMs(text(p?.create).replace(' ', 'T').replace(/([+-]\d\d)$/, '$1:00')),
      url: 'https://warnungen.zamg.at/',
      lang: 'de'
    };
  });
}

export function parseNwsAlerts(json) {
  if (!Array.isArray(json?.features)) return null;
  return json.features.map((f) => f.properties).filter((p) => p && p.status === 'Actual' && p.messageType !== 'Cancel').map((p) => ({
    agency: `National Weather Service${p.senderName ? ` (${p.senderName})` : ''}`,
    level: CAP_LEVELS[text(p.severity).toLowerCase()] || 1,
    event: text(p.event),
    headline: text(p.headline),
    description: text(p.description),
    instruction: text(p.instruction),
    onsetMs: parseMs(p.onset || p.effective),
    expiresMs: parseMs(p.ends || p.expires),
    sentMs: parseMs(p.sent),
    url: 'https://www.weather.gov/alerts',
    lang: 'en'
  }));
}

export function parseCanadaAlerts(json, lat, lon) {
  if (!Array.isArray(json?.features)) return null;
  const colours = { yellow: 1, orange: 2, red: 3 };
  return json.features
    .filter((f) => f?.properties && f.properties.status_en !== 'ended' && pointInGeoJsonGeom(lon, lat, f.geometry))
    .map(({ properties: p }) => ({
      agency: 'Environment and Climate Change Canada',
      level: colours[text(p.risk_colour_en).toLowerCase()] || (p.alert_type === 'warning' ? 2 : 1),
      event: text(p.alert_name_en),
      headline: text(p.feature_name_en),
      description: text(p.alert_text_en),
      instruction: '',
      onsetMs: parseMs(p.validity_datetime || p.publication_datetime),
      expiresMs: parseMs(p.event_end_datetime || p.expiration_datetime),
      sentMs: parseMs(p.publication_datetime),
      url: CANADA_URL,
      lang: 'en'
    }));
}

const xmlText = (value) => text(value).replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([\da-f]+));/gi, (_, name, dec, hex) => {
  if (dec || hex) return String.fromCodePoint(parseInt(dec || hex, dec ? 10 : 16));
  return { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[name.toLowerCase()];
});

/**
 * Meldungen von MeteoAlarm für ein Land.
 * @param {string} xml
 * @param {{lat:number, lon:number, nearNames:string[], knownNames:Set<string>, agency:string}} place
 * @returns {{warnings:object[], complete:boolean}|null} complete=false, wenn sich eine Meldung keinem Gebiet zuordnen ließ
 */
export function parseMeteoAlarmFeed(xml, { lat, lon, nearNames, knownNames, agency }) {
  if (typeof xml !== 'string' || !/<feed[\s>]/.test(xml) || !/<\/feed>\s*$/.test(xml)) return null;
  const levels = { minor: 1, moderate: 1, severe: 2, extreme: 3 };
  const warnings = [];
  let complete = true;
  for (const [, entry] of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const tag = (name) => xmlText(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(entry)?.[1]);
    if (tag('cap:status') !== 'Actual' || tag('cap:message_type') === 'Cancel') continue;
    const area = tag('cap:areaDesc');
    const polygons = [...entry.matchAll(/<cap:polygon>([\s\S]*?)<\/cap:polygon>/g)]
      .map((m) => m[1].trim().split(/\s+/).map((pair) => {
        const [ringLat, ringLon] = pair.split(',').map(Number);
        return /** @type {[number, number]} */ ([ringLon, ringLat]);
      }));
    let applies;
    if (polygons.length) {
      applies = polygons.some((ring) => pointInRing(lon, lat, ring));
    } else {
      const names = AREA_ALIASES[letters(area)] || [letters(area)];
      if (!names.some((n) => knownNames.has(n))) complete = false;
      applies = names.some((n) => nearNames.includes(n));
    }
    if (!applies) continue;
    const event = tag('cap:event');
    const title = tag('title');
    warnings.push({
      agency,
      level: levels[tag('cap:severity').toLowerCase()] || 1,
      event: (METEOALARM_TYPES.find(([rx]) => rx.test(title) || rx.test(event)) || [null, event])[1],
      headline: [event, area].filter(Boolean).join(' · '),
      description: '',
      instruction: '',
      onsetMs: parseMs(tag('cap:onset') || tag('cap:effective')),
      expiresMs: parseMs(tag('cap:expires')),
      sentMs: parseMs(tag('cap:sent')),
      url: 'https://www.meteoalarm.org/',
      lang: 'en'
    });
  }
  return { warnings, complete };
}

const notCovered = (err) => err?.status === 404 || err?.status === 400;

/**
 * @param {number} lat
 * @param {number} lon
 * @param {{fetchJson:(url:string)=>Promise<any>, fetchFeed?:((country:string)=>Promise<string>)|null, nowMs?:number}} io
 *   fetchJson muss bei HTTP-Fehlern einen Fehler mit `status` werfen; fetchFeed gibt es nur in der iOS-App.
 * @returns {Promise<{status:'ok'|'unavailable'|'unsupported', warnings:object[], source:string, sourceUrl:string, notice?:string, checkedMs:number}>}
 */
export async function loadOfficialWarnings(lat, lon, { fetchJson, fetchFeed = null, nowMs = Date.now() }) {
  const la = Number(lat).toFixed(3);
  const lo = Number(lon).toFixed(3);
  const result = (status, source, sourceUrl, warnings = [], notice = '') =>
    ({ status, source, sourceUrl, warnings: tidy(warnings, nowMs), notice, checkedMs: nowMs });
  const failures = [];

  /** Ergebnis, wenn der Dienst für den Punkt zuständig ist, sonst null */
  const ask = async (box, source, sourceUrl, url, parse) => {
    if (!inBox(lat, lon, box)) return null;
    try {
      const warnings = parse(await fetchJson(url));
      if (warnings) return result('ok', source, sourceUrl, warnings);
    } catch (err) {
      if (notCovered(err)) return null;
    }
    failures.push(result('unavailable', source, sourceUrl));
    return null;
  };

  const direct = await ask([47.2, 55.1, 5.8, 15.1], 'Deutscher Wetterdienst', 'https://www.dwd.de/warnungen',
    `https://api.brightsky.dev/alerts?lat=${la}&lon=${lo}`, parseBrightSkyAlerts)
    || await ask([46.3, 49.1, 9.5, 17.2], 'GeoSphere Austria', 'https://warnungen.zamg.at/',
      `https://warnungen.zamg.at/wsapp/api/getWarningsForCoords?lon=${lo}&lat=${la}&lang=de`, parseGeoSphereWarnings);
  if (direct) return direct;

  if (inBox(lat, lon, [41, 72, -6, 32])) {
    const { country, nearNames, knownNames } = locateWarningArea(lat, lon);
    if (country === 'NO') return result('unsupported', 'MET Norway', NORWAY_URL);
    const service = METEOALARM_COUNTRIES[country];
    if (service) {
      const url = 'https://www.meteoalarm.org/';
      if (!fetchFeed) return result('unsupported', service.name, url);
      try {
        const parsed = parseMeteoAlarmFeed(await fetchFeed(service.feed), { lat, lon, nearNames, knownNames, agency: service.name });
        if (parsed) return result(parsed.complete ? 'ok' : 'unavailable', service.name, url, parsed.warnings, METEOALARM_NOTICE);
      } catch (_) { /* reported as unavailable below */ }
      return result('unavailable', service.name, url);
    }
    return failures.pop() || result('unsupported', 'MeteoAlarm', 'https://www.meteoalarm.org/');
  }

  const america = await ask([-15, 72, -180, -60], 'National Weather Service', 'https://www.weather.gov/alerts',
    `https://api.weather.gov/alerts/active?point=${la},${lo}`, parseNwsAlerts);
  if (america) return america;
  // Kanada erst fragen, wenn der NWS den Punkt außerhalb der USA sieht
  if (!failures.length) {
    const canada = await ask([41.6, 84, -141.1, -52], 'Environment and Climate Change Canada', CANADA_URL,
      `https://api.weather.gc.ca/collections/weather-alerts/items?f=json&bbox=${[lon - 0.01, lat - 0.01, lon + 0.01, lat + 0.01].map((v) => v.toFixed(3)).join(',')}&lang=en&limit=100`,
      (json) => parseCanadaAlerts(json, lat, lon));
    if (canada) return canada;
  }
  return failures.pop() || result('unsupported', 'Weltorganisation für Meteorologie', 'https://severeweather.wmo.int/');
}

/**
 * GeoSphere Austria warnt nur für dauerhaft besiedelte Gebiete und ausdrücklich nicht für das Hochgebirge
 * (portale.geosphere.at, „Warninfo“). Eine Höhe nennt der Dienst nicht; 1500 m ist vorsichtig unter den höchsten Dörfern gewählt.
 */
const SETTLED_AREA_MAX_M = 1500;

/** Ob „keine Warnung“ hier nichts aussagt, weil der Dienst diese Höhe nicht abdeckt. */
export function isAboveWarningArea(result, elevation) {
  return result?.source === 'GeoSphere Austria' && !(Number(elevation ?? NaN) <= SETTLED_AREA_MAX_M);
}

/** Warnungen, die sich mit einem Zeitraum überschneiden. */
export function warningsForSpan(warnings, startMs, endMs) {
  return (warnings || []).filter((w) => (w.onsetMs ?? -Infinity) <= endMs && (w.expiresMs ?? Infinity) >= startMs);
}
