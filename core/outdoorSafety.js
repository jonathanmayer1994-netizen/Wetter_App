/**
 * BEST WEATHER — Tour-Ampel
 *
 * Feste Reihenfolge: amtliche Wetterwarnung, amtlicher Lawinenbericht, Wettermodell. Die schlechteste Antwort entscheidet.
 * Grün gibt es nur, wenn jede nötige Quelle für die ganze Tour geprüft ist. Fehlt eine, wird aus Grün Grau, nie umgekehrt.
 */

import { warningsForSpan } from './officialWarnings.js';

const RANK = { green: 0, yellow: 1, red: 2 };

/** Weiter voraus veröffentlichen die Dienste selten Warnungen. */
const WARNING_HORIZON_MS = 48 * 3600000;

const EXPOSED_EVENTS = /gewitter|sturm|orkan|böen|wind|lawine|thunder|tornado|storm|gale|avalanche|squall|blizzard/i;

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
 * @param {any} input.avalanche Bericht aus engines/avalanche.js für die Zeit der Tour
 * @param {boolean} [input.snowOnRoute]
 * @param {Array<{level:'red'|'yellow', title:string}>|null} input.hazards Gefahren aus engines/tour.js
 * @param {boolean} [input.modelIncomplete] Vorhersage reicht nicht für die ganze Tour
 * @param {number} [input.nowMs]
 */
export function assessOutdoorSafety({
  category, startMs, endMs, official, avalanche, snowOnRoute = false,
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
      const where = avalanche.criticalText ? ` ${avalanche.criticalText}` : '';
      add('Amtlicher Lawinenbericht', level >= 4 ? 'red' : (level >= 2 ? 'yellow' : 'green'), `Gefahrenstufe ${avalanche.dangerTitle}${where}`, avalanche.officialLink || '');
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
    const worst = [...hazards].sort((a, b) => RANK[b.level] - RANK[a.level]);
    if (worst.length) worst.slice(0, 3).forEach((h) => add('Wettermodell', h.level, h.title));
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
