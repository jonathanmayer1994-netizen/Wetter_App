/**
 * BEST WEATHER — Sonnenstand
 * Höhe der Sonne, Auf- und Untergang und die Grenze zwischen Tag und Nacht nach den Näherungsformeln der NOAA.
 */

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;

const mod = (value, n) => ((value % n) + n) % n;

/**
 * Höhe der Sonne über dem Horizont in Grad und der Ort, an dem sie senkrecht steht.
 * @param {number} ms
 * @param {number} lat
 * @param {number} lon
 */
export function getSolarPosition(ms, lat, lon) {
  const days = ms / 86400000 + 2440587.5 - 2451545;
  const T = days / 36525;
  const anomaly = mod(357.52911 + T * (35999.05029 - 0.0001537 * T), 360) * RAD;
  const center = Math.sin(anomaly) * (1.914602 - T * (0.004817 + 0.000014 * T))
    + Math.sin(2 * anomaly) * (0.019993 - 0.000101 * T) + Math.sin(3 * anomaly) * 0.000289;
  const sunLon = mod(280.46646 + T * (36000.76983 + 0.0003032 * T) + center, 360) * RAD;
  const tilt = (23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60
    + 0.00256 * Math.cos((125.04 - 1934.136 * T) * RAD)) * RAD;

  const declination = Math.asin(Math.sin(tilt) * Math.sin(sunLon));
  const ascension = Math.atan2(Math.cos(tilt) * Math.sin(sunLon), Math.cos(sunLon));
  const siderealTime = mod(280.46061837 + 360.98564736629 * days + 0.000387933 * T * T - (T * T * T) / 38710000, 360) * RAD;
  const hourAngle = siderealTime + lon * RAD - ascension;
  const phi = lat * RAD;
  const sinAltitude = Math.sin(phi) * Math.sin(declination) + Math.cos(phi) * Math.cos(declination) * Math.cos(hourAngle);
  return {
    altitude: Math.asin(Math.max(-1, Math.min(1, sinAltitude))) * DEG,
    subSolarLat: declination * DEG,
    subSolarLon: mod((ascension - siderealTime) * DEG + 180, 360) - 180
  };
}

/**
 * Sonnenauf- und -untergang eines Kalendertags (NOAA-Näherung, etwa ±1 Minute) als Ortszeit im Format
 * von Open-Meteo. Bei Polartag oder Polarnacht gibt es keine Zeiten.
 * @param {string} dateKey YYYY-MM-DD
 * @param {number} lat
 * @param {number} lon
 * @param {number} utcOffsetSeconds Zeitverschiebung des Ortes
 * @param {number} [zenithDeg] 90,833° für Auf- und Untergang, 96° für die bürgerliche Dämmerung
 */
export function getSunTimes(dateKey, lat, lon, utcOffsetSeconds, zenithDeg = 90.833) {
  const [y, m, d] = String(dateKey).split('-').map(Number);
  const dayOfYear = Math.round((Date.UTC(y, m - 1, d) - Date.UTC(y, 0, 1)) / 86400000) + 1;
  const B = (2 * Math.PI / 365) * (dayOfYear - 81);
  const eotMin = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
  const decl = 23.44 * RAD * Math.sin(B);
  const phi = Math.max(-89, Math.min(89, lat)) * RAD;
  const cosH = Math.cos(zenithDeg * RAD) / (Math.cos(phi) * Math.cos(decl)) - Math.tan(phi) * Math.tan(decl);
  if (!(Math.abs(cosH) < 1)) return { sunriseIso: null, sunsetIso: null, daylightSec: cosH <= -1 ? 86400 : 0 };

  const halfDayMin = 4 * Math.acos(cosH) * DEG;
  const noonMin = 720 - 4 * lon - eotMin + utcOffsetSeconds / 60;
  const iso = (min) => {
    const t = Math.max(0, Math.min(1439, Math.round(min)));
    return `${dateKey}T${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  return { sunriseIso: iso(noonMin - halfDayMin), sunsetIso: iso(noonMin + halfDayMin), daylightSec: Math.round(halfDayMin * 120) };
}

/** Umriss der Nachtseite der Erde als Folge von [Breite, Länge]. */
export function getTerminatorPolygon(ms, stepDeg = 3) {
  const { subSolarLat, subSolarLon } = getSolarPosition(ms, 0, 0);
  // Genau am Äquator stünde hier eine Division durch null
  const tan = Math.tan(subSolarLat * RAD);
  const slope = Math.abs(tan) < 1e-7 ? (tan < 0 ? -1e-7 : 1e-7) : tan;
  const ring = [];
  for (let lon = -180; lon <= 180; lon += stepDeg) {
    const lat = Math.atan(-Math.cos((lon - subSolarLon) * RAD) / slope) * DEG;
    ring.push([Math.max(-85, Math.min(85, lat)), lon]);
  }
  // Im Nordwinter liegt der Nordpol im Dunkeln, im Nordsommer der Südpol
  const darkPole = subSolarLat < 0 ? 85 : -85;
  ring.push([darkPole, 180], [darkPole, -180], ring[0]);
  return ring;
}
