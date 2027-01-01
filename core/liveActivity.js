/**
 * BEST WEATHER — Nutzdaten & Regeln für Live Activities und Dynamic Island (iOS)
 *
 * Läuft ohne DOM, ohne `state` und ohne Netzwerk — dadurch identisch in der iOS-App (via JavaScriptCore),
 * im Cloudflare-Push-Relay und in den Modul-Tests. Swift zeichnet nur und rechnet nichts nach.
 */

import { formatTemp } from './domUtils.js';
import { describeRainCourse, rainStepsFromModel, roundTo5 } from './nowcastEngine.js';
import { WARNING_LEVELS, warningsForSpan } from './officialWarnings.js';
import { describePhase } from './physics/precipAndComfort.js';
import { parsePointRadar } from './rainRadar.js';
import { toLocationClockHM } from './timeUtils.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
/** Apple erlaubt höchstens 4.096 Bytes je Start- oder Update-Nachricht (inkl. `aps`). */
export const MAX_LIVE_ACTIVITY_BYTES = 4096;
/** Regen-Hysterese gegen Flackern zwischen trocken und 0,1 mm/h */
const RAIN_START_RATE = 0.2;
const RAIN_START_STEPS = 2;
const RAIN_CLEAR_MS = 15 * MINUTE;
const RAIN_LOOKAHEAD_MS = 45 * MINUTE;
/** Mindestverschiebung, bevor ein neues Remote-Update das APNs-Budget verbraucht */
const UPDATE_SHIFT_MS = 10 * MINUTE;
const MAX_RAIN_BARS = 12;
const MAX_PROFILE_BARS = 16;

export const LIVE_ACTIVITY_MODES = Object.freeze({
  rain: 'rain',
  warning: 'warning',
  tour: 'tour',
  window: 'window'
});

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clip = (text, max) => {
  const s = String(text ?? '').trim();
  return s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
};
const placeKey = (place) => `${Number(place?.lat ?? 0).toFixed(2)}_${Number(place?.lon ?? 0).toFixed(2)}`;
const fmtRate = (v) => `${(Math.round(v * 10) / 10).toFixed(1).replace('.', ',')}`;

function utf8ByteLength(text) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text).length;
  // Ersatz für ältere Umgebungen ohne TextEncoder
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) { bytes += 4; i += 1; }
    else bytes += 3;
  }
  return bytes;
}

/**
 * Nachtruhe (Standard 22:00 bis 06:00 Uhr Ortszeit):
 * Nur Rot/Violett (Stufe ≥ 3), schwere Gewitter/Hagel und Glatteis (Stufe 2) dürfen nachts starten.
 */
export function shouldSuppressAtNight({ mode, level = 0, isSevere = false, isGlaze = false, localHour, quietStart = 22, quietEnd = 6 }) {
  if (!finite(localHour)) return false;
  const isQuiet = quietStart > quietEnd
    ? (localHour >= quietStart || localHour < quietEnd)
    : (localHour >= quietStart && localHour < quietEnd);
  if (!isQuiet) return false;
  if (level >= 3 || isSevere || isGlaze) return false;
  return mode === LIVE_ACTIVITY_MODES.rain || mode === LIVE_ACTIVITY_MODES.warning || mode === LIVE_ACTIVITY_MODES.window;
}

function localHourOf(ms, offsetSec = 0) {
  const d = new Date(ms + offsetSec * 1000);
  return d.getUTCHours();
}

function checkHysteresisStart(steps, nowMs) {
  const upcoming = steps.filter((s) => s.ms >= nowMs - 5 * MINUTE && s.ms <= nowMs + RAIN_LOOKAHEAD_MS);
  let wetStreak = 0;
  for (const step of upcoming) {
    if (finite(step.rate) && step.rate >= RAIN_START_RATE) {
      wetStreak += 1;
      if (wetStreak >= RAIN_START_STEPS) return true;
    } else {
      wetStreak = 0;
    }
  }
  return false;
}

