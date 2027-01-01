/**
 * BEST WEATHER — Abrufe bei den Datendiensten
 *
 * Reihenfolge: Arbeitsspeicher, Gerätespeicher, Netz. Jede Antwort behält die Uhrzeit ihres wirklichen Abrufs.
 * Fällt ein Dienst aus, kommt die letzte brauchbare Antwort, ausdrücklich als veraltet gekennzeichnet. Meldet er zu viele
 * Anfragen (429), bleibt er so lange ungefragt, wie er es verlangt. Damit es dazu nicht kommt, zählt core/apiBudget.js jeden
 * Abruf und hält ihn vor der Grenze des Anbieters zurück.
 */

import { spendRequest } from './core/apiBudget.js';
import { httpCache } from './core/database.js';
import { toLocationDateKey } from './core/timeUtils.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
const MAX_IN_MEMORY = 120;
const PAUSE_KEY = 'bw_api_cooldowns_v1';
/** Grenzen für die Pause nach 429; nach 30 Minuten wird neu gefragt, etwa weil das Netz gewechselt hat. */
const PAUSE = { shortest: 15 * SECOND, usual: 90 * SECOND, longest: 30 * MINUTE };

export class HttpStatusError extends Error {
  constructor(status, message, { url = '', retryAfterMs = 0 } = {}) {
    super(message);
    this.name = 'HttpStatusError';
    this.status = status;
    this.url = url;
    this.retryAfterMs = retryAfterMs;
  }
}

// --- Zwischenspeicher --------------------------------------------------------------------------------------

/** @typedef {{ data: any, ts: number, keepMs: number }} Stored */
/** @type {Map<string, Stored>} */
const memory = new Map();

function remember(key, entry) {
  memory.delete(key);
  memory.set(key, entry);
  if (memory.size > MAX_IN_MEMORY) memory.delete(memory.keys().next().value);
}

async function findStored(key, persist) {
  const known = memory.get(key);
  if (known) {
    remember(key, known);
    return known;
  }
  const stored = persist ? await httpCache.get(key) : null;
  if (stored && !memory.has(key)) remember(key, stored);
  return memory.get(key) || null;
}

/** Kalendertag am Ort der Vorhersage; Antworten ohne Tageswerte hängen nicht am Datum. */
const dayOf = (data, ms) => (data?.daily?.time ? toLocationDateKey(ms, data.utc_offset_seconds || 0) : '');

/** Eine Vorhersage von gestern beginnt nicht mit heute und gilt deshalb nach Mitternacht nicht mehr als frisch. */
const isFresh = ({ data, ts }, ttlMs, nowMs) => nowMs - ts <= ttlMs && dayOf(data, ts) === dayOf(data, nowMs);

const isUsable = ({ data, ts, keepMs }, nowMs) => nowMs - ts <= keepMs &&
  (!data?.daily?.time || String(data.daily.time.at(-1)).slice(0, 10) >= dayOf(data, nowMs));

/** Leert den Zwischenspeicher aller Abrufe. */
export function clearHttpCache() {
  memory.clear();
  return httpCache.clear();
}

// --- Pausen nach „zu viele Anfragen“ -------------------------------------------------------------------------

/** Höhenabfragen zählt Open-Meteo getrennt von der Vorhersage. */
function serviceOf(url) {
  const { hostname, pathname } = new URL(url);
  return pathname.endsWith('/elevation') ? `${hostname}/elevation` : hostname;
}

/** @type {Record<string, number>} Dienst → Ende der Pause */
let pauses = {};
try {
  const saved = JSON.parse(localStorage.getItem(PAUSE_KEY) || '{}');
  pauses = Object.fromEntries(Object.entries(saved).filter(([, until]) => until > Date.now()));
} catch (_) {
  // Ohne Webspeicher beginnt die App ohne Pausen
}

const pauseLeft = (service) => Math.max(0, (pauses[service] || 0) - Date.now());

function pauseService(service, ms) {
  pauses[service] = Date.now() + ms;
  try {
    localStorage.setItem(PAUSE_KEY, JSON.stringify(pauses));
  } catch (_) {
    // Dann gilt die Pause nur bis zum nächsten Start
  }
}

/** Wartezeit aus den Kopfzeilen, sonst aus dem Text von Open-Meteo. */
function pauseAfter(res, reason) {
  const header = res.headers?.get('retry-after');
  const asked = header && (Number(header) * SECOND || Date.parse(header) - Date.now());
  const guess = /minutely/i.test(reason) ? MINUTE : (/hourly|daily/i.test(reason) ? PAUSE.longest : PAUSE.usual);
  return Math.min(PAUSE.longest, Math.max(PAUSE.shortest, asked > 0 ? asked : guess));
}

// --- Netz ------------------------------------------------------------------------------------------------------

