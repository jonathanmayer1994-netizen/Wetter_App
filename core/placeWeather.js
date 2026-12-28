/**
 * BEST WEATHER — Alles Wetter eines Ortes: Vorhersage, aktuelle Lage, Höhenprofil und alpine Angaben
 */

import { buildAvalancheReport, buildSnowReport, fetchAvalancheBulletin, fetchSnowStations } from '../engines/avalanche.js';
import { resilientFetch } from '../httpClient.js';
import { isInNorwayBox } from './avalancheServices.js';
import { fetchFoehnHint } from './foehn.js';
import { fetchForecast } from './forecast.js';
import { classifyLandform, getAspectName } from './geo/terrain.js';
import { computeAltitudeProfile } from './physics/altitudeProfile.js';
import { buildCurrentConditions } from './physics/currentConditions.js';

const DAY = 24 * 60 * 60 * 1000;
const ALPINE_FROM_M = 800;
/** Der Druckunterschied ändert sich im Lauf eines Tages; ein älterer Hinweis auf Föhn hilft nicht mehr. */
const FOEHN_VALID_MS = 3 * 60 * 60 * 1000;

/** Neigung, Ausrichtung und Geländeform aus fünf Höhenpunkten im Umkreis von etwa 280 m. */
async function analyzeTerrain(place, /** @type {LoadOptions} */ { signal } = {}) {
  // Auf rund 100 m gerundet, wie bei allen Abfragen zu einem Ort
  const lat = Number(place.lat.toFixed(3));
  const lon = Number(place.lon.toFixed(3));
  const dLat = 0.0025;
  const dLon = 0.0035;
  const points = [[lat, lon], [lat + dLat, lon], [lat - dLat, lon], [lat, lon + dLon], [lat, lon - dLon]];
  const join = (i) => points.map((p) => p[i].toFixed(4)).join(',');
  const data = await resilientFetch(`https://api.open-meteo.com/v1/elevation?latitude=${join(0)}&longitude=${join(1)}`, {
    ttlMs: 30 * DAY, // Gelände ändert sich nicht
    signal
  });
  const heights = data?.elevation;
  if (!Array.isArray(heights) || heights.length < 5 || !heights.every((z) => typeof z === 'number' && Number.isFinite(z))) {
    throw new Error('Höhendaten unvollständig');
  }
  const [z0, zN, zS, zE, zW] = heights;
  const dzdx = (zE - zW) / (2 * dLon * 111320 * Math.max(0.15, Math.cos((lat * Math.PI) / 180)));
  const dzdy = (zN - zS) / (2 * dLat * 111320);
  const tilt = Math.min(85, Math.round(Math.atan(Math.hypot(dzdx, dzdy)) * (180 / Math.PI)));
  // Der Hang blickt dorthin, wo das Gelände abfällt
  const facing = (Math.round(Math.atan2(-dzdx, -dzdy) * (180 / Math.PI)) + 360) % 360;
  const tpi = Math.round(z0 - (zN + zS + zE + zW) / 4);
  return { tilt, facing, tpi, landform: classifyLandform(tpi, tilt), aspectName: getAspectName(facing) };
}

/** Geländeform eines Bergs; null, wenn der Höhendienst nicht antwortet. */
async function loadTerrain(place, /** @type {LoadOptions} */ { signal } = {}) {
  if (!place.isMountain) return null;
  try {
    return await analyzeTerrain(place, { signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    console.warn('Geländeform nicht bestimmbar:', err?.message || err);
    return null;
  }
}

/** Schneemessung und Lawinenbericht gehören zu Bergen und zu Orten ab 800 m, in Norwegen schon ab 200 m. */
const isAlpine = (place) => Boolean(place.isMountain) || place.elevation >= ALPINE_FROM_M;
const mayHaveBulletin = (place) => isAlpine(place) || (isInNorwayBox(place.lat, place.lon) && place.elevation >= 200);

/**
 * Vorhersage eines Ortes, bei Bergen mit der Geländeform, mit den Werten des Wetterdienstes. Messwerte lädt core/measurements.js,
 * die Temperatur passt danach core/localTemperature.js an.
 * @param {{ lat: number, lon: number, elevation: number | null, isMountain?: boolean }} place
 */
export async function loadPlaceForecast({ lat, lon, elevation, isMountain = false }, /** @type {LoadOptions} */ { signal, forceRefresh = false } = {}) {
  const [terrain, weatherData] = await Promise.all([
    loadTerrain({ lat, lon, isMountain }, { signal }),
    fetchForecast({ lat, lon, elevation }, { isMountain, signal, forceRefresh })
  ]);
  return { terrain, weatherData };
}

/** Lawinenbericht, gemessene Schneehöhen und Föhnhinweis; nur für das Gebirge, sonst leer. */
export async function loadAlpineSources(place, /** @type {LoadOptions} */ { signal, forceRefresh = false } = {}) {
  const { lat, lon, elevation } = place;
  const orNull = (promise) => promise.catch((err) => {
    if (err?.name === 'AbortError') throw err;
    return null;
  });
  const [foehn, bulletin, stations] = await Promise.all([
    place.isMountain ? orNull(fetchFoehnHint({ lat, lon }, { signal, forceRefresh })) : null,
    mayHaveBulletin(place) ? orNull(fetchAvalancheBulletin(lat, lon, { signal, forceRefresh })) : null,
    isAlpine(place) ? orNull(fetchSnowStations(lat, lon, { topElevation: elevation })) : null
  ]);
  return { foehn, bulletin, stations };
}

/**
 * Lage am Ort für einen Zeitpunkt, allein aus den Angaben der Dienste berechnet. Deshalb wird nur gespeichert, was die
 * Dienste gemeldet haben, und auch ein gespeicherter Ort zeigt die Werte für jetzt.
 * @param {{ lat: number, lon: number, elevation: number | null, isMountain?: boolean }} place
 * @param {{ weatherData: any, terrain?: any, foehn?: any, bulletin?: any, stations?: any }} sources
 */
export function describePlaceWeather(place, { weatherData, terrain = null, foehn = null, bulletin = null, stations = null }, nowMs = Date.now()) {
  const { lat, lon, elevation } = place;
  const isMountain = Boolean(place.isMountain);
  return {
    ...buildCurrentConditions({ weatherData, elevation, isMountain, nowMs }),
    terrain,
    altitudeProfile: isMountain ? computeAltitudeProfile({ weatherData, peakElevation: elevation, nowMs }) : null,
    foehn: foehn && nowMs - foehn.fetchedAtMs <= FOEHN_VALID_MS ? foehn : null,
    bulletin,
    avalanche: isAlpine(place) || bulletin?.dangerLevel ? buildAvalancheReport({ lat, lon, bulletin, startMs: nowMs }) : null,
    snow: isAlpine(place) ? buildSnowReport({ forecast: weatherData, stations, bulletin, nowMs }) : null
  };
}
