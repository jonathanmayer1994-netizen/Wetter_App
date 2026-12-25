/**
 * BEST WEATHER — Isomorphic Pollen & Allergy Intelligence Engine
 * Shared by Browser UI (Overview, Map, Mountain, Sports, Settings) & GitLab CI Push Dispatcher.
 * No DOM dependencies.
 */

export const POLLEN_SPECIES = [
  { key: 'alder', apiField: 'alder_pollen', name: 'Erle', icon: '🌳', low: 10, mod: 40, high: 90, veryHigh: 180 },
  { key: 'birch', apiField: 'birch_pollen', name: 'Birke', icon: '🌿', low: 15, mod: 50, high: 120, veryHigh: 250 },
  { key: 'grass', apiField: 'grass_pollen', name: 'Gräser', icon: '🌾', low: 5, mod: 25, high: 60, veryHigh: 130 },
  { key: 'mugwort', apiField: 'mugwort_pollen', name: 'Beifuß', icon: '🪴', low: 5, mod: 20, high: 45, veryHigh: 90 },
  { key: 'ragweed', apiField: 'ragweed_pollen', name: 'Ambrosia', icon: '🌼', low: 5, mod: 15, high: 35, veryHigh: 80 }
];

export const ALL_POLLEN_KEYS = POLLEN_SPECIES.map(s => s.key);

export const DEFAULT_POLLEN_PROFILE = {
  enabled: true,
  allergens: [...ALL_POLLEN_KEYS],
  sensitivity: 'normal', // 'normal' | 'sensitive'
  onlySelected: false
};

export function normalizePollenProfile(raw) {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_POLLEN_PROFILE, allergens: [...ALL_POLLEN_KEYS] };
  }
  const validKeys = new Set(ALL_POLLEN_KEYS);
  const allergens = Array.isArray(raw.allergens)
    ? raw.allergens.filter(k => validKeys.has(k))
    : [...ALL_POLLEN_KEYS];
  return {
    enabled: raw.enabled !== false,
    allergens: allergens.length > 0 ? allergens : [...ALL_POLLEN_KEYS],
    sensitivity: raw.sensitivity === 'sensitive' ? 'sensitive' : 'normal',
    onlySelected: Boolean(raw.onlySelected)
  };
}

export function classifySpeciesLevel(speciesKey, rawVal, sensitivity = 'normal') {
  const val = Math.max(0, Number(rawVal) || 0);
  const spec = POLLEN_SPECIES.find(s => s.key === speciesKey) || POLLEN_SPECIES[1];
  const factor = sensitivity === 'sensitive' ? 0.65 : 1.0;

  if (val >= spec.veryHigh * factor) return { level: 4, label: 'Sehr hoch', color: '#ff375f' };
  if (val >= spec.high * factor) return { level: 3, label: 'Hoch', color: '#ff453a' };
  if (val >= spec.mod * factor) return { level: 2, label: 'Mäßig', color: '#ff9f0a' };
  if (val >= Math.max(1, spec.low * factor * 0.4)) return { level: 1, label: 'Gering', color: '#ffd166' };
  return { level: 0, label: 'Keine', color: '#30d158' };
}

/**
 * Physikalische Höhen- & Auswasch-Korrektur (Regen wäscht Luft, Höhe > 1.000m dämpft Baumpollen/Gräser)
 */
export function applyAltitudeAndRainPhysics(rawVal, {
  elevation = 500,
  precipMm = 0,
  weatherCode = 0,
  cape = 0
} = {}) {
  const base = Math.max(0, Number(rawVal) || 0);
  if (base <= 0) {
    return { effective: 0, rainWashout: false, altitudeReliefPct: 0, thunderstormAsthma: false };
  }

  let mult = 1.0;
  let rainWashout = false;
  if (precipMm >= 2.0) {
    mult *= 0.35;
    rainWashout = true;
  } else if (precipMm >= 0.5) {
    mult *= 0.60;
    rainWashout = true;
  }

  let altitudeReliefPct = 0;
  if (elevation > 1000) {
    // 1000m -> 1.0, 1800m -> ~0.52, 2600m+ -> 0.25
    const altFactor = Math.max(0.25, Math.min(1.0, 1.0 - ((elevation - 1000) / 1600) * 0.72));
    altitudeReliefPct = Math.round((1 - altFactor) * 100);
    mult *= altFactor;
  }

  const thunderstormAsthma = Boolean((weatherCode >= 95 || cape >= 800) && base >= 15);
  return {
    effective: Math.round(base * mult),
    rainWashout,
    altitudeReliefPct,
    thunderstormAsthma
  };
}