/** 12 normierte Balken (0..100) für die nächsten 60 Minuten im 5-Minuten-Takt. */
export function rainBarsFromSteps(steps, nowMs, peakHint = 2.5) {
  const top = Math.max(2.5, Number.isFinite(peakHint) ? peakHint : 2.5);
  const bars = [];
  for (let i = 0; i < MAX_RAIN_BARS; i++) {
    const t = nowMs + i * 5 * MINUTE;
    let chosen = null;
    let bestDiff = 8 * MINUTE;
    for (const s of steps) {
      const diff = Math.abs(s.ms - t);
      if (diff <= bestDiff) { bestDiff = diff; chosen = s; }
    }
    const rate = chosen && finite(chosen.rate) ? chosen.rate : 0;
    bars.push(rate >= 0.1 ? clamp(Math.round((rate / top) * 100), 10, 100) : 0);
  }
  return bars;
}

/**
 * Modus 1: Regen-Countdown (DWD-Radar bevorzugt, sonst 15-Min.-Modell).
 * Gibt `null` zurück, wenn kein Regenereignis ansteht oder bereits vorbei ist.
 */
export function buildRainActivity({ place, weather, radar = null, nowMs, loadedMs = nowMs, allowEnded = false, quietStart = 22, quietEnd = 6 }) {
  if (!place || !weather?.hourly?.time?.length) return null;
  const offset = weather.utc_offset_seconds || 0;
  const clock = (t) => toLocationClockHM(t, offset);
  const parsedRadar = radar?.steps ? radar : (radar ? parsePointRadar(radar, nowMs) : null);
  const radarSteps = (parsedRadar?.steps || []).filter((s) => s.ms > nowMs - 10 * MINUTE);

  let source = 'radar';
  let steps = radarSteps;
  let course = describeRainCourse(steps, nowMs, { weather, clock, withMinutes: false });
  if (!course || !steps.length || steps[steps.length - 1].ms < nowMs + 30 * MINUTE) {
    source = 'model';
    steps = rainStepsFromModel(weather, nowMs);
    course = describeRainCourse(steps, nowMs, { weather, clock, withMinutes: false });
  }
  if (!course || !steps.length) return null;

  const isFreezing = course.phase === 'freezing_rain';
  const noun = describePhase(course.phase).label;
  const sourceLabel = source === 'radar' ? 'DWD-Radar' : 'Modell (15 Min.)';
  const isStaleData = nowMs - loadedMs > (source === 'radar' ? 20 * MINUTE : 60 * MINUTE);
  const hasStart = checkHysteresisStart(steps, nowMs);
  const localHour = localHourOf(nowMs, offset);
  const endMs = finite(course.endMs) ? course.endMs : null;
  const startMs = finite(course.startMs) ? course.startMs : null;

  if (course.status === 'dry') {
    if (!allowEnded) return null;
    return {
      attributes: {
        mode: LIVE_ACTIVITY_MODES.rain,
        placeName: clip(place.name || 'Standort', 32),
        placeId: placeKey(place),
        sourceLabel,
        sportType: null
      },
      contentState: {
        phase: 'ended',
        title: `Trocken · ${clock(nowMs)} Uhr`,
        subtitle: `${sourceLabel} · vorerst kein Regen mehr`,
        compactLeft: '0,0',
        compactRight: 'OK',
        level: 0,
        targetDateMs: null,
        startDateMs: null,
        bars: new Array(MAX_RAIN_BARS).fill(0),
        progressPct: 100,
        chips: null,
        updatedAtMs: loadedMs,
        deepLink: 'bestweather://karte/precip',
        isStaleData
      },
      relevanceScore: 20,
      staleDateMs: nowMs + 15 * MINUTE,
      dismissAfterMs: 15 * MINUTE,
      suppressAtNight: true
    };
  }

  // Bei beginnendem Regen erst ab Hysterese-Schwelle starten (außer bei gefrierendem Regen!)
  if (course.status === 'starts' && !isFreezing && !hasStart) return null;
  if (course.status === 'starts' && startMs && startMs - nowMs > RAIN_LOOKAHEAD_MS && !isFreezing) return null;

  const isClearing = course.status === 'stops' && endMs !== null && endMs - nowMs <= RAIN_CLEAR_MS;
  const phase = course.status === 'starts' ? 'approaching' : (isClearing ? 'clearing' : 'active');
  const peak = finite(course.peak) ? course.peak : 0;
  const currentRate = (() => {
    const near = steps.reduce((best, s) => (!best || Math.abs(s.ms - nowMs) < Math.abs(best.ms - nowMs) ? s : best), null);
    return near && finite(near.rate) ? near.rate : peak;
  })();

  let title;
  let subtitle;
  let compactRight = 'aktiv';
  let targetDateMs = endMs;
  let startDateMs = nowMs;
  let progressPct = null;

  if (phase === 'approaching' && startMs) {
    const minToStart = Math.max(1, Math.round((startMs - nowMs) / MINUTE));
    title = isFreezing ? `Gefr. Regen ab ${clock(roundTo5(startMs))} Uhr` : `${noun} ab ca. ${clock(roundTo5(startMs))} Uhr`;
    subtitle = isFreezing
      ? `${sourceLabel} · Glätte möglich · bis ${fmtRate(peak)} mm/h`
      : `${sourceLabel}${endMs ? ` · endet ca. ${clock(roundTo5(endMs))}` : ''} · bis ${fmtRate(peak)} mm/h`;
    compactRight = `${minToStart}m`;
    targetDateMs = startMs;
    startDateMs = nowMs;
  } else if (phase === 'clearing' && endMs) {
    const minLeft = Math.max(1, Math.round((endMs - nowMs) / MINUTE));
    title = `Klingt ab · ca. ${clock(roundTo5(endMs))} Uhr trocken`;
    subtitle = `${sourceLabel} · letzte Tropfen (${fmtRate(currentRate)} mm/h)`;
    compactRight = `${minLeft}m`;
    targetDateMs = endMs;
    progressPct = 85;
  } else {
    title = isFreezing ? `Gefr. Regen · ${fmtRate(currentRate)} mm/h` : `${noun} · ${fmtRate(currentRate)} mm/h`;
    subtitle = endMs
      ? `${sourceLabel} · klingt gegen ${clock(roundTo5(endMs))} Uhr ab`
      : `${sourceLabel} · hält über ${clock(roundTo5(steps[steps.length - 1].ms))} Uhr an`;
    if (endMs) {
      const minLeft = Math.max(1, Math.round((endMs - nowMs) / MINUTE));
      compactRight = minLeft >= 60 ? `${Math.round(minLeft / 60)}h` : `${minLeft}m`;
      progressPct = clamp(Math.round(((nowMs - (steps[0]?.ms ?? nowMs)) / Math.max(MINUTE, endMs - (steps[0]?.ms ?? nowMs))) * 100), 10, 95);
    }
  }

  return {
    attributes: {
      mode: LIVE_ACTIVITY_MODES.rain,
      placeName: clip(place.name || 'Standort', 32),
      placeId: placeKey(place),
      sourceLabel,
      sportType: null
    },
    contentState: {
      phase,
      title: clip(title, 38),
      subtitle: clip(subtitle, 64),
      compactLeft: clip(fmtRate(phase === 'approaching' ? peak : currentRate), 6),
      compactRight: clip(compactRight, 6),
      level: isFreezing ? 2 : 0,
      targetDateMs,
      startDateMs,
      bars: rainBarsFromSteps(steps, nowMs, peak),
      progressPct,
      chips: isFreezing ? ['Glätte möglich'] : null,
      updatedAtMs: loadedMs,
      deepLink: 'bestweather://karte/precip',
      isStaleData
    },
    relevanceScore: isFreezing ? 85 : 70,
    staleDateMs: nowMs + (source === 'radar' ? 20 * MINUTE : 60 * MINUTE),
    dismissAfterMs: null,
    suppressAtNight: shouldSuppressAtNight({ mode: LIVE_ACTIVITY_MODES.rain, level: isFreezing ? 2 : 0, isGlaze: isFreezing, localHour, quietStart, quietEnd })
  };
}

