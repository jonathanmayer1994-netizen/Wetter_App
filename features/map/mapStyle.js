/**
 * BEST WEATHER — Aussehen der Wetterkarte: Farben, Linien und Beschriftung
 *
 * Regeln für den Zeichner protomaps-leaflet. Er wird erst mit der Karte geladen, deshalb bekommen sie ihn als `P` übergeben.
 */

export const FONT = '-apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif';

/** @type {Record<string, Record<string, string>>} Farben der Kartenteile je Darstellung */
const THEMES = Object.freeze({
  dark: {
    land: '#38445a', water: '#16294a', wood: '#33493f', grass: '#3a4c4c', ice: '#6d83a6', rock: '#434f63',
    urban: '#465470', roadMajor: '#94a4c0', roadMinor: '#65748f', rail: '#6c7a94', path: '#7f8ea8',
    border: '#c3d0e4', borderMinor: '#8494ae',
    text: '#f1f5fb', textMinor: '#c9d4e4', textPeak: '#e4d7bd', textWater: '#8fb4e0', halo: '#0b1220'
  },
  light: {
    land: '#f3f1ea', water: '#a9cdea', wood: '#cfe3c1', grass: '#e1ecd0', ice: '#eaf4fb', rock: '#e4e0d8',
    urban: '#e6e2da', roadMajor: '#f0b765', roadMinor: '#ffffff', rail: '#a9a9ad', path: '#b59b7c',
    border: '#6b5a7d', borderMinor: '#a99bb5',
    text: '#1c2430', textMinor: '#3d4858', textPeak: '#5b4326', textWater: '#2b5f92', halo: '#ffffff'
  }
});

export const isClass = (...names) => (_z, f) => names.includes(f.props.class);
/** Linienbreite je Kartenstufe, dazwischen gemittelt */
export const rampWidth = (stops) => (z) => {
  if (z <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [z0, w0] = stops[i - 1];
    const [z1, w1] = stops[i];
    if (z <= z1) return w0 + (w1 - w0) * ((z - z0) / (z1 - z0));
  }
  return stops[stops.length - 1][1];
};

function borderRules(P, c) {
  const line = (color, width, dash) => new P.LineSymbolizer({ color, width, ...(dash ? { dash, dashColor: color, dashWidth: width } : {}) });
  return [
    { dataLayer: 'boundary', minzoom: 6, symbolizer: line(c.borderMinor, 0.8, [3, 3]), filter: (_z, f) => f.props.admin_level === 4 && !f.props.maritime },
    { dataLayer: 'boundary', symbolizer: line(c.border, rampWidth([[4, 0.8], [9, 1.5], [14, 2.4]])), filter: (_z, f) => f.props.admin_level === 2 && !f.props.maritime }
  ];
}

function paintRules(P, c) {
  const fill = (color, opacity = 1) => new P.PolygonSymbolizer({ fill: color, opacity });
  const line = (color, stops) => new P.LineSymbolizer({ color, width: rampWidth(stops), lineCap: 'round', lineJoin: 'round' });
  return [
    { dataLayer: 'landcover', symbolizer: fill(c.grass), filter: isClass('grass', 'farmland', 'wetland') },
    { dataLayer: 'landcover', symbolizer: fill(c.wood), filter: isClass('wood') },
    { dataLayer: 'landcover', symbolizer: fill(c.rock), filter: isClass('rock', 'sand') },
    { dataLayer: 'landcover', symbolizer: fill(c.ice), filter: isClass('ice') },
    { dataLayer: 'landuse', symbolizer: fill(c.urban), filter: isClass('residential', 'suburb', 'commercial', 'industrial', 'retail') },
    { dataLayer: 'water', symbolizer: fill(c.water) },
    { dataLayer: 'waterway', minzoom: 8, symbolizer: line(c.water, [[8, 0.8], [14, 2.6]]), filter: isClass('river', 'canal') },
    { dataLayer: 'waterway', minzoom: 12, symbolizer: line(c.water, [[12, 0.6], [16, 1.6]]), filter: isClass('stream') },
    { dataLayer: 'building', minzoom: 14, symbolizer: fill(c.roadMinor, 0.55) },
    { dataLayer: 'transportation', minzoom: 13, symbolizer: new P.LineSymbolizer({ color: c.path, width: 0.9, dash: [3, 2], dashColor: c.path, dashWidth: 0.9 }), filter: isClass('path', 'track') },
    { dataLayer: 'transportation', minzoom: 10, symbolizer: line(c.rail, [[10, 0.6], [15, 1.4]]), filter: isClass('rail') },
    { dataLayer: 'transportation', minzoom: 12, symbolizer: line(c.roadMinor, [[12, 0.7], [15, 3], [18, 8]]), filter: isClass('minor', 'service') },
    { dataLayer: 'transportation', minzoom: 9, symbolizer: line(c.roadMinor, [[9, 0.6], [12, 1.6], [15, 4.5], [18, 11]]), filter: isClass('secondary', 'tertiary') },
    { dataLayer: 'transportation', minzoom: 7, symbolizer: line(c.roadMajor, [[7, 0.5], [10, 1.2], [14, 4], [18, 13]]), filter: isClass('trunk', 'primary') },
    { dataLayer: 'transportation', minzoom: 6, symbolizer: line(c.roadMajor, [[6, 0.7], [10, 2], [14, 5], [18, 15]]), filter: isClass('motorway') }
  ];
}