async function request(url, { controller, timeoutMs, headers, asText, asBytes, optional }) {
  const service = serviceOf(url);
  const budget = spendRequest(url, { optional });
  if (!budget.ok) {
    throw new HttpStatusError(429, `${budget.service}: eigene Abrufgrenze erreicht, frei in ${Math.ceil(budget.waitMs / MINUTE)} Minuten`, { url, retryAfterMs: budget.waitMs });
  }
  let isTimeout = false;
  const timer = setTimeout(() => {
    isTimeout = true;
    controller.abort();
  }, timeoutMs);
  try {
    // „no-cache“ fragt immer beim Dienst nach; unverändert antwortet er kurz mit 304 statt mit den ganzen Daten
    const res = await fetch(url, { signal: controller.signal, cache: 'no-cache', headers: { Accept: asBytes ? '*/*' : asText ? 'text/csv' : 'application/json', ...headers } });
    if (res.ok) return await (asBytes ? res.arrayBuffer() : asText ? res.text() : res.json());
    const reason = (await res.json().catch(() => null))?.reason || res.statusText || '';
    const retryAfterMs = res.status === 429 ? pauseAfter(res, reason) : 0;
    if (retryAfterMs) pauseService(service, retryAfterMs);
    throw new HttpStatusError(res.status, `HTTP ${res.status} von ${service}${reason ? `: ${reason}` : ''}`, { url, retryAfterMs });
  } catch (err) {
    if (isTimeout) throw new Error(`${service} hat nach ${Math.round(timeoutMs / SECOND)} Sekunden nicht geantwortet`, { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** @type {Map<string, { promise: Promise<Stored>, controller: AbortController, waiting: number }>} */
const running = new Map();

/** Gleiche Anfragen zur selben Zeit teilen sich einen Abruf. Abgebrochen wird er erst, wenn niemand mehr wartet. */
function share(key, signal, start) {
  const forget = (done) => { if (running.get(key) === done) running.delete(key); };
  let shared = running.get(key);
  if (!shared) {
    const controller = new AbortController();
    shared = { controller, waiting: 0, promise: start(controller) };
    shared.promise.catch(() => {}).finally(() => forget(shared));
    running.set(key, shared);
  }
  shared.waiting++;
  return new Promise((resolve, reject) => {
    const leave = () => {
      shared.waiting--;
      if (!shared.waiting) {
        forget(shared);
        shared.controller.abort();
      }
      reject(signal.reason);
    };
    signal?.addEventListener('abort', leave, { once: true });
    shared.promise.then(resolve, reject).finally(() => signal?.removeEventListener('abort', leave));
  });
}

/** Bei Ausfall oder Überlastung hilft die letzte Antwort; bei einer falschen Anfrage (4xx) wäre sie irreführend. */
const isOutage = (err) => !(err instanceof HttpStatusError) || err.status === 429 || err.status >= 500;

/**
 * Lädt JSON mit Zwischenspeicher.
 * @param {string} url
 * @param {{
 *   ttlMs?: number, staleTtlMs?: number, timeoutMs?: number, persist?: boolean, allowStaleOnError?: boolean, forceRefresh?: boolean, minAgeMs?: number,
 *   cacheKey?: string, headers?: Record<string, string>, asText?: boolean, asBytes?: boolean, optional?: boolean, signal?: AbortSignal, transformResponse?: (json: any) => any,
 *   onMeta?: (meta: { fetchedAt: number, stale: boolean }) => void
 * }} [options]
 *   `ttlMs`: so lange gilt eine Antwort als frisch (0 = nichts speichern) · `staleTtlMs`: so lange hilft sie bei einem Ausfall ·
 *   `minAgeMs`: jüngere Antworten gelten auch bei `forceRefresh` ·
 *   `transformResponse` verkleinert die Antwort vor dem Speichern · `onMeta` meldet den wirklichen Abruf ·
 *   `asText` liest CSV statt JSON, `asBytes` eine Datei, die `transformResponse` umwandelt · `optional`: Wird es bei einem Dienst knapp, entfällt dieser Abruf vor den wichtigen
 */
export async function resilientFetch(url, {
  ttlMs = 3 * MINUTE, staleTtlMs = DAY, timeoutMs = 9000, persist = true, allowStaleOnError = true, forceRefresh = false, minAgeMs = 0,
  cacheKey = url, headers, asText = false, asBytes = false, optional = false, signal, transformResponse, onMeta
} = {}) {
  signal?.throwIfAborted();
  const deliver = ({ data, ts }, stale) => {
    onMeta?.({ fetchedAt: ts, stale });
    // Der Empfänger darf seine Werte ändern, ohne den Speicher zu verändern
    return structuredClone(data);
  };

  const stored = ttlMs > 0 ? await findStored(cacheKey, persist) : null;
  signal?.throwIfAborted();
  const freshForMs = forceRefresh ? Math.min(ttlMs, minAgeMs) : ttlMs;
  if (stored && freshForMs > 0 && isFresh(stored, freshForMs, Date.now())) return deliver(stored, false);

  try {
    const waitMs = pauseLeft(serviceOf(url));
    if (waitMs) throw new HttpStatusError(429, `${serviceOf(url)} macht noch ${Math.ceil(waitMs / SECOND)} Sekunden Pause`, { url, retryAfterMs: waitMs });
    if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new Error('Keine Internetverbindung');
    const entry = await share(cacheKey, signal, async (controller) => {
      const json = await request(url, { controller, timeoutMs, headers, asText, asBytes, optional });
      const loaded = { data: transformResponse ? transformResponse(json) : json, ts: Date.now(), keepMs: Math.max(ttlMs, staleTtlMs) };
      if (ttlMs > 0) {
        remember(cacheKey, loaded);
        if (persist) httpCache.set(cacheKey, loaded.data, { ts: loaded.ts, keepMs: loaded.keepMs, size: JSON.stringify(loaded.data).length });
      }
      return loaded;
    });
    return deliver(entry, false);
  } catch (err) {
    if (signal?.aborted) throw signal.reason;
    if (allowStaleOnError && stored && isOutage(err) && isUsable(stored, Date.now())) return deliver(stored, true);
    throw err;
  }
}