/**
 * Modus 2: Unwetter- & Warn-Wächter (nur ab amtlicher Warnung Stufe Orange / Level 2).
 */
export function buildWarningActivity({ place, result, nowMs, offsetSec = 0, quietStart = 22, quietEnd = 6 }) {
  if (!place || !result?.warnings?.length) return null;
  const relevant = warningsForSpan(result.warnings, nowMs, nowMs + 2 * HOUR);
  const top = relevant[0];
  if (!top || !finite(top.level) || top.level < 2) return null;
  const levelInfo = WARNING_LEVELS[top.level] || WARNING_LEVELS[2];
  const others = relevant.length - 1;
  const clock = (t) => toLocationClockHM(t, offsetSec);
  const endMs = finite(top.expiresMs) ? top.expiresMs : null;
  const startMs = finite(top.onsetMs) ? top.onsetMs : nowMs;
  const isActive = startMs <= nowMs;
  const progressPct = endMs && endMs > startMs
    ? clamp(Math.round(((nowMs - startMs) / (endMs - startMs)) * 100), 5, 98)
    : null;
  const isGlaze = /glatteis|eisregen|gefrierend/i.test(String(top.event || ''));
  const isSevere = top.level >= 3 || /hagel|orkan|schweres gewitter/i.test(String(top.event || ''));
  const shortEvent = String(top.event || 'Warnung').replace(/^schwere\s+/i, '');
  const remainingMin = endMs ? Math.max(1, Math.round((endMs - nowMs) / MINUTE)) : null;

  return {
    attributes: {
      mode: LIVE_ACTIVITY_MODES.warning,
      placeName: clip(place.name || 'Standort', 32),
      placeId: placeKey(place),
      sourceLabel: clip(result.source || 'Warndienst', 28),
      sportType: null
    },
    contentState: {
      phase: 'alert',
      title: clip(`${top.event} · Stufe ${levelInfo.name}`, 38),
      subtitle: clip([
        isActive ? (endMs ? `bis ${clock(endMs)} Uhr` : 'derzeit aktiv') : `ab ${clock(startMs)} Uhr`,
        others ? `+${others} weitere` : (top.headline || result.source || '')
      ].filter(Boolean).join(' · '), 64),
      compactLeft: clip(shortEvent.split(/\s+/)[0], 6),
      compactRight: remainingMin === null ? levelInfo.name.slice(0, 5) : (remainingMin >= 90 ? `${Math.round(remainingMin / 60)}h` : `${remainingMin}m`),
      level: top.level,
      targetDateMs: isActive ? endMs : startMs,
      startDateMs: startMs,
      bars: null,
      progressPct,
      chips: [
        `Stufe ${levelInfo.name}`,
        ...(others ? [`+${others} weitere`] : [])
      ].slice(0, 3),
      updatedAtMs: finite(result.checkedMs) ? result.checkedMs : nowMs,
      deepLink: 'bestweather://warnungen',
      isStaleData: result.status === 'unavailable'
    },
    relevanceScore: top.level >= 3 ? 100 : 90,
    staleDateMs: nowMs + 45 * MINUTE,
    dismissAfterMs: null,
    suppressAtNight: shouldSuppressAtNight({ mode: LIVE_ACTIVITY_MODES.warning, level: top.level, isSevere, isGlaze, localHour: localHourOf(nowMs, offsetSec), quietStart, quietEnd })
  };
}

