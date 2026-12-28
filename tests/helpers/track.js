/** Strecken für Tests: gerade nach Norden, ein Punkt alle 100 m. */

const KM_PER_DEGREE = 111.195;
const START = { lat: 47.5, lon: 10.3 };

/**
 * @param {number} km Länge
 * @param {(km: number) => number | null} heightAt Höhe an einer Stelle
 */
export const line = (km, heightAt) => Array.from({ length: Math.round(km * 10) + 1 }, (_, i) => ({
  lat: Math.round((START.lat + i / 10 / KM_PER_DEGREE) * 1e7) / 1e7, lon: START.lon, ele: heightAt(i / 10)
}));

const asPoint = (p, tag = 'trkpt') => `<${tag} lat="${p.lat}" lon="${p.lon}">${p.ele === null ? '' : `<ele>${p.ele}</ele>`}</${tag}>`;

/** GPX-Text mit einem Abschnitt je Punktliste */
export const gpx = (...segments) => `<?xml version="1.0"?><gpx version="1.1"><trk><name>Testtour</name>${segments.map((points) => `<trkseg>${points.map((p) => asPoint(p)).join('')}</trkseg>`).join('')}</trk></gpx>`;

/** Auf halber Strecke der Gipfel, davor und danach gleichmäßig steil */
export const mountain = (km, base, top) => line(km, (at) => base + (top - base) * (1 - Math.abs(at - km / 2) / (km / 2)));