/**
 * Vollständige Analyse der 96h Open-Meteo Pollen-Daten inkl. Profil-Steuerung
 */
export function analyzePollenSeries(hourlyAq, {
  nowMs = Date.now(),
  currentIdx = 0,
  profile = DEFAULT_POLLEN_PROFILE,
  elevation = 500,
  weatherHourly = null
} = {}) {
  const normProf = normalizePollenProfile(profile);
  if (!normProf.enabled || !hourlyAq || !Array.isArray(hourlyAq.time)) {
    return {
      enabled: normProf.enabled,
      profile: normProf,
      items: [],
      selectedItems: [],
      maxVal: 0,
      maxLevel: 0,
      maxLabel: 'Keine',
      maxColor: '#30d158',
      personalMaxLevel: 0,
      personalMaxVal: 0,
      personalLabel: 'Keine',
      personalColor: '#30d158',
      peakWindow: null,
      cleanWindow: null,
      daily4: [],
      hourly24: [],
      altitudeReliefPct: 0,
      rainWashout: false,
      thunderstormAsthma: false,
      summary: ''
    };
  }

  const idx = Math.max(0, Math.min(hourlyAq.time.length - 1, currentIdx));
  const selectedSet = new Set(normProf.allergens);
  const wPrecipNow = Number(weatherHourly?.precipitation?.[idx]) || 0;
  const wCodeNow = Number(weatherHourly?.weather_code?.[idx]) || 0;
  const wCapeNow = Number(weatherHourly?.cape?.[idx]) || 0;

  let maxReliefPct = 0;
  let anyRainWashout = false;
  let anyThunderAsthma = false;

  const items = POLLEN_SPECIES.map(spec => {
    const rawCur = Math.max(0, Number(hourlyAq[spec.apiField]?.[idx]) || 0);
    const phys = applyAltitudeAndRainPhysics(rawCur, {
      elevation,
      precipMm: wPrecipNow,
      weatherCode: wCodeNow,
      cape: wCapeNow
    });
    if (phys.altitudeReliefPct > maxReliefPct) maxReliefPct = phys.altitudeReliefPct;
    if (phys.rainWashout) anyRainWashout = true;
    if (phys.thunderstormAsthma && selectedSet.has(spec.key)) anyThunderAsthma = true;

    const val = phys.effective;
    const rawNext3 = Math.max(0, Number(hourlyAq[spec.apiField]?.[Math.min(hourlyAq.time.length - 1, idx + 3)]) || 0);
    const delta3 = rawNext3 - rawCur;
    const trend = delta3 >= 8 ? 'up' : (delta3 <= -8 ? 'down' : 'flat');
    const cls = classifySpeciesLevel(spec.key, val, normProf.sensitivity);

    return {
      key: spec.key,
      name: spec.name,
      icon: spec.icon,
      value: val,
      rawValue: Math.round(rawCur),
      trend,
      isSelected: selectedSet.has(spec.key),
      ...cls
    };
  })
    .filter(p => p.value >= 1 || p.level >= 1)
    .sort((a, b) => (b.level - a.level) || (b.value - a.value));

  const selectedItems = items.filter(p => p.isSelected);
  const visibleItems = normProf.onlySelected ? selectedItems : items;

  const topAll = visibleItems[0] || { value: 0, level: 0, label: 'Keine', color: '#30d158' };
  const topPers = selectedItems[0] || { value: 0, level: 0, label: 'Keine', color: '#30d158' };

  // 24h stündliche Belastungskurve für das persönliche Profil
  const hourly24 = [];
  const endH = Math.min(hourlyAq.time.length, idx + 24);
  let peakStartH = null;
  let peakEndH = null;
  let bestLowStartH = null;
  let maxPers24 = -1;

  for (let h = idx; h < endH; h++) {
    const rawTime = String(hourlyAq.time[h] || '');
    const parsedHr = parseInt(rawTime.slice(11, 13), 10);
    const dt = new Date(rawTime);
    const hr = Number.isFinite(parsedHr) ? parsedHr : (isNaN(dt.getTime()) ? (h % 24) : dt.getHours());
    const hPrecip = Number(weatherHourly?.precipitation?.[h]) || 0;
    const hCode = Number(weatherHourly?.weather_code?.[h]) || 0;
    const hCape = Number(weatherHourly?.cape?.[h]) || 0;
    let hMaxLevel = 0;
    let hMaxVal = 0;
    let hTopName = '';

    for (const spec of POLLEN_SPECIES) {
      if (!selectedSet.has(spec.key)) continue;
      const rawV = Math.max(0, Number(hourlyAq[spec.apiField]?.[h]) || 0);
      const effV = applyAltitudeAndRainPhysics(rawV, {
        elevation,
        precipMm: hPrecip,
        weatherCode: hCode,
        cape: hCape
      }).effective;
      const cls = classifySpeciesLevel(spec.key, effV, normProf.sensitivity);
      if (cls.level > hMaxLevel || (cls.level === hMaxLevel && effV > hMaxVal)) {
        hMaxLevel = cls.level;
        hMaxVal = Math.round(effV);
        hTopName = spec.name;
      }
    }

    if (hMaxVal > maxPers24 && hMaxLevel >= 1) {
      maxPers24 = hMaxVal;
      peakStartH = hr;
      peakEndH = (hr + 3) % 24;
    }
    if (bestLowStartH === null && h > idx && hMaxLevel <= 1 && hr >= 6 && hr <= 22) {
      bestLowStartH = hr;
    }

    hourly24.push({
      time: hourlyAq.time[h],
      hour: hr,
      level: hMaxLevel,
      value: hMaxVal,
      topName: hTopName
    });
  }

  // 4-Tage-Prognose (gruppiert nach YYYY-MM-DD, inkl. Höhen- und Regendämpfung)
  const dayBuckets = new Map();
  for (let i = idx; i < hourlyAq.time.length; i++) {
    const dKey = String(hourlyAq.time[i] || '').slice(0, 10);
    if (!dKey) continue;
    if (!dayBuckets.has(dKey)) {
      dayBuckets.set(dKey, { dateKey: dKey, maxLevel: 0, maxVal: 0, topName: '' });
    }
    const b = dayBuckets.get(dKey);
    const dPrecip = Number(weatherHourly?.precipitation?.[i]) || 0;
    const dCode = Number(weatherHourly?.weather_code?.[i]) || 0;
    const dCape = Number(weatherHourly?.cape?.[i]) || 0;
    for (const spec of POLLEN_SPECIES) {
      if (!selectedSet.has(spec.key)) continue;
      const rawV = Math.max(0, Number(hourlyAq[spec.apiField]?.[i]) || 0);
      const v = Math.round(applyAltitudeAndRainPhysics(rawV, {
        elevation,
        precipMm: dPrecip,
        weatherCode: dCode,
        cape: dCape
      }).effective);
      const cls = classifySpeciesLevel(spec.key, v, normProf.sensitivity);
      if (cls.level > b.maxLevel || (cls.level === b.maxLevel && v > b.maxVal)) {
        b.maxLevel = cls.level;
        b.maxVal = v;
        b.topName = spec.name;
      }
    }
  }
  const dayColors = ['#30d158', '#ffd166', '#ff9f0a', '#ff453a', '#ff375f'];
  const dayLabels = ['Keine', 'Gering', 'Mäßig', 'Hoch', 'Sehr hoch'];
  const daily4 = Array.from(dayBuckets.values()).slice(0, 4).map((b, i) => ({
    ...b,
    dayShort: i === 0 ? 'Heute' : (i === 1 ? 'Morgen' : new Date(`${b.dateKey}T12:00:00`).toLocaleDateString('de-DE', { weekday: 'short' })),
    color: dayColors[b.maxLevel] || '#30d158',
    label: dayLabels[b.maxLevel] || 'Keine'
  }));

  const pad = n => String(n).padStart(2, '0');
  const peakWindow = (peakStartH !== null && topPers.level >= 2)
    ? `${pad(peakStartH)}:00–${pad(peakEndH)}:00 Uhr`
    : null;
  const cleanWindow = (bestLowStartH !== null && topPers.level >= 2)
    ? `ab ${pad(bestLowStartH)}:00 Uhr`
    : null;

  return {
    enabled: true,
    profile: normProf,
    items: visibleItems,
    allItems: items,
    selectedItems,
    maxVal: topAll.value,
    maxLevel: topAll.level,
    maxLabel: topAll.label,
    maxColor: topAll.color,
    personalMaxVal: topPers.value,
    personalMaxLevel: topPers.level,
    personalLabel: topPers.label,
    personalColor: topPers.color,
    peakWindow,
    cleanWindow,
    daily4,
    hourly24,
    altitudeReliefPct: elevation > 1000 ? maxReliefPct : 0,
    rainWashout: anyRainWashout,
    thunderstormAsthma: anyThunderAsthma,
    summary: visibleItems.length
      ? visibleItems.slice(0, 3).map(p => `${p.name}: ${p.label} (${p.value})`).join(' • ')
      : 'Aktuell kein relevanter Pollenflug'
  };
}