/** Höhenprofil auf 16 Punkte (0..100) verdichten. */
function compactProfileBars(points) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const elevs = points.map((p) => (finite(p.ele) ? p.ele : (finite(p.elevationM) ? p.elevationM : null))).filter(finite);
  if (elevs.length < 2) return null;
  const minE = Math.min(...elevs);
  const span = Math.max(50, Math.max(...elevs) - minE);
  const bars = [];
  for (let i = 0; i < MAX_PROFILE_BARS; i++) {
    const idx = Math.round((i / (MAX_PROFILE_BARS - 1)) * (elevs.length - 1));
    bars.push(clamp(Math.round(((elevs[idx] - minE) / span) * 100), 6, 100));
  }
  return bars;
}

/**
 * Modus 3: Aktive Tour-Begleitung im akkuschonenden Zeitplan-Modus (0 % Dauer-GPS).
 */
export function buildTourActivity({ track, tour, avalanche = null, nowMs, offsetSec = 0, unit = 'celsius', trafficColor = 'green' }) {
  if (!track || !tour || !finite(tour.startMs) || !finite(tour.endMs) || tour.endMs <= tour.startMs) return null;
  if (nowMs > tour.endMs + 30 * MINUTE) return null;
  const clock = (t) => toLocationClockHM(t, offsetSec);
  const totalMs = tour.endMs - tour.startMs;
  const progressPct = clamp(Math.round(((nowMs - tour.startMs) / totalMs) * 100), 0, 100);
  const phase = nowMs < tour.startMs ? 'approaching' : (nowMs >= tour.endMs ? 'ended' : 'active');
  const currentStop = (() => {
    const stops = tour.stops || [];
    if (!stops.length) return null;
    return stops.reduce((best, s) => (!best || Math.abs((s.ms ?? tour.startMs) - nowMs) < Math.abs((best.ms ?? tour.startMs) - nowMs) ? s : best), null);
  })();
  const sunsetMs = finite(tour.daylight?.sunsetMs) ? tour.daylight.sunsetMs : null;
  const stormHazard = (tour.hazards || []).find((h) => /gewitter|hagel/i.test(String(h.title || '')));
  const isLate = sunsetMs !== null && tour.endMs > sunsetMs;
  const level = trafficColor === 'red' ? 3 : (trafficColor === 'yellow' || isLate ? 1 : 0);

  const curEle = finite(currentStop?.point?.ele) ? currentStop.point.ele : (finite(track.maxElevationM) ? track.maxElevationM : null);
  const eleText = curEle !== null ? `${Math.round(curEle)}m` : `${progressPct}%`;
  const isBike = tour.sport?.category === 'bike';
  const relWind = currentStop?.wind;
  const relSpeed = finite(relWind?.headwindKmh) ? Math.abs(relWind.headwindKmh) : null;
  const compactLeft = isBike && relSpeed !== null
    ? `${relWind.label === 'Gegenwind' ? '↓' : (relWind.label === 'Rückenwind' ? '↑' : '→')}${relSpeed}`
    : eleText;
  const minLeft = Math.max(1, Math.round((Math.max(tour.endMs, nowMs) - nowMs) / MINUTE));
  const compactRight = stormHazard && finite(stormHazard.ms) && stormHazard.ms >= nowMs && stormHazard.ms - nowMs <= 90 * MINUTE
    ? `⚡${clock(stormHazard.ms)}`
    : (phase === 'approaching' ? clock(tour.startMs) : (minLeft >= 60 ? `${Math.floor(minLeft / 60)}h${minLeft % 60 ? String(minLeft % 60).padStart(2, '0') : ''}` : `${minLeft}m`));

  const chips = [];
  if (avalanche?.isOfficialBulletin && finite(avalanche.dangerLevel)) chips.push(`Lawine ${avalanche.dangerLevel}/5`);
  else if (finite(currentStop?.avalancheLevel)) chips.push(`Lawine ${currentStop.avalancheLevel}/5`);
  if (stormHazard) chips.push(clip(stormHazard.title, 18));
  if (sunsetMs !== null) chips.push(`Sonne bis ${clock(sunsetMs)}`);

  const weatherPart = currentStop?.weather
    ? [
      finite(currentStop.weather.temp) ? formatTemp(currentStop.weather.temp, { unit }) : null,
      finite(currentStop.weather.wind) ? `Wind ${Math.round(currentStop.weather.wind)} km/h` : null
    ].filter(Boolean).join(' · ')
    : '';
  const title = phase === 'ended'
    ? `${track.name} · Ziel erreicht`
    : (phase === 'approaching'
      ? `Start ${clock(tour.startMs)} Uhr`
      : (isBike && relSpeed !== null && relWind?.label
        ? `${relWind.label} ${relSpeed} km/h`
        : `${track.name} · ${progressPct} %`));

  return {
    attributes: {
      mode: LIVE_ACTIVITY_MODES.tour,
      placeName: clip(track.name || 'Tour', 32),
      placeId: placeKey({ lat: track.points?.[0]?.lat ?? 0, lon: track.points?.[0]?.lon ?? 0 }),
      sourceLabel: 'GPX · Zeitplan',
      sportType: tour.sport?.id || tour.sport?.category || 'hiking'
    },
    contentState: {
      phase,
      title: clip(title, 38),
      subtitle: clip([weatherPart, `Ziel ca. ${clock(tour.endMs)} Uhr`].filter(Boolean).join(' · '), 64),
      compactLeft: clip(compactLeft, 6),
      compactRight: clip(compactRight, 6),
      level,
      targetDateMs: phase === 'approaching' ? tour.startMs : tour.endMs,
      startDateMs: tour.startMs,
      bars: compactProfileBars(track.points || tour.stops),
      progressPct,
      chips: chips.slice(0, 3),
      updatedAtMs: finite(tour.fetchedAt) ? tour.fetchedAt : nowMs,
      deepLink: 'bestweather://sport',
      isStaleData: Boolean(tour.isStale)
    },
    relevanceScore: level >= 3 ? 95 : (level >= 1 ? 88 : 60),
    staleDateMs: nowMs + 60 * MINUTE,
    dismissAfterMs: phase === 'ended' ? 30 * MINUTE : null,
    suppressAtNight: false
  };
}

