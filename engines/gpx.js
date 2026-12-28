/**
 * BEST WEATHER — GPX-Dateien lesen
 *
 * Läuft im Worker und ersatzweise im Hauptthread. Fehlende Höhen werden nicht erfunden: Einzelne Lücken schließt
 * die Strecke zwischen zwei bekannten Punkten, ganze Tracks ohne Höhen ergänzt core/geo/terrainTiles.js.
 */

import { calculateHaversineDistanceKm } from '../core/domUtils.js';
import { rdpDecimateIterative } from '../core/gpx/rdp.js';

export const GPX_LIMITS = Object.freeze({ bytes: 10 * 1024 * 1024, points: 100000 });
/** Kleinere Höhenunterschiede sind Messrauschen und zählen nicht als Auf- oder Abstieg. */
const CLIMB_NOISE_M = 5;
/** Neuer Abschnitt der Datei: Eine größere Lücke wurde nicht zu Fuß zurückgelegt. */
const SEGMENT_GAP_KM = 0.5;
const WAYPOINT_REACH_KM = 1.5;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function plain(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
      if (code[0] !== '#') return ENTITIES[code.toLowerCase()] || whole;
      const n = /^#x/i.test(code) ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    })
    .replace(/\s+/g, ' ').trim();
}

const attribute = (tag, name) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']+)["']`, 'i').exec(tag)?.[1];
const child = (xml, name) => plain(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i').exec(xml)?.[1]);

/** Alle Elemente eines Namens der Reihe nach; sucht vorwärts und bleibt damit auch bei sehr großen Dateien schnell. */
function* elements(xml, name) {
  const open = new RegExp(`<((?:\\w+:)?${name})\\b([^>]*)>`, 'gi');
  let match;
  while ((match = open.exec(xml)) !== null) {
    let body = '';
    if (!match[2].endsWith('/')) {
      const end = xml.indexOf(`</${match[1]}>`, open.lastIndex);
      if (end < 0) return;
      body = xml.slice(open.lastIndex, end);
      open.lastIndex = end;
    }
    yield { tag: match[2], body, index: match.index };
  }
}

function readPosition({ tag, body }) {
  const lat = parseFloat(attribute(tag, 'lat'));
  const lon = parseFloat(attribute(tag, 'lon'));
  if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return null;
  const ele = parseFloat(child(body, 'ele'));
  return { lat, lon, ele: ele >= -500 && ele <= 9000 ? ele : null };
}

function readPoints(xml, name) {
  const points = [];
  let segmentEnd = 0;
  for (const element of elements(xml, name)) {
    if (points.length >= GPX_LIMITS.points) throw new Error(`Die Datei hat mehr als ${GPX_LIMITS.points.toLocaleString('de-DE')} Punkte.`);
    const point = readPosition(element);
    if (!point) continue;
    if (points.length && element.index > segmentEnd) point.startsSegment = true;
    if (element.index > segmentEnd) {
      const end = xml.slice(element.index).search(name === 'trkpt' ? /<\/(?:\w+:)?trkseg>/i : /<\/(?:\w+:)?rte>/i);
      segmentEnd = end < 0 ? Infinity : element.index + end;
    }
    points.push(point);
  }
  return points;
}

/** Schließt Höhenlücken zwischen bekannten Punkten nach der zurückgelegten Strecke. */
function interpolateHeights(points) {
  const isKnown = points.map((p) => p.ele !== null);
  let before = -1;
  let after = isKnown.indexOf(true);
  if (after < 0) return;
  points.forEach((p, i) => {
    if (isKnown[i]) {
      before = i;
      return;
    }
    if (after < i) after = isKnown.indexOf(true, i);
    if (before < 0 || after < 0) {
      p.ele = points[before < 0 ? after : before].ele;
      return;
    }
    const [a, b] = [points[before], points[after]];
    const share = b.distFromStartKm > a.distFromStartKm ? (p.distFromStartKm - a.distFromStartKm) / (b.distFromStartKm - a.distFromStartKm) : 0;
    p.ele = a.ele + share * (b.ele - a.ele);
  });
}

/** Strecke, Höhenmeter und höchster Punkt eines Tracks mit fertigen Höhen. */
function measureTrack(points) {
  let ascentM = 0;
  let descentM = 0;
  const heights = points.map((p) => p.ele).filter((e) => e !== null);
  if (heights.length === points.length) {
    let anchor = points[0].ele;
    for (const { ele } of points) {
      if (Math.abs(ele - anchor) < CLIMB_NOISE_M) continue;
      if (ele > anchor) ascentM += ele - anchor;
      else descentM += anchor - ele;
      anchor = ele;
    }
  }
  const hasHeights = heights.length === points.length;
  return {
    totalDistanceKm: Math.round(points[points.length - 1].distFromStartKm * 10) / 10,
    hasHeights,
    totalAscentM: hasHeights ? Math.round(ascentM) : null,
    totalDescentM: hasHeights ? Math.round(descentM) : null,
    minElevationM: hasHeights ? Math.round(heights.reduce((a, b) => Math.min(a, b))) : null,
    maxElevationM: hasHeights ? Math.round(heights.reduce((a, b) => Math.max(a, b))) : null
  };
}

/**
 * Dünnt dichte Aufzeichnungen aus und füllt weite Abstände geplanter Routen auf, damit Höhe, Hangneigung und
 * Wetter auch zwischen zwei Abzweigungen stimmen.
 */
function resample(all, km) {
  const spacing = Math.max(0.05, km / 800);
  let kept = all;
  if (all.length > 500) {
    const highest = all.reduce((best, p) => (p.ele !== null && p.ele > (best.ele ?? -Infinity) ? p : best), all[0]);
    const corners = new Set(rdpDecimateIterative(all, 7.5)).add(highest);
    let lastKm = -Infinity;
    kept = all.filter((p) => {
      if (!corners.has(p) && p.distFromStartKm - lastKm < spacing) return false;
      lastKm = p.distFromStartKm;
      return true;
    });
  }
  return kept.flatMap((p, i) => {
    const prev = kept[i - 1];
    const count = prev ? Math.floor((p.distFromStartKm - prev.distFromStartKm) / Math.max(0.1, 2 * spacing)) : 0;
    const between = Array.from({ length: count }, (_, n) => {
      const share = (n + 1) / (count + 1);
      const mix = (key) => prev[key] + share * (p[key] - prev[key]);
      return { lat: mix('lat'), lon: mix('lon'), ele: p.ele === null ? null : mix('ele'), distFromStartKm: mix('distFromStartKm') };
    });
    return [...between, p];
  });
}

/** Baut aus Punkten mit Breite, Länge und Höhe einen Track mit Strecke und Kennzahlen. */
function buildTrack(rawPoints, { name = '', waypoints = [] } = {}) {
  if (rawPoints.length < 2) throw new Error('Die Datei enthält keine Strecke.');
  let km = 0;
  const all = rawPoints.map((p, i) => {
    if (i > 0) {
      const step = calculateHaversineDistanceKm(rawPoints[i - 1].lat, rawPoints[i - 1].lon, p.lat, p.lon);
      if (!p.startsSegment || step <= SEGMENT_GAP_KM) km += step;
    }
    return { lat: p.lat, lon: p.lon, ele: p.ele, distFromStartKm: km };
  });
  // Manche Planer schreiben überall 0 m statt keiner Höhe
  if (all.every((p) => p.ele === 0)) all.forEach((p) => { p.ele = null; });
  if (all.filter((p) => p.ele !== null).length < all.length / 2) all.forEach((p) => { p.ele = null; });
  else interpolateHeights(all);

  // Kennzahlen aus allen Punkten, gerechnet und gezeichnet wird mit einer gleichmäßig verteilten Auswahl
  const facts = measureTrack(all);
  const points = resample(all, km).map((p, index) => ({ index, ...p }));

  const placed = waypoints.map((w) => {
    let nearest = null;
    let nearestKm = Infinity;
    for (const p of points) {
      const d = calculateHaversineDistanceKm(w.lat, w.lon, p.lat, p.lon);
      if (d < nearestKm) {
        nearestKm = d;
        nearest = p;
      }
    }
    return nearestKm <= WAYPOINT_REACH_KM ? { name: w.name, lat: w.lat, lon: w.lon, ele: w.ele, pointIndex: nearest.index, distFromStartKm: nearest.distFromStartKm } : null;
  }).filter(Boolean).sort((a, b) => a.distFromStartKm - b.distFromStartKm);
  return { name, points, waypoints: placed, ...facts };
}

/**
 * Liest eine GPX-Datei: Tracks, ersatzweise geplante Routen, dazu benannte Wegpunkte.
 * Wirft einen Fehler mit verständlichem Text, wenn die Datei nicht verwendbar ist.
 */
export function parseGpx(xml, { fallbackName = '' } = {}) {
  if (typeof xml !== 'string' || !xml.trim()) throw new Error('Die Datei ist leer.');
  if (xml.length > GPX_LIMITS.bytes) throw new Error('Die Datei ist größer als 10 MB.');
  const clean = xml.includes('<!--') ? xml.replace(/<!--[\s\S]*?-->/g, '') : xml;
  let points = readPoints(clean, 'trkpt');
  const isTrack = points.length > 0;
  if (!isTrack) points = readPoints(clean, 'rtept');
  if (!points.length) throw new Error('In der Datei stehen keine Streckenpunkte.');

  const head = new RegExp(`<(?:\\w+:)?${isTrack ? 'trk' : 'rte'}\\b[^>]*>([\\s\\S]*?)<(?:\\w+:)?${isTrack ? 'trkseg' : 'rtept'}\\b`, 'i').exec(clean)?.[1] || '';
  const metadata = new RegExp('<(?:\\w+:)?metadata\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?metadata>', 'i').exec(clean)?.[1] || '';
  const waypoints = [];
  for (const element of elements(clean, 'wpt')) {
    const position = readPosition(element);
    const name = child(element.body, 'name');
    if (position && name && waypoints.length < 60) waypoints.push({ ...position, name: name.slice(0, 60) });
  }
  return buildTrack(points, { name: (child(head, 'name') || child(metadata, 'name') || fallbackName).slice(0, 80), waypoints });
}

/** Setzt Höhen aus dem Geländemodell ein, wenn die Datei keine enthält. */
export function withTerrainHeights(track, terrain) {
  if (track.hasHeights || !terrain?.length || terrain.some((t) => !t)) return track;
  const points = track.points.map((p, i) => ({ ...p, ele: terrain[i].elevation }));
  return { ...track, points, ...measureTrack(points), heightsFromTerrain: true };
}
