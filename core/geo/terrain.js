/**
 * BEST WEATHER — Pure Geo & Terrain Domain Helpers
 * Extracted from microEngine.js (Strangler-Fig P3) for reuse & unit testing.
 */

/**
 * Classifies alpine landform from Topographic Position Index (TPI) and slope tilt.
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
 * Formats compass azimuth (0–360°) into alpine aspect label.
 * @param {number} compassDeg
 * @returns {string}
 */
export function getAspectName(compassDeg) {
  if (compassDeg >= 337.5 || compassDeg < 22.5) return 'Nordwand (75°)';
  if (compassDeg >= 22.5 && compassDeg < 67.5) return 'Nordostflanke (50°)';
  if (compassDeg >= 67.5 && compassDeg < 112.5) return 'Ostwand / Ostflanke (50°)';
  if (compassDeg >= 112.5 && compassDeg < 157.5) return 'Südostflanke (45°)';
  if (compassDeg >= 157.5 && compassDeg < 202.5) return 'Südwand / Südhang (45°)';
  if (compassDeg >= 202.5 && compassDeg < 247.5) return 'Südwestflanke (45°)';
  if (compassDeg >= 247.5 && compassDeg < 292.5) return 'Westwand / Westflanke (50°)';
  return 'Nordwestflanke (60°)';
}

/**
 * Computes geodetic bearing between two WGS84 coordinates in degrees (0–360).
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
 * Ray-casting point-in-polygon check for GeoJSON linear rings ([lon, lat][]).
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

/**
 * Checks whether (lon, lat) lies inside a GeoJSON Polygon or MultiPolygon geometry.
 * @param {number} lon
 * @param {number} lat
 * @param {{ type?: string, coordinates?: any } | null | undefined} geom
 * @returns {boolean}
 */
export function pointInGeoJsonGeom(lon, lat, geom) {
  if (!geom || !geom.coordinates) return false;
  if (geom.type === 'Polygon') {
    return pointInRing(lon, lat, geom.coordinates[0]);
  }
  if (geom.type === 'MultiPolygon') {
    return geom.coordinates.some((poly) => pointInRing(lon, lat, poly[0]));
  }
  return false;
}
