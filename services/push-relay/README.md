# Best Weather — Zero-Knowledge Push-Relay (`Cloudflare Workers + D1 + KV`)

Isolierter Backend-Service (wird **nicht** von Vite in `dist-web/` oder `dist-ios/` gebündelt).

## Architektur
- **Datenbank:** Cloudflare **D1 (SQLite)** — `100.000` Writes/Tag kostenlos, `GROUP BY lat_rounded, lon_rounded` (500 Geräte im Allgäu = 1 Open-Meteo-Call).
- **Wetter-Cache:** Cloudflare **KV** (`WEATHER_CACHE`, 10 Min. TTL).
- **APNs:** Pure WebCrypto ES256 JWT mit **50-Minuten-Cache** (schützt vor Apple `429 TooManyProviderTokenUpdates`).
- **Datenschutz:** Nur `SHA-256(deviceSecret)`, auf `0,01°` (~1,1 km) gerundete Koordinaten, **keine** Accounts, sofortige Löschung über `DELETE /v1/devices/me`.

## Deployment-Schritte (Staging → Production)
```bash
cd services/push-relay
npx wrangler d1 create bestweather-push-staging
npx wrangler kv namespace create WEATHER_CACHE --env staging
# IDs in wrangler.toml eintragen, dann Schema anlegen:
npx wrangler d1 execute bestweather-push-staging --env staging --file=schema.sql

# Secrets setzen (niemals committen!)
npx wrangler secret put APNS_KEY_P8 --env staging
npx wrangler secret put APNS_KEY_ID --env staging
npx wrangler secret put APNS_TEAM_ID --env staging
npx wrangler secret put APNS_BUNDLE_ID --env staging
npx wrangler secret put VAPID_PRIVATE_KEY --env staging
npx wrangler secret put VAPID_PUBLIC_KEY --env staging

# Deploy Staging
npx wrangler deploy --env staging
```

## Vor Livegang in Production verpflichtend
1. `privacy.html` (§ 1.4a, § 1.6, § 1.8) um Cloudflare Inc. (Auftragsverarbeiter / EU-US DPF), Apple APNs und den In-App-Löschweg (`DELETE /v1/devices/me`) ergänzen.
2. `BestWeather-iOS/ios/BestWeather/PrivacyInfo.xcprivacy` & App Store Connect **Privacy Nutrition Label** aktualisieren (`NSPrivacyCollectedDataTypeDeviceID` / Push-Token, *Linked: false*, *Tracking: false*).
3. `BestWeather.entitlements` um `aps-environment` und `Info.plist` um `UIBackgroundModes: ["remote-notification"]` ergänzen.
