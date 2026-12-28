/**
 * BEST WEATHER — Pollenflug
 *
 * Gemeinsam genutzt von App, Pollen-Alarm und Push-Dienst, deshalb ohne Zugriff auf die Seite. Die Werte
 * kommen vom Copernicus-Atmosphärendienst, der Regen und Höhe bereits einrechnet; sie bleiben unverändert.
 */

import { shortWeekday } from './timeUtils.js';

/** Klassengrenzen in Pollen/m³ nach MeteoSchweiz („Belastungsklassen der allergenen Pollenarten“, 10.01.2024). */
export const POLLEN_SPECIES = [
  { key: 'alder', apiField: 'alder_pollen', name: 'Erle', icon: '🌳', limits: [1, 11, 70, 250] },
  { key: 'birch', apiField: 'birch_pollen', name: 'Birke', icon: '🌿', limits: [1, 11, 70, 300] },
  { key: 'grass', apiField: 'grass_pollen', name: 'Gräser', icon: '🌾', limits: [1, 20, 50, 150] },
  { key: 'mugwort', apiField: 'mugwort_pollen', name: 'Beifuß', icon: '🪴', limits: [1, 6, 15, 50] },
  { key: 'ragweed', apiField: 'ragweed_pollen', name: 'Ambrosia', icon: '🌼', limits: [1, 6, 11, 40] }
];

export const ALL_POLLEN_KEYS = POLLEN_SPECIES.map(s => s.key);

const LEVELS = [
  { level: 0, label: 'Keine', color: 'var(--scale-1)' },
  { level: 1, label: 'Gering', color: 'var(--scale-3)' },
  { level: 2, label: 'Mäßig', color: 'var(--scale-4)' },
  { level: 3, label: 'Hoch', color: 'var(--scale-5)' },
  { level: 4, label: 'Sehr hoch', color: 'var(--scale-6)' }
];

const DEFAULT_POLLEN_PROFILE = {
  enabled: true,
  allergens: [...ALL_POLLEN_KEYS],
  sensitivity: 'normal' // 'normal' | 'sensitive'
};

export function normalizePollenProfile(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_POLLEN_PROFILE, allergens: [...ALL_POLLEN_KEYS] };
  const allergens = Array.isArray(raw.allergens) ? raw.allergens.filter((k) => ALL_POLLEN_KEYS.includes(k)) : [];
  return {
    enabled: raw.enabled !== false,
    allergens: allergens.length > 0 ? allergens : [...ALL_POLLEN_KEYS],
    sensitivity: raw.sensitivity === 'sensitive' ? 'sensitive' : 'normal'
  };
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const speciesOf = (key) => POLLEN_SPECIES.find((s) => s.key === key);

/** Belastungsklasse; wer „empfindlich“ gewählt hat, wird bei zwei Dritteln der Grenzen gewarnt. */
export function classifySpeciesLevel(speciesKey, value, sensitivity = 'normal') {
  const { limits } = speciesOf(speciesKey);
  const factor = sensitivity === 'sensitive' ? 2 / 3 : 1;
  const count = finite(value) ? Math.max(0, Math.round(value)) : 0;
  const level = count < 1 ? 0 : 1 + limits.slice(1).filter((limit) => count >= limit * factor).length;
  return LEVELS[level];
}

/** Stärkster Wert unter den gewählten Allergenen zu einer Stunde. */
function strongestAt(hourlyAq, index, profile) {
  let top = { ...LEVELS[0], value: 0, name: '' };
  for (const key of profile.allergens) {
    const spec = speciesOf(key);
    const value = hourlyAq[spec.apiField]?.[index];
    if (!finite(value)) continue;
    const cls = classifySpeciesLevel(key, value, profile.sensitivity);
    if (cls.level > top.level || (cls.level === top.level && value > top.value)) top = { ...cls, value: Math.round(value), name: spec.name };
  }
  return top;
}


/**
 * Pollenlage für jetzt und die nächsten Tage.
 * `hasData` ist false, wenn es für den Ort keine Pollenvorhersage gibt (außerhalb Europas).
 */
