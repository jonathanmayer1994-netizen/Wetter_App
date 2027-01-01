/**
 * BEST WEATHER — Abrufgrenzen der kostenlosen Dienste
 *
 * Jeder Abruf wird hier gezählt, bevor er das Gerät verlässt. Ist die eigene Grenze erreicht, geht nichts mehr hinaus;
 * httpClient.js nimmt dann gespeicherte Werte, forecast.js einen anderen Dienst.
 *
 * Bei Open-Meteo gilt die Grenze für die App als Ganzes, also für alle Geräte zusammen (Auskunft des Anbieters, Dezember 2026). Ein
 * einzelnes Gerät kennt die übrigen nicht. Die eigene Grenze sorgt nur dafür, dass keines einen großen Teil allein verbraucht; damit
 * die Summe reicht, muss jedes Gerät wenig abrufen. Nach der Antwort 429 macht httpClient.js eine Pause.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const USAGE_KEY = 'bw_api_usage_v1';

/**
 * Gezählt wird in Fächern. Es gelten immer alle Fächer, die ein gleitendes Fenster berühren kann, deshalb wird die Grenze
 * auch über den Wechsel von Stunde oder Tag hinweg nie überschritten.
 */
const WINDOWS = Object.freeze({
  minute: { size: MINUTE, buckets: 2, label: 'je Minute' },
  hour: { size: 5 * MINUTE, buckets: 13, label: 'je Stunde' },
  day: { size: HOUR, buckets: 25, label: 'am Tag' },
  month: { size: DAY, buckets: 32, label: 'im Monat' }
});
/** @typedef {keyof typeof WINDOWS} WindowName */

/**
 * `official`: Grenze des Anbieters, soweit er eine nennt · `own`: was dieses Gerät davon höchstens nutzt.
 * @type {Array<{ id: string, name: string, hosts: RegExp, official: Partial<Record<WindowName, number>>, own: Partial<Record<WindowName, number>> }>}
 */
export const API_SERVICES = [
  {
    id: 'open-meteo', name: 'Open-Meteo', hosts: /(^|\.)open-meteo\.com$/,
    official: { minute: 600, hour: 5000, day: 10000, month: 300000 }, own: { minute: 480, hour: 1200, day: 2500, month: 30000 }
  },
  { id: 'geosphere', name: 'GeoSphere Austria', hosts: /^dataset\.api\.hub\.geosphere\.at$/, official: { hour: 240 }, own: { minute: 60, hour: 180, day: 1500 } },
  // Ohne veröffentlichte Zahl gilt eine Menge, die ein Mensch beim Benutzen nicht erreicht
  { id: 'brightsky', name: 'Bright Sky (DWD)', hosts: /^api\.brightsky\.dev$/, official: {}, own: { minute: 120, hour: 900, day: 3000 } },
  // Die Karte lädt je Stunde der Zeitleiste eine kleine Datei
  { id: 'dwd', name: 'Deutscher Wetterdienst (Karte)', hosts: /^maps\.dwd\.de$/, official: {}, own: { minute: 300, hour: 2000, day: 8000 } },
  // Eigene Dateien auf GitHub Pages: Luft und Pollen je Ort eine am Tag, für die Karte Regen je sechs, übrige Werte je zwölf Stunden. Das Handy braucht dafür rund 10 kleine
  // Dateien, ein großer Bildschirm bis 80
  { id: 'rain-map', name: 'Eigene Kartendaten (GitHub Pages)', hosts: /^jonathanmayer1994-netizen\.github\.io$/, official: {}, own: { minute: 1500, hour: 6000, day: 20000 } },
  { id: 'met-norway', name: 'MET Norway', hosts: /^api\.met\.no$/, official: { minute: 1200 }, own: { minute: 20, hour: 100, day: 400 } },
  { id: 'iem', name: 'Iowa Environmental Mesonet', hosts: /^mesonet\.agron\.iastate\.edu$/, official: { minute: 60 }, own: { minute: 10, hour: 60, day: 300 } }
];
const OTHER = { id: 'other', name: 'Übrige Dienste', hosts: /./, official: {}, own: { minute: 120, hour: 1000, day: 5000 } };

/** Anteil der eigenen Grenze, ab dem verzichtbare Abrufe (Karte, Vergleich, Lernen) der Vorhersage den Vortritt lassen */
const OPTIONAL_SHARE = 0.7;

/**
 * So lange gelten Vorhersage, Modellläufe und Luftwerte auch dann, wenn jemand neu lädt. In dieser Zeit rechnet kaum ein Modell neu,
 * ein Ort kostet bei Open-Meteo aber jedes Mal mehrere Abrufe. Messwerte, Radar und Warnungen kommen weiterhin sofort neu.
 */
export const RELOAD_AFTER_MS = 10 * MINUTE;

const count = (value) => (value ? value.split(',').filter(Boolean).length : 0);