const LEVEL_ADJECTIVES = ['keine', 'geringe', 'mäßige', 'hohe', 'sehr hohe'];
const LEVEL_WORDS = ['keine', 'gering', 'mäßig', 'hoch', 'sehr hoch'];

/**
 * Tagesausblick für den Pollen-Alarm: höchste Belastung durch die gewählten Allergene von jetzt bis
 * zum Abend. Gleiche Schwellen, Höhen- und Regenkorrektur wie in der Anzeige.
 * @param {any} hourlyAq Stundenwerte der Luftqualitäts-API in Ortszeit
 * @param {{ dateKey: string, fromHour?: number, untilHour?: number, profile?: any, elevation?: number, weatherHourly?: any }} options
 * @returns {null | { level: number, top: any, others: any[], peakStart: number, peakEnd: number, calmFrom: number | null }}
 *   null, wenn es für Ort oder Tag keine Pollendaten gibt (z. B. außerhalb Europas)
 */
export function buildPollenOutlook(hourlyAq, { dateKey, fromHour = 0, untilHour = 22, profile, elevation = 500, weatherHourly = null }) {
  const prof = normalizePollenProfile(profile);
  if (!prof.enabled || !Array.isArray(hourlyAq?.time)) return null;

  // Wetter über die Uhrzeit zuordnen, nicht über den Index: Beide Reihen können verschieden beginnen
  const weatherIdx = new Map((weatherHourly?.time || []).map((t, i) => [String(t).slice(0, 13), i]));
  const species = POLLEN_SPECIES.filter((s) => prof.allergens.includes(s.key))
    .map((s) => ({ key: s.key, name: s.name, icon: s.icon, value: 0, level: 0, hour: fromHour, levels: new Map() }));
  let hasData = false;

  hourlyAq.time.forEach((rawTime, i) => {
    const time = String(rawTime);
    const hour = parseInt(time.slice(11, 13), 10);
    if (time.slice(0, 10) !== dateKey || !(hour >= fromHour && hour < untilHour)) return;
    const w = weatherIdx.get(time.slice(0, 13));
    for (const sp of species) {
      const raw = hourlyAq[`${sp.key}_pollen`]?.[i];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;
      hasData = true;
      const { effective } = applyAltitudeAndRainPhysics(raw, {
        elevation,
        precipMm: Number(weatherHourly?.precipitation?.[w]) || 0,
        weatherCode: Number(weatherHourly?.weather_code?.[w]) || 0
      });
      const { level } = classifySpeciesLevel(sp.key, effective, prof.sensitivity);
      sp.levels.set(hour, level);
      if (level > sp.level || (level === sp.level && effective > sp.value)) Object.assign(sp, { level, value: effective, hour });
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
  const when = peakEnd - peakStart >= 10 ? 'fast den ganzen Tag' : `am stärksten ${peakStart}–${peakEnd} Uhr`;
  const parts = [`${locName}: ${when}, bis ${top.value} Pollen/m³.`];
  if (others.length) parts.push(`Dazu ${others.map((o) => `${o.name} (${LEVEL_WORDS[o.level]})`).join(', ')}.`);
  if (level >= 2 && calmFrom !== null) parts.push(`Ab ${calmFrom} Uhr ruhiger.`);
  return { title: `${top.icon} ${top.name}: ${LEVEL_ADJECTIVES[level]} Pollenbelastung`, body: parts.join(' ') };
}

/**
 * Normalisierter Heatmap-Wert [0..1] für Pollen-Karten-Overlay
 */
export function pollenRatioForSpecies(speciesOrMode, val, sensitivity = 'normal') {
  const v = Math.max(0, Number(val) || 0);
  if (v < 1) return 0;
  const spec = POLLEN_SPECIES.find(s => s.key === speciesOrMode) || POLLEN_SPECIES[1];
  const factor = sensitivity === 'sensitive' ? 0.65 : 1.0;
  return Math.max(0, Math.min(1, v / (spec.high * factor * 1.4)));
}
