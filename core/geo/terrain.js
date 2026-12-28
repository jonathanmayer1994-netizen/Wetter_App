/**
 * BEST WEATHER — Rechnen mit Gelände und Flächen
 */

/**
 * Geländeform aus der Lage zur Umgebung (TPI: Höhe minus mittlere Höhe ringsum) und der Hangneigung.
 * @param {number} tpi
 * @param {number} tilt
 * @returns {string}
 */
export function classifyLandform(tpi, tilt) {
  if (tpi >= 25) return 'Exponierter Gipfel / Scharfer Grat';
  if (tpi >= 10) return 'Kamm / Geländerücken';
  if (tpi <= -25) return 'Tiefe Schlucht / Kessel / Rinne';
  if (tpi <= -10) return 'Mulde / Talboden';
  if (tilt >= 35) return 'Steilwand / Steilhang';
  return 'Offener Hang / Hochplateau';
}

/**
 * Name der Hangrichtung zu einer Himmelsrichtung in Grad.
 * @param {number} compassDeg
 * @returns {string}
 */
export function getAspectName(compassDeg) {
  const names = ['Nordhang', 'Nordosthang', 'Osthang', 'Südosthang', 'Südhang', 'Südwesthang', 'Westhang', 'Nordwesthang'];
  return names[Math.round((((compassDeg % 360) + 360) % 360) / 45) % 8];
}

/**
 * Himmelsrichtung vom ersten zum zweiten Punkt in Grad (0–360).
 * @param {number} lat1
 * @param {number} lon1
 * @param {number} lat2
 * @param {number} lon2
 * @returns {number}
 */
export function calculateBearing(lat1, lon1, lat2, lon2) {
  const toRad = Math.PI / 180;
  const toDeg = 180 / Math.PI;
  const dLon = (lon2 - lon1) * toRad;
  const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
  const x =
    Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) -
    Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
  return ((Math.atan2(y, x) * toDeg) + 360) % 360;
}

/**
 * Liegt der Punkt in einem GeoJSON-Ring ([lon, lat][])? Strahlverfahren.
 * @param {number} lon
 * @param {number} lat
 * @param {Array<[number, number]>} ring
 * @returns {boolean}
 */
export function pointInRing(lon, lat, ring) {
  if (!Array.isArray(ring) || ring.length < 3) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    const intersect =
      ((yi > lat) !== (yj > lat)) &&
      (lon < ((xj - xi) * (lat - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/** Ein Polygon ist sein Außenring ohne die Löcher darin. */
const inPolygon = (lon, lat, [outer, ...holes]) => pointInRing(lon, lat, outer) && !holes.some((hole) => pointInRing(lon, lat, hole));

/**
 * Liegt der Punkt in einer GeoJSON-Fläche (Polygon oder MultiPolygon)?
 * @param {number} lon
 * @param {number} lat
 * @param {{ type?: string, coordinates?: any } | null | undefined} geom
 * @returns {boolean}
 */
export function pointInGeoJsonGeom(lon, lat, geom) {
  if (!geom?.coordinates) return false;
  if (geom.type === 'Polygon') return inPolygon(lon, lat, geom.coordinates);
  return geom.type === 'MultiPolygon' && geom.coordinates.some((polygon) => inPolygon(lon, lat, polygon));
}
