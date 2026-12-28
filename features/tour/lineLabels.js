/**
 * BEST WEATHER — Namen entlang gewundener Linien
 *
 * Der Zeichner der Karte beschriftet nur fast gerade Stücke. Bergwege und Bäche haben die selten, deshalb setzt dieser Baustein
 * jeden Buchstaben einzeln auf die Linie. Zu enge Kurven bleiben ohne Namen, dort wäre er nicht lesbar.
 */

import { FONT, NAME_PROPS } from '../map/mapStyle.js';

/** So weit darf sich die Schrift von Buchstabe zu Buchstabe drehen (Bogenmaß, etwa 25°). */
const MAX_TURN = 0.44;
/** Rücken zwei Buchstaben in einer Innenkurve näher zusammen als dieser Anteil ihres Abstands, überdecken sie sich. */
const MIN_SPACING = 0.9;
/** So weit darf sie sich über den ganzen Namen drehen (rund 100°). */
const MAX_TOTAL_TURN = 1.75;
const MAX_CHARS = 48;

/** Name eines Kartenteils in der besten vorhandenen Sprache oder null. */
export function nameOf(props) {
  const key = NAME_PROPS.find((name) => typeof props[name] === 'string' && props[name]);
  return key ? props[key] : null;
}

/** Abstand jedes Punktes vom Anfang der Linie. */
function distancesOf(line) {
  const out = [0];
  for (let i = 1; i < line.length; i++) out.push(out[i - 1] + Math.hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y));
  return out;
}

/** Punkt in einem Abstand vom Anfang. */
function pointAt(line, distances, distance) {
  let i = 1;
  while (i < line.length - 1 && distances[i] < distance) i++;
  const span = distances[i] - distances[i - 1] || 1;
  const share = (distance - distances[i - 1]) / span;
  return { x: line[i - 1].x + (line[i].x - line[i - 1].x) * share, y: line[i - 1].y + (line[i].y - line[i - 1].y) * share };
}

/**
 * Lage der Buchstaben ab einer Stelle der Linie oder null, wenn die Kurve zu eng ist.
 * @param {Array<{ x: number, y: number }>} line
 * @param {number[]} distances Abstand jedes Punktes vom Anfang
 * @param {number[]} widths Breite je Buchstabe
 * @param {number} start Abstand vom Anfang, an dem der Name beginnt
 * @param {number} offset Abstand der Schrift über der Linie
 * @returns {Array<{ x: number, y: number, angle: number }> | null} Fußpunkt und Drehung je Buchstabe
 */
export function placeLetters(line, distances, widths, start, offset) {
  const total = widths.reduce((a, b) => a + b, 0);
  // Von links nach rechts lesbar, auch wenn die Linie andersherum verläuft
  const isReversed = pointAt(line, distances, start + total).x < pointAt(line, distances, start).x;
  const letters = [];
  let done = 0;
  let turn = 0;
  for (const width of widths) {
    const from = isReversed ? total - done : done;
    const direction = isReversed ? -1 : 1;
    // Die Richtung aus einem etwas längeren Stück glättet kleine Zacken der Linie
    const reach = Math.max(width, 14) / 2;
    const middle = start + from + (direction * width) / 2;
    const [a, b] = [pointAt(line, distances, middle - direction * reach), pointAt(line, distances, middle + direction * reach)];
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const letter = { x: (a.x + b.x) / 2 + Math.sin(angle) * offset, y: (a.y + b.y) / 2 - Math.cos(angle) * offset, angle };
    const last = letters.at(-1);
    if (last) {
      if (Math.hypot(letter.x - last.x, letter.y - last.y) < (MIN_SPACING * (width + widths[letters.length - 1])) / 2) return null;
      const change = Math.abs(Math.atan2(Math.sin(angle - last.angle), Math.cos(angle - last.angle)));
      turn += change;
      if (change > MAX_TURN || turn > MAX_TOTAL_TURN) return null;
    }
    letters.push(letter);
    done += width;
  }
  return letters;
}

/**
 * Beschriftung für protomaps-leaflet.
 * @param {{ fill: string, halo: string, fontSize?: number, fontWeight?: number, fontStyle?: string, offset?: number, repeatDistance?: number }} options
 *   `offset`: Abstand über der Linie, 0 heißt mittig darauf
 */
export function createLineLabel({ fill, halo, fontSize = 12, fontWeight = 600, fontStyle = 'normal', offset = 0, repeatDistance = 420 }) {
  const font = `${fontStyle} ${fontWeight} ${fontSize}px ${FONT}`;
  const baseline = offset > 0 ? 0 : fontSize * 0.36;

  function draw(ctx, letters, chars, anchor) {
    Object.assign(ctx, { globalAlpha: 1, font, textAlign: 'center', lineJoin: 'round', lineWidth: 3, strokeStyle: halo, fillStyle: fill });
    for (const method of ['strokeText', 'fillText']) {
      letters.forEach(({ x, y, angle }, i) => {
        ctx.save();
        ctx.translate(x - anchor.x, y - anchor.y);
        ctx.rotate(angle);
        ctx[method](chars[i], 0, baseline);
        ctx.restore();
      });
    }
    ctx.textAlign = 'start';
  }

  return {
    place({ scratch }, lines, { props }) {
      const text = nameOf(props);
      if (!text || text.length > MAX_CHARS) return undefined;
      scratch.font = font;
      const chars = [...text];
      const widths = chars.map((char) => scratch.measureText(char).width);
      const total = widths.reduce((a, b) => a + b, 0);
      const labels = [];
      for (const line of lines) {
        const distances = distancesOf(line);
        const free = distances.at(-1) - total;
        if (free < fontSize) continue;
        const count = Math.max(1, Math.floor(free / repeatDistance));
        for (let n = 0; n < count; n++) {
          // Von der Mitte jedes Abschnitts aus die nächste Stelle, die gerade genug ist
          const middle = ((n + 0.5) / count) * free;
          const tries = [0, 0.12, -0.12, 0.24, -0.24, 0.38, -0.38].map((shift) => middle + (shift * free) / count);
          let letters = null;
          for (const start of tries) letters ??= placeLetters(line, distances, widths, start, offset);
          if (!letters) continue;
          const half = fontSize * 0.7;
          const { x: anchorX, y: anchorY } = letters[letters.length >> 1];
          // Der Zeichner misst Abstände mit den Methoden seiner eigenen Punkte
          const anchor = Object.assign(line[0].clone(), { x: anchorX, y: anchorY });
          const shown = letters;
          labels.push({
            anchor, deduplicationKey: text, deduplicationDistance: repeatDistance,
            bboxes: letters.map(({ x, y }) => ({ minX: x - half, minY: y - half, maxX: x + half, maxY: y + half })),
            draw: (ctx) => draw(ctx, shown, chars, anchor)
          });
        }
      }
      return labels.length ? labels : undefined;
    }
  };
}
