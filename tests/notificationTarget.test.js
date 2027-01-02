import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveNotificationTarget, roundNotificationPlace } from '../core/notificationTarget.js';
import { evaluateAlertRules } from '../core/push/alertEngine.js';

test('jeder Meldungstyp führt zum sinnvollsten Detailziel mit klarer Beschriftung', () => {
  assert.deepEqual(resolveNotificationTarget('official'), {
    tab: 'tab-overview', modal: 'warnings', label: 'Amtliche Warnung öffnen'
  });
  assert.deepEqual(resolveNotificationTarget('nowcast_rain'), {
    tab: 'tab-map', overlay: 'precip', label: 'Regenkarte öffnen'
  });
  assert.deepEqual(resolveNotificationTarget('severe'), {
    tab: 'tab-map', overlay: 'lightning', label: 'Gewitterkarte öffnen'
  });
  assert.deepEqual(resolveNotificationTarget('hail'), {
    tab: 'tab-map', overlay: 'precip', label: 'Regen- & Hagelkarte'
  });
  assert.deepEqual(resolveNotificationTarget('wind'), {
    tab: 'tab-map', overlay: 'wind', label: 'Windkarte öffnen'
  });
  assert.deepEqual(resolveNotificationTarget('frost'), {
    tab: 'tab-overview', modal: 'today', label: 'Tagesverlauf öffnen'
  });
  assert.deepEqual(resolveNotificationTarget('pollen'), {
    tab: 'tab-mountain', sectionId: 'air-quality-card', label: 'Luft & Pollen'
  });
  assert.deepEqual(resolveNotificationTarget('briefing'), {
    tab: 'tab-overview', modal: 'today', label: 'Heute im Detail'
  });
  assert.deepEqual(resolveNotificationTarget('test'), {
    tab: 'tab-overview', label: 'Zur Übersicht'
  });
});

test('unbekannte Typen und fremde Tab- oder Overlay-Namen fallen sicher zurück', () => {
  assert.deepEqual(resolveNotificationTarget('unbekannt', { tab: 'javascript:alert(1)', overlay: 'evil' }), {
    tab: 'tab-overview', label: 'Mehr anzeigen'
  });
  assert.deepEqual(resolveNotificationTarget('unbekannt', { tab: 'tab-map', overlay: 'wind' }), {
    tab: 'tab-map', overlay: 'wind', label: 'Windkarte öffnen'
  });
});

test('roundNotificationPlace rundet Koordinaten auf ~1 km und verwirft Ungültiges', () => {
  assert.deepEqual(
    roundNotificationPlace({ name: 'Durach', lat: 47.7042, lon: 10.3198, elevation: 714.4 }),
    { name: 'Durach', lat: 47.7, lon: 10.32, elevation: 714 }
  );
  assert.equal(roundNotificationPlace({ name: 'Kaputt', lat: 99, lon: 10 }), null);
  assert.equal(roundNotificationPlace(null), null);
});

test('alertEngine liefert die korrigierten Ziel-Overlays und Pollen-/Frost-Ziele', () => {
  const nowMs = Date.parse('2027-01-02T11:00:00Z');
  const offset = 3600;
  const times = Array.from({ length: 16 }, (_, i) => new Date(nowMs + (i - 1) * 3600000 + offset * 1000).toISOString().slice(0, 16));
  const weather = {
    utc_offset_seconds: offset,
    timezone: 'Europe/Berlin',
    current: { time: times[1], temperature_2m: 4, weather_code: 3, wind_gusts_10m: 35, precipitation: 0 },
    hourly: {
      time: times,
      temperature_2m: times.map((_, i) => (i >= 3 ? -2 : 4)),
      precipitation: times.map(() => 0),
      snowfall: times.map(() => 0),
      weather_code: times.map(() => 3),
      wind_gusts_10m: times.map((_, i) => (i === 2 ? 78 : 30)),
      cape: times.map(() => 0)
    }
  };
  const timeInfo = { dateString: '2027-01-02', hour: 12, minute: 0, isQuietHours: false };
  const alerts = evaluateAlertRules(
    {
      rules: { windAlert: true, windThreshold: 60, frostAlert: true, frostThreshold: 0, pollenAlert: true, pollenThreshold: 2 },
      location: { name: 'Durach' },
      pollenOutlook: {
        level: 3,
        top: { name: 'Gräser', icon: '🌿', value: 85, level: 3 },
        others: [],
        peakStart: 12,
        peakEnd: 16,
        calmFrom: 19
      }
    },
    weather,
    {},
    timeInfo,
    nowMs
  );
  const byType = Object.fromEntries(alerts.map((a) => [a.type, a.data]));
  assert.equal(byType.wind.overlay, 'wind');
  assert.equal(byType.frost.modal, 'today');
  assert.equal(byType.pollen.tab, 'tab-mountain');
  assert.equal(byType.pollen.sectionId, 'air-quality-card');
});
