import { calculateHaversineDistanceKm } from './core/domUtils.js';

/**
 * BEST WEATHER — GPX & Alpine Math Web Worker (Task 6a)
 * Features Ramer-Douglas-Peucker (RDP) point decimation, SAC hiking math,
 * and high-speed Transferable ArrayBuffers for zero-copy UI data transport.
 */

self.onmessage = function (e) {
  const { id, action, payload } = e.data || {};

  if (action === 'parseGPX') {
    try {
      const { xmlString } = payload;
      const parsed = parseGPXFast(xmlString);

      // Extract Transferable TypedArrays for high-speed zero-copy transfer
      const decimated = parsed.decimatedPoints || parsed.points;
      const pointCount = decimated.length;
      const lats = new Float32Array(pointCount);
      const lons = new Float32Array(pointCount);
      const eles = new Float32Array(pointCount);
      const dists = new Float32Array(pointCount);

      for (let i = 0; i < pointCount; i++) {
        lats[i] = decimated[i].lat;
        lons[i] = decimated[i].lon;
        eles[i] = decimated[i].ele;
        dists[i] = decimated[i].distFromStartKm;
      }

      parsed.transferable = {
        lats,
        lons,
        eles,
        dists
      };

      // Post message with transferable buffers
      self.postMessage(
        { id, status: 'success', action: 'parseGPX', data: parsed },
        [lats.buffer, lons.buffer, eles.buffer, dists.buffer]
      );
    } catch (err) {
      self.postMessage({ id, status: 'error', action: 'parseGPX', error: err.message });
    }
  }
};

function calculateHaversineDistance(lat1, lon1, lat2, lon2) {
  return calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) * 1000;
}

/**
 * Echter geometrischer Senkrecht-Abstand (in Metern) im (lat, lon)-Raum für Douglas-Peucker,
 * damit Serpentinen auf der Karte sauber erhalten bleiben.
 */
