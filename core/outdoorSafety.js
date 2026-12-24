/**
 * BEST WEATHER — Outdoor traffic light
 *
 * Fixed order: official weather warning, then official avalanche bulletin, then the weather model.
 * The worst answer decides. Green is only possible when every required source was checked for the
 * whole tour; a missing source turns green into grey, never the other way round.
 */

import { warningsForSpan } from './officialWarnings.js';

const RANK = { green: 0, yellow: 1, red: 2 };

/** Services rarely publish warnings further ahead than this. */
export const WARNING_HORIZON_MS = 48 * 3600000;

const EXPOSED_EVENTS = /gewitter|sturm|orkan|böen|wind|lawine|thunder|tornado|storm|gale|avalanche|squall|blizzard/i;

/** Titles of the model list start with a symbol; the traffic light has its own dots. */
const plainTitle = (title) => String(title || '').replace(/^[^\p{L}\p{N}]+/u, '');

function warningColor(w) {
  if (w.level >= 3) return 'red';
  return w.level === 2 && EXPOSED_EVENTS.test(`${w.event} ${w.headline}`) ? 'red' : 'yellow';
}

/**
 * @param {object} input
 * @param {string} input.category 'bike' | 'mountain' | 'skitour'
 * @param {number} input.startMs
 * @param {number} input.endMs
 * @param {{status:string, warnings:object[], source:string, sourceUrl:string, aboveWarningArea?:boolean}|null} input.official
 * @param {object|null} input.avalanche report of microEngine.js
 * @param {boolean} [input.steepOverLimit] route exceeds the slope limit of the reduction method
 * @param {boolean} [input.snowOnRoute]
 * @param {{level:string, alerts?:object[]}|null} input.hazards model hazards along the route
 * @param {boolean} [input.modelIncomplete] forecast is a placeholder or does not cover the tour
 * @param {number} [input.nowMs]
 */
export function assessOutdoorSafety({
  category, startMs, endMs, official, avalanche, steepOverLimit = false, snowOnRoute = false,
  hazards, modelIncomplete = false, nowMs = Date.now()
}) {
  const reasons = [];
  const missing = [];
  const add = (source, color, title, url = '') => reasons.push({ source, color, title, url });

  const active = warningsForSpan(official?.warnings, startMs, endMs);
  for (const w of active) add('Amtliche Wetterwarnung', warningColor(w), `${w.event} (${w.agency})`, w.url);
  if (!official || official.status !== 'ok') {
    missing.push({
      title: official?.status === 'unsupported'
        ? 'Amtliche Wetterwarnungen sind für dieses Gebiet in der App nicht verfügbar'
        : 'Amtliche Wetterwarnungen konnten nicht geprüft werden',
      url: official?.sourceUrl || 'https://www.meteoalarm.org/',
      linkName: official?.source || 'MeteoAlarm'
    });
  } else if (endMs > nowMs + WARNING_HORIZON_MS) {
    missing.push({ title: 'Für diesen Zeitraum gibt es noch keine vollständigen amtlichen Wetterwarnungen. Kurz vor der Tour erneut prüfen', url: official.sourceUrl, linkName: official.source });
  } else if (official.aboveWarningArea) {
    missing.push({ title: 'Für das Hochgebirge in Österreich gibt es keine amtlichen Wetterwarnungen. GeoSphere Austria warnt nur für besiedelte Gebiete', url: official.sourceUrl, linkName: official.source });
  } else if (!active.length) {
    add('Amtliche Wetterwarnung', 'green', `Keine Warnung für den Tourzeitraum (${official.source})`, official.sourceUrl);
  }

  const avalancheRelevant = category === 'skitour' || (category === 'mountain' && (snowOnRoute || (avalanche?.isOfficialBulletin && avalanche.dangerLevel >= 3)));
  if (avalancheRelevant) {
    if (avalanche?.isOfficialBulletin && avalanche.dangerLevel >= 1) {
      const level = avalanche.dangerLevel;
      const color = level >= 4 || (level === 3 && steepOverLimit) ? 'red' : (level === 3 || steepOverLimit ? 'yellow' : 'green');
      add('Amtlicher Lawinenbericht', color, `Gefahrenstufe ${avalanche.dangerTitle}${steepOverLimit ? ', Route über der empfohlenen Steilheit' : ''}`, avalanche.officialLink || '');
    } else {
      missing.push({
        title: 'Für diesen Tag und Ort liegt kein amtlicher Lawinenbericht vor',
        url: avalanche?.serviceLink?.url || 'https://www.avalanches.org/',
        linkName: avalanche?.serviceLink?.name || 'Lawinenwarndienste'
      });
    }
  }

  if (modelIncomplete || !hazards) {
    missing.push({ title: 'Die Wettervorhersage deckt die Tour nicht vollständig ab', url: '', linkName: '' });
  } else {
    // The avalanche entries of the model list only repeat the bulletin.
    const own = (hazards.alerts || []).filter((a) => !/^Lawinengefahr/.test(a.type || '') && a.severity !== 'green');
    const worst = own.filter((a) => a.severity === 'red').concat(own.filter((a) => a.severity !== 'red'));
    if (worst.length) worst.slice(0, 3).forEach((a) => add('Wettermodell', a.severity === 'red' ? 'red' : 'yellow', plainTitle(a.title)));
    else add('Wettermodell', 'green', 'Keine Auffälligkeiten entlang der Route');
  }

  const worst = reasons.reduce((max, r) => (RANK[r.color] > RANK[max] ? r.color : max), 'green');
  const color = worst === 'green' && missing.length ? 'grey' : worst;
  const texts = {
    red: ['Rot: Tour verschieben oder ändern', 'Mindestens eine Quelle meldet eine ernste Gefahr für den Tourzeitraum.'],
    yellow: ['Gelb: erhöhte Vorsicht', 'Es gibt Hinweise, die du vor dem Start einzeln prüfen solltest.'],
    grey: ['Keine Bewertung möglich', 'Es fehlen Angaben. Fehlende Daten bedeuten nicht, dass keine Gefahr besteht.'],
    green: ['Grün: keine Warnung bekannt', 'Alle Quellen wurden geprüft. Die Lage vor Ort musst du trotzdem selbst beurteilen.']
  }[color];
  const decisive = color === 'grey' ? missing[0]?.title : reasons.find((r) => r.color === color && color !== 'green')?.title;
  return { color, title: texts[0], summary: texts[1], decisive: decisive || '', reasons, missing };
}
