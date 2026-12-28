/**
 * BEST WEATHER — Aussehen der Tourenkarte
 *
 * Eine helle Wanderkarte aus den Vektorkacheln von OpenFreeMap (Schema von OpenMapTiles). Weil jede Linie erst auf dem Gerät
 * gezeichnet wird, bleibt sie in jeder Stufe scharf. Zwischen Flächen und Linien liegen Schummerung und Höhenlinien aus
 * terrainLayer.js; deshalb gibt es zwei Teile.
 */

import { FONT, NAME_PROPS, createPeakSymbolizer, isClass, rampWidth } from '../map/mapStyle.js';
import { createLineLabel } from './lineLabels.js';
import { poiRules } from './topoPois.js';

/** Farben der Karte. Sie bleibt auch im dunklen Design hell, damit sie in der Sonne lesbar ist. */
const COLORS = Object.freeze({
  land: '#f6f3ea', grass: '#e9f0d3', scrub: '#dbe7bf', wood: '#c3dcab', wetland: '#d5e8de', rock: '#dedad2', ice: '#e3f1fa', sand: '#f1e7c6',
  urban: '#e6e1d8', leisure: '#cfe6b8', building: '#b9aea2', water: '#8fc3e6', stream: '#4f9fd3', park: '#4c9a4a',
  motorway: '#e9824f', major: '#f6b84f', secondary: '#f9de7d', minor: '#ffffff', casing: '#8d8579', rail: '#4d4d55', lift: '#2b2b33',
  track: '#8a5a2b', path: '#b0260f', footway: '#8a6a5c', cycleway: '#1d6fb8', border: '#7d4a9a', cliff: '#7c756c',
  text: '#1c2430', textMinor: '#3d4858', textPeak: '#4a2f12', textWater: '#155a92', textPath: '#7a1f0e', textLift: '#2b2b33', halo: '#ffffff'
});

const isPath = (...subclasses) => (_z, f) => f.props.class === 'path' && subclasses.includes(f.props.subclass);
/** Wege im Gelände; Gehwege und Fußgängerzonen im Ort sind unauffälliger gezeichnet. */
const isTrail = isPath('path', 'bridleway');
const isFootway = isPath('footway', 'pedestrian', 'corridor');
const isTunnel = (f) => f.props.brunnel === 'tunnel';
const byRank = (a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99);

/** Farbige Flächen unter dem Gelände */
export function topoAreaStyle(P) {
  const c = COLORS;
  const area = (dataLayer, fill, filter, minzoom = 0) => ({ dataLayer, minzoom, symbolizer: new P.PolygonSymbolizer({ fill }), filter });
  return {
    backgroundColor: c.land,
    paintRules: [
      area('landcover', c.grass, isClass('grass', 'farmland')),
      area('landcover', c.scrub, (_z, f) => ['scrub', 'heath'].includes(f.props.subclass)),
      area('landcover', c.wetland, isClass('wetland')),
      area('landcover', c.wood, isClass('wood')),
      area('landcover', c.rock, isClass('rock')),
      area('landcover', c.sand, isClass('sand')),
      area('landcover', c.ice, isClass('ice')),
      area('landuse', c.urban, isClass('residential', 'suburb', 'commercial', 'industrial', 'retail', 'quarry')),
      area('landuse', c.leisure, isClass('pitch', 'playground', 'track', 'cemetery', 'stadium'), 13),
      area('water', c.water),
      { dataLayer: 'building', minzoom: 13, symbolizer: new P.PolygonSymbolizer({ fill: c.building, stroke: '#94897d', width: rampWidth([[14, 0], [16, 0.6]]) }) }
    ],
    labelRules: []
  };
}