/**
 * Modus 4: „Bestes Zeitfenster“-Pin (rein manuell auf Tipp).
 */
export function buildWindowActivity({ place, startMs, endMs, tempC = null, windKmh = null, pollenText = '', nowMs, offsetSec = 0, unit = 'celsius' }) {
  if (!place || !finite(startMs) || !finite(endMs) || endMs <= startMs || nowMs >= endMs) return null;
  const clock = (t) => toLocationClockHM(t, offsetSec);
  const phase = nowMs < startMs ? 'approaching' : 'active';
  const targetDateMs = phase === 'approaching' ? startMs : endMs;
  const minLeft = Math.max(1, Math.round((targetDateMs - nowMs) / MINUTE));
  const progressPct = phase === 'active'
    ? clamp(Math.round(((nowMs - startMs) / (endMs - startMs)) * 100), 0, 100)
    : 0;
  const tempText = finite(tempC) ? formatTemp(tempC, { withUnit: true, unit }) : '–';
  const windText = finite(windKmh) ? (windKmh <= 15 ? 'wenig Wind' : `${Math.round(windKmh)} km/h Wind`) : '';
  const compactRight = minLeft >= 60 ? `${Math.floor(minLeft / 60)}:${String(minLeft % 60).padStart(2, '0')}h` : `${minLeft}m`;

  return {
    attributes: {
      mode: LIVE_ACTIVITY_MODES.window,
      placeName: clip(place.name || 'Standort', 32),
      placeId: placeKey(place),
      sourceLabel: 'Zeitfenster',
      sportType: null
    },
    contentState: {
      phase,
      title: clip(phase === 'approaching' ? `Ab ${clock(startMs)} Uhr gut draußen` : `Trocken & mild · ${tempText}`, 38),
      subtitle: clip([`${clock(startMs)}–${clock(endMs)} Uhr`, windText, pollenText].filter(Boolean).join(' · '), 64),
      compactLeft: clip(finite(tempC) ? `${Math.round(tempC)}°` : '–', 6),
      compactRight: clip(compactRight, 6),
      level: 0,
      targetDateMs,
      startDateMs: startMs,
      bars: null,
      progressPct,
      chips: pollenText ? [clip(pollenText, 20)] : ['Trocken'],
      updatedAtMs: nowMs,
      deepLink: 'bestweather://uebersicht',
      isStaleData: false
    },
    relevanceScore: 40,
    staleDateMs: endMs,
    dismissAfterMs: 10 * MINUTE,
    suppressAtNight: true
  };
}