export const NAME_PROPS = ['name:de', 'name:latin', 'name'];

/**
 * Gipfel mit Höhe: „▲ Zugspitze 2962 m“. Mit `isTopo` erscheinen auch namenlose Punkte, allein mit ihrer Höhe.
 * @param {any} P
 * @param {{ fill: string, stroke: string, fontSize?: number | ((z: number) => number), mark?: string, isTopo?: boolean }} options
 */
export function createPeakSymbolizer(P, { fill, stroke, fontSize = 11, mark = '▲', isTopo = false }) {
  const text = new P.CenteredTextSymbolizer({
    labelProps: ['bwPeak'], fontFamily: FONT, fill, stroke, width: 1.4, fontSize, fontWeight: 600, lineHeight: 1.35, maxLineChars: 14
  });
  return {
    place(layout, geom, feature) {
      const p = feature.props;
      const name = p['name:de'] || p['name:latin'] || p.name;
      const ele = Math.round(Number(p.ele));
      if (!name && !(isTopo && ele > 0)) return undefined;
      const isSpotHeight = /^P\.?\s*\d+/.test(name);
      p.bwPeak = [`${mark}\u00a0${name || `${ele}\u00a0m`}`, name && ele > 0 && !isSpotHeight ? `${ele}\u00a0m` : ''].filter(Boolean).join(' ');
      return text.place(layout, geom, feature);
    }
  };
}

function labelRules(P, c) {
  const byRank = (a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99);
  const text = (fill, fontSize, fontWeight, extra = {}) => new P.CenteredTextSymbolizer({
    labelProps: NAME_PROPS, fontFamily: FONT, fill, stroke: c.halo, width: 1.4, fontSize, fontWeight, lineHeight: 1.35, ...extra
  });
  const peakSymbolizer = createPeakSymbolizer(P, { fill: c.textPeak, stroke: c.halo });
  return [
    { dataLayer: 'place', maxzoom: 6, symbolizer: text(c.textMinor, 12, 600, { textTransform: 'uppercase', letterSpacing: 1 }), filter: isClass('country'), sort: byRank },
    { dataLayer: 'place', minzoom: 5, symbolizer: text(c.text, (z) => (z >= 11 ? 16 : 13), 700), filter: (z, f) => f.props.class === 'city' && (z >= 7 || Number(f.props.rank) <= 6), sort: byRank },
    { dataLayer: 'place', minzoom: 8, symbolizer: text(c.text, (z) => (z >= 12 ? 14 : 12), 600), filter: (z, f) => f.props.class === 'town' && (z >= 9 || Number(f.props.rank) <= 11), sort: byRank },
    { dataLayer: 'mountain_peak', minzoom: 10, symbolizer: peakSymbolizer, filter: (z, f) => ['peak', 'volcano'].includes(f.props.class) && (z >= 12 || Number(f.props.rank) <= 2), sort: byRank },
    { dataLayer: 'place', minzoom: 10, symbolizer: text(c.textMinor, (z) => (z >= 13 ? 13 : 11), 600), filter: isClass('village'), sort: byRank },
    { dataLayer: 'place', minzoom: 13, symbolizer: text(c.textMinor, 11, 500), filter: isClass('hamlet', 'suburb', 'neighbourhood', 'quarter'), sort: byRank },
    { dataLayer: 'water_name', minzoom: 9, symbolizer: text(c.textWater, 11, 500, { fontStyle: 'italic' }), filter: isClass('lake', 'sea', 'ocean') }
  ];
}

/** Flächen und Straßen der Wetterkarte oder, mit `labels`, Grenzen und Namen. @param {'dark' | 'light'} themeName */
export const weatherMapStyle = (themeName, { labels }) => (P) => {
  const theme = THEMES[themeName];
  if (labels) return { paintRules: borderRules(P, theme), labelRules: labelRules(P, theme) };
  return { backgroundColor: theme.land, paintRules: paintRules(P, theme), labelRules: [] };
};