/**
 * Wie viele Abrufe der Anbieter für eine Adresse zählt. Open-Meteo rechnet jeden Ort einzeln, mehr als zehn Werte und mehr als
 * zwei Wochen anteilig mehrfach. Unbekannte Zeiträume gelten als voller Zeitraum der Vorhersage.
 */
export function requestWeight(url) {
  const { hostname, searchParams: q } = new URL(url);
  if (!hostname.endsWith('open-meteo.com')) return 1;
  const places = Math.max(1, count(q.get('latitude')));
  const values = ['hourly', 'daily', 'current', 'minutely_15'].reduce((sum, key) => sum + count(q.get(key)), 0) * Math.max(1, count(q.get('models')));
  const number = (key, fallback = 0) => Number(q.get(key) ?? fallback);
  const days = Math.max(number('forecast_days', 7), number('forecast_hours') / 24) + number('past_days') + number('past_hours') / 24;
  return places * Math.max(1, (values / 10) * Math.max(1, days / 14));
}

export function serviceFor(url) {
  const { hostname } = new URL(url);
  return API_SERVICES.find(({ hosts }) => hosts.test(hostname)) || OTHER;
}

// --- Zählung ----------------------------------------------------------------------------------------------------

/** @typedef {Record<string, Record<string, number>>} Buckets Fenster → Nummer des Fachs → Zahl der Abrufe */
/** @type {Record<string, Buckets>} */
let memory = {};

/** Der Speicher gilt für alle offenen Fenster der App; ohne ihn zählt jedes für sich. */
function readUsage() {
  try {
    const saved = JSON.parse(localStorage.getItem(USAGE_KEY) || 'null');
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) memory = saved;
  } catch (_) {
    // Dann gilt der Stand im Arbeitsspeicher
  }
  return memory;
}

function writeUsage(usage) {
  memory = usage;
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(usage));
  } catch (_) {
    // Ohne Webspeicher gilt die Zählung bis zum nächsten Start
  }
}

/** Abrufe im Fenster und wann das älteste gezählte Fach herausfällt. */
function usedIn(buckets, windowName, nowMs) {
  const { size, buckets: width } = WINDOWS[windowName];
  const last = Math.floor(nowMs / size);
  const known = Object.entries(buckets?.[windowName] || {}).map(([id, n]) => [Number(id), Number(n) || 0]).filter(([id]) => id > last - width && id <= last);
  const oldest = Math.min(...known.map(([id]) => id));
  return { used: known.reduce((sum, [, n]) => sum + n, 0), freeInMs: known.length ? Math.max(0, (oldest + width) * size - nowMs) : 0 };
}

/**
 * Zählt einen Abruf und erlaubt ihn, solange er in die eigene Grenze passt.
 * @param {string} url
 * @param {{ optional?: boolean, nowMs?: number }} [options] `optional`: Die App kommt auch ohne diesen Abruf aus
 * @returns {{ ok: boolean, waitMs: number, service: string }}
 */
export function spendRequest(url, { optional = false, nowMs = Date.now() } = {}) {
  const { id, name, own } = serviceFor(url);
  const weight = requestWeight(url);
  const usage = readUsage();
  let waitMs = 0;
  for (const windowName of /** @type {WindowName[]} */ (Object.keys(own))) {
    const { used, freeInMs } = usedIn(usage[id], windowName, nowMs);
    if (used + weight > own[windowName] * (optional ? OPTIONAL_SHARE : 1)) waitMs = Math.max(waitMs, freeInMs || WINDOWS[windowName].size);
  }
  if (waitMs) return { ok: false, waitMs, service: name };

  /** @type {Buckets} */
  const next = {};
  for (const [windowName, { size, buckets: width }] of Object.entries(WINDOWS)) {
    const last = Math.floor(nowMs / size);
    next[windowName] = Object.fromEntries(Object.entries(usage[id]?.[windowName] || {}).filter(([bucket]) => Number(bucket) > last - width && Number(bucket) <= last));
    next[windowName][last] = Math.round(((next[windowName][last] || 0) + weight) * 10) / 10;
  }
  writeUsage({ ...usage, [id]: next });
  return { ok: true, waitMs: 0, service: name };
}

/** Stand aller Dienste für die Seite „Datenquellen“, je Dienst das Fenster, das am stärksten gefüllt ist. */
export function describeUsage(nowMs = Date.now()) {
  const usage = readUsage();
  return [...API_SERVICES, OTHER].map(({ id, name, official, own }) => {
    const windows = /** @type {WindowName[]} */ (Object.keys(own)).map((windowName) => {
      const { used } = usedIn(usage[id], windowName, nowMs);
      return { name: windowName, label: WINDOWS[windowName].label, used: Math.ceil(used), own: own[windowName], official: official[windowName] ?? null, share: used / own[windowName] };
    });
    return { id, name, windows, day: windows.find((w) => w.name === 'day'), fullest: windows.reduce((a, b) => (b.share > a.share ? b : a)) };
  });
}