/**
 * Push-Budget-Schutz: remote Update nur bei echter Änderung (Phase, Stufe, Quelle/Stale oder ≥ 10 min Zeitverschiebung).
 */
export function shouldSendActivityUpdate(prev, next) {
  if (!next) return false;
  if (!prev) return true;
  if (prev.phase !== next.phase) return true;
  if (prev.level !== next.level) return true;
  if (Boolean(prev.isStaleData) !== Boolean(next.isStaleData)) return true;
  const pTarget = finite(prev.targetDateMs) ? prev.targetDateMs : null;
  const nTarget = finite(next.targetDateMs) ? next.targetDateMs : null;
  if (pTarget !== null && nTarget !== null && Math.abs(nTarget - pTarget) >= UPDATE_SHIFT_MS) return true;
  if ((pTarget === null) !== (nTarget === null)) return true;
  return false;
}

/**
 * Baut den APNs-HTTP/2-Payload für `apns-push-type: liveactivity` und prüft hart auf ≤ 4.096 Bytes.
 */
export function buildApnsLiveActivityBody(activity, { event = 'update', timestampSec = Math.floor(Date.now() / 1000), alert = null } = {}) {
  if (!activity?.attributes || !activity?.contentState) return null;
  const state = { ...activity.contentState };
  const aps = {
    timestamp: timestampSec,
    event,
    'content-state': {
      phase: state.phase,
      title: state.title,
      subtitle: state.subtitle,
      compactLeft: state.compactLeft,
      compactRight: state.compactRight,
      level: state.level,
      targetDate: finite(state.targetDateMs) ? Math.round(state.targetDateMs / 1000) : null,
      startDate: finite(state.startDateMs) ? Math.round(state.startDateMs / 1000) : null,
      bars: state.bars || null,
      progressPct: state.progressPct ?? null,
      chips: state.chips || null,
      updatedAt: Math.round((state.updatedAtMs || timestampSec * 1000) / 1000),
      deepLink: state.deepLink,
      isStaleData: Boolean(state.isStaleData)
    },
    'relevance-score': activity.relevanceScore ?? 50
  };
  if (event === 'start') {
    aps['attributes-type'] = 'BestWeatherActivityAttributes';
    aps.attributes = activity.attributes;
  }
  if (finite(activity.staleDateMs)) aps['stale-date'] = Math.round(activity.staleDateMs / 1000);
  if (event === 'end' && finite(activity.dismissAfterMs)) aps['dismissal-date'] = timestampSec + Math.round(activity.dismissAfterMs / 1000);
  if (alert?.title && alert?.body) aps.alert = { title: clip(alert.title, 64), body: clip(alert.body, 120) };

  let body = JSON.stringify({ aps });
  let byteLength = utf8ByteLength(body);
  // Sicherheits-Kürzung falls unerwartet groß (Apple weist > 4096 Bytes hart ab)
  if (byteLength > MAX_LIVE_ACTIVITY_BYTES) {
    aps['content-state'].chips = null;
    aps['content-state'].bars = null;
    aps['content-state'].subtitle = clip(aps['content-state'].subtitle, 40);
    body = JSON.stringify({ aps });
    byteLength = utf8ByteLength(body);
  }
  return { body, byteLength, withinLimit: byteLength <= MAX_LIVE_ACTIVITY_BYTES };
}