export function analyzePollenSeries(hourlyAq, { currentIdx = 0, profile = DEFAULT_POLLEN_PROFILE, weatherHourly = null } = {}) {
  const prof = normalizePollenProfile(profile);
  const empty = {
    enabled: prof.enabled, hasData: false, profile: prof, items: [], selectedItems: [],
    personalMaxLevel: 0, personalLabel: LEVELS[0].label, personalColor: LEVELS[0].color,
    peakWindow: null, cleanWindow: null, daily4: [], isRaining: false, thunderstormAsthma: false
  };
  if (!prof.enabled || !Array.isArray(hourlyAq?.time) || !hourlyAq.time.length) return empty;
  const idx = Math.max(0, Math.min(hourlyAq.time.length - 1, currentIdx));
  if (!POLLEN_SPECIES.some((s) => finite(hourlyAq[s.apiField]?.[idx]))) return empty;

  const items = POLLEN_SPECIES.map((spec) => {
    const value = hourlyAq[spec.apiField]?.[idx];
    const later = hourlyAq[spec.apiField]?.[idx + 3];
    const change = finite(value) && finite(later) ? later - value : 0;
    // Als Trend zählt eine Änderung um mindestens ein Viertel, nicht jedes Schwanken
    const isTrend = Math.abs(change) >= Math.max(5, value * 0.25);
    return {
      key: spec.key, name: spec.name, icon: spec.icon, value: finite(value) ? Math.round(value) : 0,
      trend: isTrend ? (change > 0 ? 'up' : 'down') : 'flat',
      isSelected: prof.allergens.includes(spec.key),
      ...classifySpeciesLevel(spec.key, value, prof.sensitivity)
    };
  }).filter((p) => p.level >= 1).sort((a, b) => b.level - a.level || b.value - a.value);
  const selectedItems = items.filter((p) => p.isSelected);
  const top = selectedItems[0] || LEVELS[0];

  // Höchste Belastung der nächsten 24 Stunden und die erste ruhigere Stunde am Tag
  const hourOf = (i) => Number(String(hourlyAq.time[i]).slice(11, 13));
  const next24 = [];
  for (let i = idx; i < Math.min(hourlyAq.time.length, idx + 24); i++) next24.push({ hour: hourOf(i), ...strongestAt(hourlyAq, i, prof) });
  const peak = next24.reduce((best, h) => (h.value > best.value && h.level >= 1 ? h : best), { value: 0, level: 0, hour: 0 });
  const calm = next24.slice(1).find((h) => h.level <= 1 && h.hour >= 6 && h.hour <= 22);

  const days = new Map();
  for (let i = idx; i < hourlyAq.time.length; i++) {
    if (!POLLEN_SPECIES.some((s) => finite(hourlyAq[s.apiField]?.[i]))) continue;
    const dateKey = String(hourlyAq.time[i]).slice(0, 10);
    const strongest = strongestAt(hourlyAq, i, prof);
    const known = days.get(dateKey);
    if (!known || strongest.level > known.level || (strongest.level === known.level && strongest.value > known.value)) days.set(dateKey, strongest);
  }
  const daily4 = [...days].slice(0, 4).map(([dateKey, d], i) => ({
    dateKey, maxLevel: d.level, maxVal: d.value, topName: d.name, color: d.color, label: d.label,
    dayShort: i === 0 ? 'Heute' : (i === 1 ? 'Morgen' : shortWeekday(dateKey))
  }));

  // Wetter über die Uhrzeit zuordnen, nicht über den Index: Beide Reihen können verschieden beginnen
  const w = (weatherHourly?.time || []).indexOf(hourlyAq.time[idx]);
  const isStormy = w >= 0 && (weatherHourly.weather_code || []).slice(w, w + 4).some((c) => c >= 95);
  return {
    enabled: true,
    hasData: true,
    profile: prof,
    items,
    selectedItems,
    personalMaxLevel: top.level,
    personalLabel: top.label,
    personalColor: top.color,
    peakWindow: peak.level >= 2 ? `${peak.hour} bis ${(peak.hour + 3) % 24} Uhr` : null,
    cleanWindow: calm && top.level >= 2 ? `ab ${calm.hour} Uhr` : null,
    daily4,
    // Regen der letzten oder der laufenden Stunde wäscht Pollen aus der Luft
    isRaining: w >= 0 && [w, w + 1].some((i) => weatherHourly.precipitation?.[i] >= 0.5),
    thunderstormAsthma: isStormy && top.level >= 2
  };
}

const LEVEL_ADJECTIVES = ['keine', 'geringe', 'mäßige', 'hohe', 'sehr hohe'];
const LEVEL_WORDS = ['keine', 'gering', 'mäßig', 'hoch', 'sehr hoch'];

