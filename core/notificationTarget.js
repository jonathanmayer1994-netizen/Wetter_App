/**
 * BEST WEATHER — Ziel einer Mitteilung innerhalb der App
 *
 * Eine gemeinsame Tabelle für Web-App, iOS-App, Push-Relay und Mitteilungszentrale:
 * Beim Antippen einer System-Mitteilung öffnet sich immer zuerst die Mitteilungszentrale;
 * erst der Tipp auf eine Karte darin führt zum jeweils aussagekräftigsten Detailziel.
 * Kein DOM, kein `state`, kein Netzwerk.
 */

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * Gerundeter Ort für Mitteilungen (~1 km), damit Karten beim Öffnen immer zum richtigen Ort wechseln.
 * @param {{ name?: string, lat?: number, lon?: number, elevation?: number | null } | null | undefined} place
 */
export function roundNotificationPlace(place) {
  if (!place || !finite(Number(place.lat)) || !finite(Number(place.lon))) return null;
  const name = String(place.name || '').trim();
  const lat = Math.round(Number(place.lat) * 100) / 100;
  const lon = Math.round(Number(place.lon) * 100) / 100;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  return {
    name: name || 'Standort',
    lat,
    lon,
    elevation: finite(place.elevation) ? Math.round(place.elevation) : null
  };
}

/** @typedef {{ tab: string, overlay?: string, modal?: 'warnings' | 'today', sectionId?: string, label: string }} NotificationTarget */

const TARGETS = Object.freeze({
  official: Object.freeze({ tab: 'tab-overview', modal: 'warnings', label: 'Amtliche Warnung öffnen' }),
  nowcast_rain: Object.freeze({ tab: 'tab-map', overlay: 'precip', label: 'Regenkarte öffnen' }),
  severe: Object.freeze({ tab: 'tab-map', overlay: 'lightning', label: 'Gewitterkarte öffnen' }),
  hail: Object.freeze({ tab: 'tab-map', overlay: 'precip', label: 'Regen- & Hagelkarte' }),
  wind: Object.freeze({ tab: 'tab-map', overlay: 'wind', label: 'Windkarte öffnen' }),
  frost: Object.freeze({ tab: 'tab-overview', modal: 'today', label: 'Tagesverlauf öffnen' }),
  pollen: Object.freeze({ tab: 'tab-mountain', sectionId: 'air-quality-card', label: 'Luft & Pollen' }),
  briefing: Object.freeze({ tab: 'tab-overview', modal: 'today', label: 'Heute im Detail' }),
  test: Object.freeze({ tab: 'tab-overview', label: 'Zur Übersicht' })
});

const SAFE_TABS = new Set(['tab-overview', 'tab-mountain', 'tab-sports', 'tab-map', 'tab-settings', 'tab-networks']);
const SAFE_OVERLAYS = new Set(['precip', 'wind', 'lightning', 'clouds', 'temp', 'pressure', 'pollen']);

/**
 * Liefert das passende Ziel samt Beschriftung für eine Karte in der Mitteilungszentrale.
 * @param {string} type
 * @param {any} [data]
 * @returns {NotificationTarget}
 */
export function resolveNotificationTarget(type, data = {}) {
  const known = TARGETS[type];
  if (known) return { ...known };
  const tab = typeof data?.tab === 'string' && SAFE_TABS.has(data.tab) ? data.tab : 'tab-overview';
  const overlay = typeof data?.overlay === 'string' && SAFE_OVERLAYS.has(data.overlay) ? data.overlay : undefined;
  return {
    tab,
    ...(overlay ? { overlay } : {}),
    label: overlay === 'wind' ? 'Windkarte öffnen' : (tab === 'tab-map' ? 'Karte öffnen' : 'Mehr anzeigen')
  };
}