function lineRules(P) {
  const c = COLORS;
  const line = (color, stops, more = {}) => new P.LineSymbolizer({ color, width: rampWidth(stops), lineCap: 'round', lineJoin: 'round', ...more });
  const dashed = (color, stops, dash, more = {}) => line(color, stops, { dash, lineCap: 'butt', ...more });
  const roads = (minzoom, filter, color, stops) => {
    const isOpen = (z, f) => !isTunnel(f) && filter(z, f);
    const outline = stops.map(([z, width]) => [z, width + (z < 12 ? 0.8 : 1.6)]);
    return [
      { dataLayer: 'transportation', minzoom, symbolizer: line(c.casing, outline, { opacity: 0.75 }), filter: isOpen },
      { dataLayer: 'transportation', minzoom, symbolizer: line(color, stops), filter: isOpen }
    ];
  };
  const kinds = [
    roads(13, isClass('service'), c.minor, [[13, 0.6], [15, 2], [18, 7]]),
    roads(12, isClass('minor', 'raceway', 'busway'), c.minor, [[12, 0.8], [14, 2.2], [16, 5], [18, 11]]),
    roads(9, isClass('secondary', 'tertiary'), c.secondary, [[9, 0.6], [12, 1.8], [14, 3.4], [16, 7], [18, 14]]),
    roads(7, isClass('trunk', 'primary'), c.major, [[7, 0.6], [10, 1.4], [14, 4.4], [16, 8], [18, 16]]),
    roads(5, isClass('motorway'), c.motorway, [[6, 0.8], [10, 2.2], [14, 5.4], [18, 18]])
  ];
  return [
    { dataLayer: 'park', minzoom: 10, symbolizer: dashed(c.park, [[10, 0.8], [14, 1.6]], [8, 4], { opacity: 0.4 }) },
    // Kurze Querstriche unter einer dünnen Linie ergeben die übliche Zeichnung für Felskanten
    { dataLayer: 'mountain_peak', minzoom: 13, symbolizer: dashed(c.cliff, [[13, 2.6], [17, 6]], [1, 3]), filter: isClass('cliff') },
    { dataLayer: 'mountain_peak', minzoom: 13, symbolizer: line(c.cliff, [[13, 0.7], [17, 1.4]]), filter: isClass('cliff') },
    { dataLayer: 'waterway', minzoom: 8, symbolizer: line(c.water, [[8, 0.8], [12, 1.8], [14, 3], [18, 9]]), filter: isClass('river', 'canal') },
    { dataLayer: 'waterway', minzoom: 11, symbolizer: line(c.stream, [[11, 0.5], [14, 1.1], [18, 3]]), filter: (_z, f) => f.props.class === 'stream' && !isTunnel(f) },
    { dataLayer: 'waterway', minzoom: 14, symbolizer: line(c.stream, [[14, 0.6], [18, 1.8]]), filter: (_z, f) => ['ditch', 'drain'].includes(f.props.class) && !isTunnel(f) },
    { dataLayer: 'transportation', minzoom: 12, symbolizer: dashed(c.casing, [[12, 0.8], [15, 1.8], [18, 4]], [4, 4], { opacity: 0.7 }), filter: (_z, f) => isTunnel(f) && !['path', 'rail'].includes(f.props.class) },
    ...kinds.map(([casing]) => casing),
    // Helle Unterlage, damit Wege auch auf Fels und zwischen Höhenlinien auffallen
    { dataLayer: 'transportation', minzoom: 13, symbolizer: line(c.halo, [[13, 2.4], [15, 4], [18, 7]], { opacity: 0.6 }), filter: (_z, f) => f.props.class === 'track' || (f.props.class === 'path' && f.props.subclass !== 'platform') },
    { dataLayer: 'transportation', minzoom: 11, symbolizer: dashed(c.track, [[11, 0.7], [13, 1.2], [15, 2.2], [18, 4.5]], [9, 2.5]), filter: isClass('track') },
    { dataLayer: 'transportation', minzoom: 12, symbolizer: dashed(c.path, [[12, 0.7], [13, 1.1], [15, 1.8], [18, 3]], [4, 2.5]), filter: isTrail },
    { dataLayer: 'transportation', minzoom: 14, symbolizer: dashed(c.footway, [[14, 0.8], [18, 2.2]], [3, 2]), filter: isFootway },
    { dataLayer: 'transportation', minzoom: 14, symbolizer: dashed(c.path, [[14, 2.2], [18, 6]], [1.5, 1.5]), filter: isPath('steps') },
    { dataLayer: 'transportation', minzoom: 12, symbolizer: line(c.cycleway, [[12, 0.8], [15, 1.8], [18, 3.4]]), filter: isPath('cycleway') },
    ...kinds.map(([, fill]) => fill),
    { dataLayer: 'transportation', minzoom: 9, symbolizer: line(c.rail, [[9, 0.7], [14, 1.8], [18, 4]]), filter: (_z, f) => ['rail', 'transit'].includes(f.props.class) && !isTunnel(f) },
    { dataLayer: 'transportation', minzoom: 13, symbolizer: dashed('#ffffff', [[13, 0.8], [18, 2.4]], [6, 6]), filter: (_z, f) => ['rail', 'transit'].includes(f.props.class) && !isTunnel(f) },
    { dataLayer: 'transportation', minzoom: 11, symbolizer: line(c.lift, [[11, 0.7], [14, 1.2], [18, 2]]), filter: isClass('aerialway') },
    { dataLayer: 'transportation', minzoom: 13, symbolizer: dashed(c.lift, [[13, 4], [18, 8]], [1.5, 22], { lineCap: 'butt' }), filter: isClass('aerialway') },
    { dataLayer: 'boundary', symbolizer: dashed(c.border, [[5, 0.8], [10, 1.6], [16, 2.6]], [10, 3, 2, 3], { opacity: 0.8 }), filter: (_z, f) => f.props.admin_level === 2 && !f.props.maritime }
  ];
}

