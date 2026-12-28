/**
 * BEST WEATHER — Hütten, Wasser, Aussicht und andere Orte auf der Tourenkarte
 *
 * Jeder Ort bekommt ein kleines Zeichen und ab einer gewissen Stufe seinen Namen. Was unterwegs hilft, erscheint früher als
 * Läden und Haltestellen im Tal.
 */

import { FONT } from '../map/mapStyle.js';
import { nameOf } from './lineLabels.js';

const RADIUS = 9;
const FONT_SIZE = 12;
const LINE_HEIGHT = 14;
const LINE_CHARS = 16;
/** Zeichen in einem Feld von 12 × 12, gemalt in Weiß */
const SHAPES = {
  hut: 'M6 1 L11.5 6 H10 V11 H7 V8 H5 V11 H2 V6 H0.5 Z',
  shelter: 'M6 2 L12 7 H0 Z M2 7.6 H3.4 V11 H2 Z M8.6 7.6 H10 V11 H8.6 Z',
  view: 'M0.5 6 Q6 0.5 11.5 6 Q6 11.5 0.5 6 Z M6 4 A2 2 0 1 0 6 8 A2 2 0 1 0 6 4 Z',
  water: 'M6 0.8 Q10 6 10 7.8 A4 4 0 0 1 2 7.8 Q2 6 6 0.8 Z',
  tent: 'M6 1.5 L11.5 11 H7.4 L6 7.5 L4.6 11 H0.5 Z',
  food: 'M2.4 1 H3.4 V4 H4 V1 H5 V5 L4.3 6 V11 H3.1 V6 L2.4 5 Z M7.6 1 Q9.8 1.6 9.6 6 H8.8 V11 H7.6 Z',
  lift: 'M0.5 2.6 L11.5 0.8 V1.9 L6.6 2.7 V4.4 H10.5 V10.5 H1.5 V4.4 H5.4 V2.9 L0.5 3.7 Z M3 5.8 V8 H5.4 V5.8 Z M6.6 5.8 V8 H9 V5.8 Z',
  sign: 'M5.4 1 H6.6 V2 H10 L11.6 3.7 L10 5.4 H6.6 V11 H5.4 V8.6 H2 L0.5 7.2 L2 5.8 H5.4 Z',
  picnic: 'M2.5 3 H9.5 V4.4 H7.9 L8.7 6.4 H11.5 V7.6 H9.2 L10.4 10.6 H9 L7.8 7.6 H4.2 L3 10.6 H1.6 L2.8 7.6 H0.5 V6.4 H3.3 L4.1 4.4 H2.5 Z',
  climb: 'M1 11 L5 2 L7 5.6 L8.4 3.6 L11.5 11 Z'
};

const isKind = (cls, ...subclasses) => (props) => props.class === cls && subclasses.includes(props.subclass);
/**
 * @typedef {{ from: number, nameFrom: number, color: string, shape?: keyof typeof SHAPES, letter?: string, isMatch: (props: any) => boolean }} PoiKind
 *   `from` und `nameFrom`: Kartenstufe, ab der Zeichen und Name erscheinen
 */
/** @type {PoiKind[]} Wichtiges zuerst: Bei Platzmangel gewinnt der frühere Eintrag. */
const HELPFUL = [
  { from: 12, nameFrom: 13, color: '#8a3b12', shape: 'hut', isMatch: isKind('lodging', 'alpine_hut', 'wilderness_hut') },
  { from: 13, nameFrom: 14, color: '#2b2b33', shape: 'lift', isMatch: isKind('aerialway', 'station') },
  { from: 12, nameFrom: 13, color: '#2b2b33', letter: 'B', isMatch: isKind('railway', 'station', 'halt') },
  { from: 14, nameFrom: 16, color: '#1d6fb8', shape: 'water', isMatch: isKind('drinking_water', 'drinking_water') },
  { from: 14, nameFrom: 15, color: '#2f7d4f', shape: 'view', isMatch: isKind('attraction', 'viewpoint') },
  { from: 14, nameFrom: 15, color: '#8a3b12', shape: 'shelter', isMatch: isKind('shelter', 'shelter') },
  { from: 14, nameFrom: 15, color: '#2f7d4f', shape: 'tent', isMatch: ({ class: cls }) => cls === 'campsite' },
  { from: 15, nameFrom: 16, color: '#6b5b4a', shape: 'climb', isMatch: ({ class: cls }) => cls === 'climbing' },
  { from: 15, nameFrom: 16, color: '#8a6d1f', shape: 'sign', isMatch: isKind('information', 'guidepost') }
];
/** @type {PoiKind[]} */
const BUSY = [
  { from: 15, nameFrom: 16, color: '#b4531a', shape: 'food', isMatch: isKind('restaurant', 'restaurant', 'biergarten') },
  { from: 15, nameFrom: 17, color: '#2563a8', letter: 'P', isMatch: ({ class: cls, access }) => cls === 'parking' && access !== 'private' },
  { from: 16, nameFrom: 17, color: '#2f7d4f', letter: 'H', isMatch: ({ class: cls }) => cls === 'bus' },
  { from: 16, nameFrom: 18, color: '#2f7d4f', shape: 'picnic', isMatch: isKind('picnic_site', 'picnic_site') },
  { from: 16, nameFrom: 18, color: '#4a5568', letter: 'WC', isMatch: ({ class: cls }) => cls === 'toilets' },
  { from: 16, nameFrom: 17, color: '#b4531a', shape: 'food', isMatch: ({ class: cls }) => ['cafe', 'bakery', 'fast_food'].includes(cls) },
  { from: 16, nameFrom: 17, color: '#8a3b12', letter: 'Ü', isMatch: ({ class: cls }) => cls === 'lodging' },
  { from: 16, nameFrom: 17, color: '#4a5568', letter: '✝', isMatch: ({ class: cls, subclass }) => cls === 'place_of_worship' && subclass === 'christian' }
];

