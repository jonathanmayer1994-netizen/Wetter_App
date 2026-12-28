# Best Weather: Push-Relay

Cloudflare Worker, der Mitteilungen der Web-App verschickt, auch wenn sie geschlossen ist. Vite baut ihn nicht mit ein; er wird getrennt veröffentlicht. Die Regeln stehen in `core/push/alertEngine.js` und gelten für App und Relay gleich.

## Aufbau

- **D1 (SQLite):** ein Eintrag je Gerät, Schema in `schema.sql`. Geräte am selben Ort teilen sich einen Abruf.
- **KV (`WEATHER_CACHE`):** Vorhersage 60 Minuten, Pollen 3 Stunden. Im kostenlosen Tarif sind 1.000 Schreibvorgänge am Tag möglich.
- **Zeitplan:** alle 10 Minuten, höchstens `MAX_CLUSTERS_PER_CRON` Orte je Lauf. Ein Lauf darf im kostenlosen Tarif 50 Abrufe machen.
- **Versand:** Web-Push nach RFC 8291. Der Teil für Apples Mitteilungsdienst ist vorhanden, aber ohne Schlüssel abgeschaltet; die iOS-App verschickt ihre Mitteilungen selbst.

## Was gespeichert wird

SHA-256 des Gerätegeheimnisses, Push-Adresse des Browsers, Koordinaten auf 0,01° gerundet, Höhe, Land, Zeitzone, Regeln mit Ortsname, Stand der letzten Mitteilungen und Zeitpunkte. Das Pollenprofil ist ein Gesundheitsdatum (Art. 9 DSGVO) und liegt nur hier, solange der Pollenalarm eingeschaltet ist. IP-Adressen werden nicht gespeichert.

Gelöscht wird sofort über `DELETE /v1/devices/me`, von selbst nach 180 Tagen ohne Kontakt und wenn der Push-Dienst das Gerät nicht mehr kennt. Dasselbe steht in `privacy.html`; Änderungen gehören an beide Stellen.

## Schnittstelle

| Aufruf | Zweck |
| --- | --- |
| `GET /v1/health` | Läuft der Dienst? |
| `GET /v1/config` | Öffentlicher Schlüssel und Fähigkeiten, zum Beispiel `features: ["pollen"]` |
| `PUT /v1/devices/me` | Gerät anmelden oder Regeln ändern |
| `PATCH /v1/devices/me/location` | Ort ändern |
| `DELETE /v1/devices/me` | Gerät löschen |
| `POST /v1/devices/me/test` | Probemitteilung, `kind`: `test`, `briefing` oder `pollen` |

## Veröffentlichen

Immer zuerst `staging`, dann die eigentliche Umgebung. Die Tests des Relays laufen mit `npm test` im Hauptordner.

```bash
cd services/push-relay
npx wrangler deploy --env staging
npx wrangler deploy
```

## Neu einrichten

```bash
npx wrangler d1 create bestweather-push-staging
npx wrangler kv namespace create WEATHER_CACHE --env staging
# IDs in wrangler.toml eintragen, dann das Schema anlegen
npx wrangler d1 execute bestweather-push-staging --env staging --remote --file=schema.sql

# Schlüssel für Web-Push, niemals in das Repo legen
npx web-push generate-vapid-keys
npx wrangler secret put VAPID_PUBLIC_KEY --env staging
npx wrangler secret put VAPID_PRIVATE_KEY --env staging
npx wrangler secret put VAPID_SUBJECT --env staging   # mailto:-Adresse des Betreibers
```

Ohne `--env staging` gelten dieselben Befehle für `bestweather-push-prod`.
