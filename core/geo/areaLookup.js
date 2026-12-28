/**
 * BEST WEATHER — Land und Warngebiet eines Punkts (nur Länder aus warningAreas.js)
 */

import { pointInRing } from './terrain.js';
import { WARNING_AREAS } from './warningAreas.js';

function decodeRing(deltas) {
  const ring = [];
  let x = 0;
  let y = 0;
  for (let i = 0; i < deltas.length; i += 2) {
    x += deltas[i];
    y += deltas[i + 1];
    ring.push([x / 100, y / 100]);
  }
  return ring;
}

function kmToRing(lon, lat, ring) {
  const kx = 111.32 * Math.cos((lat * Math.PI) / 180);
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = (ring[j][0] - lon) * kx;
    const ay = (ring[j][1] - lat) * 110.57;
    const dx = (ring[i][0] - lon) * kx - ax;
    const dy = (ring[i][1] - lat) * 110.57 - ay;
    const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

const AREA_MARGIN_KM = 3;

/**
 * Land und Gebiete eines Punkts. Auch Gebiete im Umkreis von 3 km zählen: Die Grenzen sind vereinfacht, und eine Warnung
 * fürs Nachbartal ist besser zu viel als zu wenig.
 */
export function locateWarningArea(lat, lon) {
  let country = null;
  let nearest = Infinity;
  const near = {};
  for (const [code, areas] of Object.entries(WARNING_AREAS)) {
    for (const [name, rings] of Object.entries(areas)) {
      for (const deltas of rings) {
        const ring = decodeRing(deltas);
        const km = pointInRing(lon, lat, ring) ? 0 : kmToRing(lon, lat, ring);
        if (km > AREA_MARGIN_KM) continue;
        (near[code] ||= new Set()).add(name);
        if (km < nearest) {
          nearest = km;
          country = code;
        }
      }
    }
  }
  return {
    country,
    isInside: nearest === 0,
    nearNames: country ? [...near[country]] : [],
    knownNames: new Set(country ? Object.keys(WARNING_AREAS[country]) : [])
  };
}