/** Bricht einen Namen an Leerzeichen um. */
export function wrapName(name) {
  const lines = [''];
  for (const word of name.split(' ')) {
    const last = lines.at(-1);
    if (last && `${last} ${word}`.length > LINE_CHARS) lines.push(word);
    else lines[lines.length - 1] = last ? `${last} ${word}` : word;
  }
  return lines;
}

function drawMark(ctx, { color, letter = '' }, shape) {
  Object.assign(ctx, { globalAlpha: 1, fillStyle: color, strokeStyle: '#ffffff', lineWidth: 1.5 });
  ctx.beginPath();
  ctx.arc(0, 0, RADIUS, 0, 2 * Math.PI);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  if (shape) {
    ctx.save();
    ctx.translate(-5.4, -5.4);
    ctx.scale(0.9, 0.9);
    ctx.fill(shape, 'evenodd');
    ctx.restore();
  } else {
    Object.assign(ctx, { font: `700 ${letter.length > 1 ? 9 : 12}px ${FONT}`, textAlign: 'center' });
    ctx.fillText(letter, 0, letter.length > 1 ? 3.2 : 4.3);
    ctx.textAlign = 'start';
  }
}

function drawName(ctx, lines, color) {
  Object.assign(ctx, { font: `600 ${FONT_SIZE}px ${FONT}`, textAlign: 'center', lineJoin: 'round', lineWidth: 3, strokeStyle: '#ffffff', fillStyle: color });
  lines.forEach((text, i) => {
    ctx.strokeText(text, 0, RADIUS + LINE_HEIGHT * (i + 1));
    ctx.fillText(text, 0, RADIUS + LINE_HEIGHT * (i + 1));
  });
  ctx.textAlign = 'start';
}

/** Regel je Art, damit eine Hütte nie einem Parkplatz weicht. */
const ruleOf = (/** @type {PoiKind} */ kind) => {
  const shape = kind.shape ? new Path2D(SHAPES[kind.shape]) : null;
  return {
    dataLayer: 'poi', minzoom: kind.from, filter: (_z, f) => kind.isMatch(f.props),
    symbolizer: {
      place({ zoom, scratch }, [[{ x, y }]], { props }) {
        const name = zoom >= kind.nameFrom ? nameOf(props) : null;
        const lines = name ? wrapName(name) : [];
        scratch.font = `600 ${FONT_SIZE}px ${FONT}`;
        const half = Math.max(0, ...lines.map((text) => scratch.measureText(text).width)) / 2 + 2;
        const bboxes = [{ minX: x - RADIUS - 2, minY: y - RADIUS - 2, maxX: x + RADIUS + 2, maxY: y + RADIUS + 2 }];
        if (lines.length) bboxes.push({ minX: x - half, minY: y + RADIUS, maxX: x + half, maxY: y + RADIUS + LINE_HEIGHT * lines.length + 4 });
        return [{ anchor: { x, y }, bboxes, draw: (ctx) => { drawMark(ctx, kind, shape); drawName(ctx, lines, kind.color); } }];
      }
    }
  };
};

/** Regeln für unterwegs Hilfreiches und für den Rest; dazwischen stehen die Namen von Orten und Straßen. */
export const poiRules = () => ({ helpful: HELPFUL.map(ruleOf), busy: BUSY.map(ruleOf) });