function labelRules(P) {
  const c = COLORS;
  const base = { labelProps: NAME_PROPS, fontFamily: FONT, stroke: c.halo, width: 1.5 };
  const point = (fill, fontSize, fontWeight, more = {}) => new P.CenteredTextSymbolizer({ ...base, fill, fontSize, fontWeight, lineHeight: 1.3, ...more });
  const along = (fill, more = {}) => createLineLabel({ fill, halo: c.halo, ...more });
  const place = (minzoom, maxzoom, classes, symbolizer) => ({ dataLayer: 'place', minzoom, maxzoom, symbolizer, filter: isClass(...classes), sort: byRank });
  const { helpful, busy } = poiRules();
  return [
    place(4, 14, ['city'], point(c.text, (z) => (z >= 11 ? 18 : 14), 700)),
    place(8, 15, ['town'], point(c.text, (z) => (z >= 12 ? 16 : 13), 700)),
    {
      dataLayer: 'mountain_peak', minzoom: 10, symbolizer: createPeakSymbolizer(P, { fill: c.textPeak, stroke: c.halo, fontSize: (z) => (z >= 14 ? 13 : 12), isTopo: true }),
      filter: (z, f) => ['peak', 'volcano'].includes(f.props.class) && (z >= 12 || Number(f.props.rank) <= 2), sort: byRank
    },
    place(10, 16, ['village'], point(c.text, (z) => (z >= 13 ? 15 : 12), 600)),
    ...helpful,
    place(12, 18, ['hamlet', 'suburb', 'quarter', 'neighbourhood', 'isolated_dwelling'], point(c.textMinor, (z) => (z >= 15 ? 13 : 12), 600)),
    {
      dataLayer: 'mountain_peak', minzoom: 13, symbolizer: createPeakSymbolizer(P, { fill: c.textPeak, stroke: c.halo, fontSize: 12, mark: ')(', isTopo: true }),
      filter: isClass('saddle'), sort: byRank
    },
    { dataLayer: 'water_name', minzoom: 11, symbolizer: point(c.textWater, 12, 500, { fontStyle: 'italic' }), filter: (_z, f) => f.geomType === 1 },
    {
      dataLayer: 'transportation_name', minzoom: 11, filter: (_z, f) => ['motorway', 'trunk', 'primary', 'secondary'].includes(f.props.class) && Boolean(f.props.ref),
      symbolizer: new P.ShieldSymbolizer({ labelProps: ['ref'], fontFamily: FONT, fontSize: 12, fontWeight: 700, fill: '#ffffff', background: '#4a5568', padding: 3 })
    },
    { dataLayer: 'transportation_name', minzoom: 13, symbolizer: along(c.textLift, { offset: 6 }), filter: isClass('aerialway') },
    { dataLayer: 'transportation_name', minzoom: 14, symbolizer: along(c.textPath, { offset: 5 }), filter: isClass('path', 'track') },
    {
      dataLayer: 'transportation_name', minzoom: 14, symbolizer: along(c.text, { fontWeight: 500 }),
      filter: (z, f) => isClass('primary', 'secondary', 'tertiary', 'trunk')(z, f) || (z >= 15 && isClass('minor', 'service')(z, f))
    },
    { dataLayer: 'waterway', minzoom: 13, symbolizer: along(c.textWater, { fontStyle: 'italic', fontWeight: 500, offset: 4 }) },
    { dataLayer: 'mountain_peak', minzoom: 14, symbolizer: along(c.textPeak, { fontStyle: 'italic', fontWeight: 500, offset: 5 }), filter: isClass('ridge', 'arete', 'cliff') },
    ...busy,
    {
      dataLayer: 'housenumber', minzoom: 18,
      symbolizer: new P.CenteredTextSymbolizer({ labelProps: ['housenumber'], fontFamily: FONT, fontSize: 12, fontWeight: 500, fill: c.textMinor, stroke: c.halo, width: 1 })
    }
  ];
}

/** Gewässer, Wege, Straßen, Bahnen und alle Beschriftungen über dem Gelände */
export const topoLineStyle = (P) => ({ paintRules: lineRules(P), labelRules: labelRules(P) });