function perpendicularDistance(pt, lineStart, lineEnd) {
  const latScale = 111320;
  const meanLatRad = ((lineStart.lat + lineEnd.lat) * 0.5) * (Math.PI / 180);
  const lonScale = 111320 * Math.cos(meanLatRad);

  const ax = lineStart.lon * lonScale;
  const ay = lineStart.lat * latScale;
  const bx = lineEnd.lon * lonScale;
  const by = lineEnd.lat * latScale;
  const px = pt.lon * lonScale;
  const py = pt.lat * latScale;

  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;

  if (lenSq === 0) {
    return Math.hypot(px - ax, py - ay);
  }

  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

const MAX_GPX_BYTES = 10 * 1024 * 1024;
const MAX_GPX_POINTS = 100000;

/**
 * Iterative Ramer-Douglas-Peucker simplification (stack-based, no recursion overflow, no Array.slice())
 */
function rdpDecimate(points, epsilon = 8.0) {
  const n = points.length;
  if (n <= 2) return points;

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];

  while (stack.length > 0) {
    const [startIdx, endIdx] = stack.pop();
    if (endIdx - startIdx <= 1) continue;

    let dmax = 0;
    let maxIdx = -1;
    const pStart = points[startIdx];
    const pEnd = points[endIdx];

    for (let i = startIdx + 1; i < endIdx; i++) {
      const d = perpendicularDistance(points[i], pStart, pEnd);
      if (d > dmax) {
        dmax = d;
        maxIdx = i;
      }
    }

    if (dmax > epsilon && maxIdx > startIdx) {
      keep[maxIdx] = 1;
      stack.push([startIdx, maxIdx]);
      stack.push([maxIdx, endIdx]);
    }
  }

  const out = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

function parseGPXFast(xmlString) {
  if (typeof xmlString !== 'string' || xmlString.length === 0) {
    throw new Error('Leere GPX-Datei.');
  }
  if (xmlString.length > MAX_GPX_BYTES) {
    throw new Error('GPX-Datei überschreitet das Limit von 10 MB.');
  }

  const trkpts = [];
  // Unterstützt beliebige Attributreihenfolge (lat/lon oder lon/lat) sowie self-closing <trkpt .../> ohne backtracking-lastiges [\s\S]*?
  const trkptStartRegex = /<trkpt\b([^>]*?)(\/?)>/gi;
  const latAttrRegex = /\blat=["']([^"']+)["']/i;
  const lonAttrRegex = /\blon=["']([^"']+)["']/i;
  const eleRegex = /<ele>([^<]+)<\/ele>/i;
  let match;
  let lastValidEle = 500;

  while ((match = trkptStartRegex.exec(xmlString)) !== null) {
    if (trkpts.length >= MAX_GPX_POINTS) {
      throw new Error(`GPX enthält zu viele Punkte (Limit: ${MAX_GPX_POINTS}).`);
    }
    const attrs = match[1] || '';
    const isSelfClosing = match[2] === '/';
    let inner = '';
    if (!isSelfClosing) {
      const closeIdx = xmlString.indexOf('</trkpt>', trkptStartRegex.lastIndex);
      if (closeIdx !== -1 && closeIdx - trkptStartRegex.lastIndex < 8192) {
        inner = xmlString.slice(trkptStartRegex.lastIndex, closeIdx);
        trkptStartRegex.lastIndex = closeIdx + 8;
      }
    }
    const latMatch = latAttrRegex.exec(attrs);
    const lonMatch = lonAttrRegex.exec(attrs);
    if (!latMatch || !lonMatch) continue;
    const lat = parseFloat(latMatch[1]);
    const lon = parseFloat(lonMatch[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) continue;
    const eleMatch = eleRegex.exec(inner);
    const parsedEle = eleMatch ? parseFloat(eleMatch[1]) : NaN;
    const ele = (Number.isFinite(parsedEle) && parsedEle >= -500 && parsedEle <= 9000) ? parsedEle : lastValidEle;
    lastValidEle = ele;
    trkpts.push({ lat, lon, ele });
  }

  if (trkpts.length === 0) {
    throw new Error('Keine Trackpunkte im GPX gefunden.');
  }

  const points = [];
  let totalDistanceM = 0;
  let totalAscentM = 0;
  let totalDescentM = 0;
  let minEle = Infinity;
  let maxEle = -Infinity;

  let lastEleAnchor = trkpts[0].ele;

  for (let i = 0; i < trkpts.length; i++) {
    const pt = trkpts[i];
    const lat = pt.lat;
    const lon = pt.lon;
    const ele = pt.ele;

    if (i > 0) {
      const prev = points[i - 1];
      // 3D-Haversine Distanz: Berücksichtigung des Höhendeltas dz für reale alpine Wegstrecken
      const dHorizontal = calculateHaversineDistance(prev.lat, prev.lon, lat, lon);
      const dzStep = ele - prev.ele;
      const d3D = Math.sqrt(dHorizontal * dHorizontal + dzStep * dzStep);
      totalDistanceM += d3D;

      const dz = ele - lastEleAnchor;
      if (Math.abs(dz) >= 4.0) {
        if (dz > 0) totalAscentM += dz;
        else totalDescentM += Math.abs(dz);
        lastEleAnchor = ele;
      }
    }

    if (ele < minEle) minEle = ele;
    if (ele > maxEle) maxEle = ele;

    points.push({
      index: i,
      lat,
      lon,
      ele,
      distFromStartKm: Math.round((totalDistanceM / 1000) * 100) / 100
    });
  }

  let trackName = 'GPX-Route';
  const nameMatch = /<name>([^<]+)<\/name>/i.exec(xmlString);
  if (nameMatch && nameMatch[1]) {
    trackName = nameMatch[1].trim();
  }

  // Adaptive Ramer-Douglas-Peucker Decimation: reduces 20.000+ points to ~400-800 key points
  const decimatedPoints = points.length > 500 ? rdpDecimate(points, 7.5) : points;

  // SAC/DAV Marschzeit: 4 km/h flach + 400 Hm/h Anstieg
  const distHours = (totalDistanceM / 1000) / 4.0;
  const ascHours = totalAscentM / 400.0;
  const totalHours = Math.max(distHours, ascHours) + 0.5 * Math.min(distHours, ascHours);
  const hFormatted = Math.floor(totalHours);
  const mFormatted = Math.round((totalHours - hFormatted) * 60);

  // Eingebettete GPX-Wegpunkte (<wpt> — Hütten, Gipfel, Wasser, Parkplätze, Notabstiege) auf Track projizieren
  const waypoints = [];
  const wptRegex = /<wpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/wpt>)/gi;
  const tagVal = (xml, tag) => {
    const m = new RegExp(`<${tag}[^>]*>([^<]+)<\\/${tag}>`, 'i').exec(xml);
    return m && m[1] ? m[1].trim() : '';
  };
  let wMatch;
  while ((wMatch = wptRegex.exec(xmlString)) !== null) {
    const attrs = wMatch[1] || '';
    const inner = wMatch[2] || '';
    const laM = latAttrRegex.exec(attrs);
    const loM = lonAttrRegex.exec(attrs);
    if (!laM || !loM) continue;
    const wLat = parseFloat(laM[1]);
    const wLon = parseFloat(loM[1]);
    if (!Number.isFinite(wLat) || !Number.isFinite(wLon)) continue;
    const rawEle = parseFloat(tagVal(inner, 'ele'));
    const wName = tagVal(inner, 'name') || 'Wegpunkt';
    const wSym = tagVal(inner, 'sym') || tagVal(inner, 'type');

    // Nächsten Trackpunkt bestimmen
    let bestPt = points[0];
    let bestD = Infinity;
    for (let i = 0; i < points.length; i++) {
      const d = calculateHaversineDistance(wLat, wLon, points[i].lat, points[i].lon);
      if (d < bestD) { bestD = d; bestPt = points[i]; }
    }
    if (bestD <= 1500) {
      waypoints.push({
        lat: wLat,
        lon: wLon,
        ele: Number.isFinite(rawEle) ? Math.round(rawEle) : Math.round(bestPt.ele),
        name: wName,
        sym: wSym,
        distFromStartKm: bestPt.distFromStartKm,
        trackIndex: bestPt.index
      });
    }
  }
  waypoints.sort((a, b) => a.distFromStartKm - b.distFromStartKm);

  return {
    success: true,
    name: trackName,
    pointCount: points.length,
    decimatedCount: decimatedPoints.length,
    totalDistanceKm: Math.round((totalDistanceM / 1000) * 10) / 10,
    totalAscentM: Math.round(totalAscentM),
    totalDescentM: Math.round(totalDescentM),
    minElevationM: Math.round(minEle),
    maxElevationM: Math.round(maxEle),
    estimatedDuration: `${hFormatted} h ${mFormatted} min`,
    points,
    decimatedPoints,
    waypoints
  };
}