/**
 * Tagesausblick für den Pollen-Alarm: höchste Belastung durch die gewählten Allergene von jetzt bis
 * zum Abend. Gleiche Klassen wie in der Anzeige.
 * @param {any} hourlyAq Stundenwerte der Luftqualitäts-API in Ortszeit
 * @param {{ dateKey: string, fromHour?: number, untilHour?: number, profile?: any }} options
 * @returns {null | { level: number, top: any, others: any[], peakStart: number, peakEnd: number, calmFrom: number | null }}
 *   null, wenn es für Ort oder Tag keine Pollendaten gibt (z. B. außerhalb Europas)
 */
export function buildPollenOutlook(hourlyAq, { dateKey, fromHour = 0, untilHour = 22, profile }) {
  const prof = normalizePollenProfile(profile);
  if (!prof.enabled || !Array.isArray(hourlyAq?.time)) return null;

  const species = POLLEN_SPECIES.filter((s) => prof.allergens.includes(s.key))
    .map((s) => ({ key: s.key, name: s.name, icon: s.icon, value: 0, level: 0, hour: fromHour, levels: new Map() }));
  let hasData = false;

  hourlyAq.time.forEach((rawTime, i) => {
    const time = String(rawTime);
    const hour = parseInt(time.slice(11, 13), 10);
    if (time.slice(0, 10) !== dateKey || !(hour >= fromHour && hour < untilHour)) return;
    for (const sp of species) {
      const raw = hourlyAq[`${sp.key}_pollen`]?.[i];
      if (!finite(raw)) continue;
      hasData = true;
      const value = Math.round(raw);
      const { level } = classifySpeciesLevel(sp.key, value, prof.sensitivity);
      sp.levels.set(hour, level);
      if (level > sp.level || (level === sp.level && value > sp.value)) Object.assign(sp, { level, value, hour });
    }
  });
  if (!hasData) return null;

  species.sort((a, b) => b.level - a.level || b.value - a.value);
  const top = species[0];
  let peakStart = top.hour;
  let peakEnd = top.hour + 1;
  while (top.levels.get(peakStart - 1) === top.level) peakStart--;
  while (top.levels.get(peakEnd) === top.level) peakEnd++;

  // Ruhiger wird es erst, wenn danach bis zum Abend keines der Allergene mehr über „Gering“ steigt
  let calmFrom = null;
  for (let h = untilHour - 1; h >= peakEnd && species.every((sp) => (sp.levels.get(h) ?? 0) <= 1); h--) calmFrom = h;

  const slim = ({ levels: _levels, hour: _hour, ...rest }) => rest;
  return { level: top.level, top: slim(top), others: species.slice(1).filter((s) => s.level >= 2).map(slim), peakStart, peakEnd, calmFrom };
}

/** Titel und Text der Pollen-Mitteilung. */
export function describePollenOutlook(outlook, locName) {
  if (!outlook) return { title: '🌿 Pollen-Alarm', body: `${locName}: Für diesen Ort gibt es derzeit keine Pollendaten.` };
  const { top, level, others, peakStart, peakEnd, calmFrom } = outlook;
  if (level < 1) return { title: '🌿 Kein Pollenflug', body: `${locName}: Heute keine Belastung durch deine Allergene.` };
  const when = peakEnd - peakStart >= 10 ? 'fast den ganzen Tag' : `am stärksten von ${peakStart} bis ${peakEnd} Uhr`;
  const parts = [`${locName}: ${when}, höchstens ${top.value} Pollen/m³.`];
  if (others.length) parts.push(`Dazu ${others.map((o) => `${o.name} (${LEVEL_WORDS[o.level]})`).join(', ')}.`);
  if (level >= 2 && calmFrom !== null) parts.push(`Ab ${calmFrom} Uhr ruhiger.`);
  return { title: `${top.icon} ${top.name}: ${LEVEL_ADJECTIVES[level]} Pollenbelastung`, body: parts.join(' ') };
}

/** Wert für die Einfärbung der Karte: 0 bis 1, volle Farbe ab der Klasse „Sehr hoch“. */
export function pollenRatioForSpecies(speciesKey, value, sensitivity = 'normal') {
  const count = finite(value) ? Math.max(0, value) : 0;
  if (count < 1) return 0;
  const { limits } = speciesOf(speciesKey) || POLLEN_SPECIES[1];
  const top = limits[3] * (sensitivity === 'sensitive' ? 2 / 3 : 1);
  // Wurzel, damit auch geringe und mäßige Belastung unterscheidbar bleibt
  return Math.min(1, Math.sqrt(count / top));
}
