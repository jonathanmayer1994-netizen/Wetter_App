/**
 * BEST WEATHER — Iterative Ramer-Douglas-Peucker Track Simplification
 * Stack-based (no recursion overflow, no Array.slice()) shared between gpx.worker.js,
 * data tooling, and unit tests.
 */

/**
 * Approximate perpendicular distance (in meters) from `pt` to segment [`lineStart`, `lineEnd`].
 * @param {{ lat: number, lon: number }} pt
 * @param {{ lat: number, lon: number }} lineStart
 * @param {{ lat: number, lon: number }} lineEnd
 * @returns {number}
 */
export function perpendicularDistanceMeters(pt, lineStart, lineEnd) {
  const latScale = 111320;
  const lonScale = 111320 * Math.cos(((lineStart.lat + lineEnd.lat) / 2) * (Math.PI / 180));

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

/**
 * Simplifies an array of `{ lat, lon, ... }` points using iterative RDP.
 * @template {{ lat: number, lon: number }} T
 * @param {T[]} points
 * @param {number} [epsilon=8.0] tolerance in meters
 * @returns {T[]}
 */
export function rdpDecimateIterative(points, epsilon = 8.0) {
  const n = points.length;
  if (n <= 2) return points.slice();

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  /** @type {Array<[number, number]>} */
  const stack = [[0, n - 1]];

  while (stack.length > 0) {
    const seg = stack.pop();
    if (!seg) break;
    const [startIdx, endIdx] = seg;
    if (endIdx - startIdx <= 1) continue;

    let dmax = 0;
    let maxIdx = -1;
    const pStart = points[startIdx];
    const pEnd = points[endIdx];

    for (let i = startIdx + 1; i < endIdx; i++) {
      const d = perpendicularDistanceMeters(points[i], pStart, pEnd);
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
