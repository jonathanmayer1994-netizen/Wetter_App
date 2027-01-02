# Coding-Guidelines für Best Weather

Verbindliche Regeln für alle, die an Best Weather programmieren, Menschen wie KI-Assistenten. Sie gelten für `Wetter_App` (Web-App und Inhalt der iOS-App) und für `BestWeather-iOS` (Hülle in Swift).

- **Muss** und **nie** sind Pflicht. Eine Ausnahme braucht einen Kommentar im Code, der sie begründet.
- **Soll** ist der Normalfall. Wer abweicht, hat einen guten Grund.
- Push- und Release-Regeln stehen in [AGENTS.md](AGENTS.md). Bei Widersprüchen gilt AGENTS.md.
- Stand: Dezember 2026, Version 0.69.2. Ändert sich eine Regel, wird sie im selben Commit hier angepasst.

## Inhalt

1. [Die zehn wichtigsten Regeln](#1-die-zehn-wichtigsten-regeln)
2. [Technik und Werkzeuge](#2-technik-und-werkzeuge)
3. [Aufbau des Projekts](#3-aufbau-des-projekts)
4. [JavaScript: Stil](#4-javascript-stil)
5. [Namen](#5-namen)
6. [Kommentare und Typen](#6-kommentare-und-typen)
7. [Wetterdaten](#7-wetterdaten)
8. [Zeit und Datum](#8-zeit-und-datum)
9. [Zahlen, Einheiten und Anzeige](#9-zahlen-einheiten-und-anzeige)
10. [Abrufe bei Diensten](#10-abrufe-bei-diensten)
11. [Zustand und Ablauf](#11-zustand-und-ablauf)
12. [Speicher auf dem Gerät](#12-speicher-auf-dem-gerät)
13. [HTML und Anzeige aus JavaScript](#13-html-und-anzeige-aus-javascript)
14. [CSS](#14-css)
15. [Bedienung und Barrierefreiheit](#15-bedienung-und-barrierefreiheit)
16. [Texte in der App](#16-texte-in-der-app)
17. [Fehler](#17-fehler)
18. [Sicherheit und Datenschutz](#18-sicherheit-und-datenschutz)
19. [Geschwindigkeit und Akku](#19-geschwindigkeit-und-akku)
20. [Service Worker und Updates](#20-service-worker-und-updates)
21. [Push-Relay](#21-push-relay)
22. [iOS-App](#22-ios-app)
23. [Tests](#23-tests)
24. [Git, Versionen und Veröffentlichung](#24-git-versionen-und-veröffentlichung)
25. [Bibliotheken, Lizenzen und Quellen](#25-bibliotheken-lizenzen-und-quellen)
26. [Checklisten](#26-checklisten)

---

## 1. Die zehn wichtigsten Regeln

1. **Nie Werte erfinden.** Fehlt ein Wert, bleibt er `null` und die Anzeige zeigt „–“. Er wird nie zu 0 und nie geschätzt.
2. **Werte der Dienste bleiben unverändert.** Die einzigen Ausnahmen stehen in [Abschnitt 7](#7-wetterdaten).
3. **Eine Regel steht an einer Stelle.** Übersicht, Karte, Widget, Mitteilung und Tour benutzen dieselbe Funktion aus `core/`.
4. **Zeiten gelten am Ort der Vorhersage**, nicht am Gerät.
5. **Fremder Text kommt nur mit `escapeHtml` oder `textContent` auf die Seite.**
6. **Neue Server brauchen drei Einträge:** Sicherheitsregel, Datenschutzerklärung, Quellenliste.
7. **Koordinaten werden gerundet**, bevor sie das Gerät verlassen.
8. **Farben, Radien und Schriftgrößen kommen aus `styles/tokens.css`.** Alles muss in Dunkel, in Hell und mit größter Schrift funktionieren.
9. **Kein Fehler ohne Test.** Zu jedem behobenen Fehler gehört ein Test, der ihn vorher gefunden hätte.
10. **`npm run verify` muss grün sein**, bevor etwas committet wird. Gepusht wird nur auf ausdrückliche Anweisung.

---

## 2. Technik und Werkzeuge

| Bereich | Vorgabe |
| --- | --- |
| Sprache | JavaScript als ES-Module, Stand ES2022. Kein TypeScript in den Quelldateien, Typen stehen in JSDoc |
| Oberfläche | HTML und CSS ohne Framework, ohne CSS-Präprozessor |
| Ältester Browser | Safari 16, iOS 16 |
| Bau | Vite, `lightningcss` für CSS |
| Node.js | 22 oder neuer |
| Prüfung | ESLint, Stylelint, `tsc` mit `checkJs` |
| Tests | `node --test` für Module, Playwright mit Python für den Browser |
| Karte | Leaflet und protomaps-leaflet aus `vendor/` |
| iOS | Swift 5.10, SwiftUI, XcodeGen |
| Push | Cloudflare Worker mit D1 und KV |

Befehle:

```bash
npm ci                                  # Abhängigkeiten genau nach package-lock.json
npm run dev                             # Entwicklung
npm run verify                          # alles, was vor einem Commit grün sein muss
npm run check:accuracy                  # Vergleich mit echten Wetterstationen, braucht Internet
npm run test:browser                    # Browser-Tests in Safari und Chrome, alle Zielgeräte
python3 tests/e2e/visual_matrix.py      # nur die Zielgeräte, mit Bildern
```

- Der Quellstand **muss** auch ohne Vite laufen, etwa mit `python3 -m http.server`. Deshalb haben Importe immer einen relativen Pfad mit Endung `.js`.
- Neue Funktionen der Browser vor der Benutzung für Safari 16 prüfen. Fehlt dort etwas, braucht der Code einen Ersatzweg.
- Unterschiede zwischen Web und iOS stehen in `core/platformFeatures.js` (`IS_IOS_TARGET`, `ENABLE_WEB_SW`). `__APP_TARGET__` wird nirgends sonst abgefragt.

---

## 3. Aufbau des Projekts

| Ordner | Inhalt | Darf importieren aus |
| --- | --- | --- |
| `core/` | Laden, prüfen, rechnen, gemeinsame Bausteine | `core/`, `storage.js`, `httpClient.js` |
| `engines/` | Touren, GPX, Lawinenberichte | `core/`, `httpClient.js` |
| `features/` | Ansichten und ihre Bedienung | allen |
| `data/` | feste Listen: Beispieltouren, Webcams, Quellen | reine Helfer aus `core/`, etwa `domUtils.js` |
| `styles/` | CSS | nur CSS |
| `services/push-relay/` | Cloudflare Worker | reine Rechenmodule aus `core/` |
| `services/rain-map/` | Aufbereitung der Kartendaten (Python) | nur eigene Dateien |
| `services/forecast/` | Vorhersage in kleinen Dateien (Python), Vergleich mit Open-Meteo (Node) | nur eigene Dateien; der Vergleich aus `core/` |
| `tests/` | Tests | allen |

**Richtung der Abhängigkeiten:** `features` → `engines` → `core`.

- `core/` und `engines/` importieren **nie** aus `features/`. Ausnahme sind reine Typverweise in JSDoc.
- `core/placeWeather.js` ist die einzige Datei in `core/`, die `engines/` benutzt. Es kommt keine zweite dazu.
- Rechenmodule in `core/` und `engines/` greifen **nie** auf `state`, `document` oder das Netz zu. Sie bekommen alles als Argument und liefern ein Ergebnis. Nur so laufen sie auch im Widget, im Push-Relay und im Test.
- `state` lesen in `core/` nur `forecastIndex.js`, `layout/nativeNavSync.js` und `layout/postureBridge.js`.
- Kreise beim Import sind verboten. Muss ein Bereich einen anderen aufrufen, gibt es drei Wege, in dieser Reihenfolge:
  1. Funktion als Argument übergeben, wie bei `setupFavorites({ pickPlace, ... })` in `app.js`
  2. Meldung über `core/weatherUpdates.js` oder ein Ereignis `bw:…`
  3. Eintrag in `Object.assign(window, …)` in `app.js`, nur wenn 1 und 2 nicht passen

**Dateien**

- Eine Datei hat eine Aufgabe. Ab etwa 300 Zeilen prüfen, ob sie sich sinnvoll teilen lässt. Ab 500 Zeilen teilen.
- Große Ansichten bekommen einen Ordner mit einer Datei je Karte, wie `features/details/`.
- Karte und Sport laden erst beim ersten Öffnen (`features/lazyTabs.js`). Kein anderer Bereich importiert `map.js` oder `sports.js` direkt, sonst landen beide wieder im Startpaket.
- Nichts auf Vorrat bauen. Unbenutzte Funktionen, Exporte, Dateien und auskommentierter Code werden gelöscht.

---

## 4. JavaScript: Stil

### Form

- 2 Leerzeichen, keine Tabs. Strichpunkt am Ende. Einfache Anführungszeichen, Backticks nur für Vorlagen mit Werten oder mehreren Zeilen.
- Zeilen bleiben unter 140 Zeichen und **nie** über 160. Ausgenommen sind SVG-Pfade, HTML-Vorlagen und Tabellen in `data/`.
- Kein Komma nach dem letzten Eintrag.
- Leerzeichen in Objekten: `{ lat, lon }`. Keine in Klammern: `f(a, b)`.
- Einzeilige `if` ohne Klammern nur, wenn alles in eine Zeile passt. Mit `else` oder mehreren Zeilen immer mit Klammern.
- Geschachtelte Bedingungen `a ? b : (c ? d : e)` höchstens zwei Ebenen tief und mit Klammern.

### Sprache

- `const` ist der Normalfall, `let` nur bei wirklicher Änderung, `var` nie.
- `===` und `!==`. `== null` ist nicht üblich, stattdessen `finite(v)`, `??` oder `=== null`.
- `??` für fehlende Werte. `||` nur, wenn auch `0`, `''` und `false` ersetzt werden sollen. Bei Messwerten ist `||` fast immer ein Fehler: `0 || '–'` macht aus 0 °C einen Strich.
- `?.` nur dort, wo etwas wirklich fehlen darf. Es darf keinen Fehler verstecken.
- Nur benannte Exporte, kein `export default`.
- Funktionen statt Klassen. Klassen nur, wenn mehrere Exemplare mit eigenem Zustand nötig sind, wie `PointGrid`.
- `function` für benannte Funktionen auf oberster Ebene, Pfeilfunktionen für kurze Ausdrücke und Rückrufe.
- Ab drei Argumenten oder bei Schaltern ein Objekt: `formatTemp(v, { unit, decimals: 1 })`. Niemals `f(x, true, false)`.
- Standardwerte in der Signatur, nicht im Rumpf.
- Früh zurückkehren statt tief einrücken.
- `map`, `filter`, `find` für Umformungen, `for…of` für Abläufe mit Wirkung. `reduce` nur für Summen und Ähnliches.
- Übergebene Objekte nicht verändern. Wer es doch tut, sagt es im Kommentar.
- `async/await` statt `.then`-Ketten. Unabhängige Abrufe laufen gemeinsam mit `Promise.all`.
- `eval`, `new Function` und Zeichenketten in `setTimeout` sind verboten.

### Reihenfolge in einer Datei

1. Kopfkommentar
2. Importe: zuerst `core`, dann `engines` und `data`, dann `features`, dann `./`
3. Konstanten
4. Zustand der Datei (`let`), so wenig wie möglich
5. Kleine Helfer
6. Hauptfunktionen, die exportierten meist unten

Lange Dateien bekommen Abschnitte: `// --- Laden ------------------------------`

### Konstanten

- Keine unerklärten Zahlen. Jede Schwelle hat einen Namen mit Einheit und einen Kommentar, woher sie kommt.
- Zeitangaben aus Bausteinen: `const HOUR = 60 * 60 * 1000;`, dann `12 * HOUR`.

```js
// richtig
/** Ab dieser Rate (mm/h) gilt es als nass. */
export const WET_RATE = 0.1;
if (rate >= WET_RATE) …

// falsch
if (rate >= 0.1) …
```

---

## 5. Namen

- Bezeichner sind **englisch**, Kommentare und Texte **deutsch**.
- Ganze Wörter: `elevation`, nicht `elev`. Üblich und erlaubt sind `lat`, `lon`, `ms`, `i`, `el`, `e`, `err`.
- Variablen und Funktionen in `camelCase`, Klassen in `PascalCase`, feste Werte in `UPPER_SNAKE_CASE`, Dateien in `camelCase.js`, CSS-Klassen und IDs in `kebab-case`.
- Wahrheitswerte beginnen mit `is`, `has`, `can` oder `should`.
- Einheit im Namen, sobald sie nicht eindeutig ist: `nowMs`, `distanceKm`, `windKmh`, `snowCm`, `precipMm`, `CLOUD_FROM_RH`, `NEARBY_HEIGHT_M`.
- Felder der Dienste behalten ihren Namen: `temperature_2m`, `wind_gusts_10m`.

| Vorsilbe | Bedeutung | Beispiel |
| --- | --- | --- |
| `fetch…` | fragt einen Dienst | `fetchForecast` |
| `load…` | holt Daten, aus Speicher oder Netz, und legt sie ab | `loadLocation` |
| `parse…` | liest ein fremdes Format | `parseGpx` |
| `validate…` | prüft Fremdes und bringt es in Form | `validateLocation` |
| `build…` | stellt etwas zusammen, etwa eine Adresse | `buildForecastUrl` |
| `compute…` | rechnet | `computeDewPoint` |
| `find…` | sucht, `null` wenn nichts da ist | `findThunderstorms` |
| `describe…` | macht aus Werten Stufe, Symbol und Text | `describeUv` |
| `format…` | macht aus einem Wert einen Text | `formatTemp` |
| `render…` | zeichnet einen Bereich neu | `renderGauges` |
| `setup…` / `init…` | verbindet Eingaben, läuft einmal beim Start | `setupSettings` |
| `open…` / `close…` | Fenster und Bereiche | `openDayDetailModal` |

---

## 6. Kommentare und Typen

- Jede Datei beginnt mit einem Kopf: Name und in ein bis drei Sätzen, was sie tut und was man vor einer Änderung wissen muss.

```js
/**
 * BEST WEATHER — Laden eines Ortes
 *
 * Ein Wechsel des Ortes leert zuerst alle Werte: Die App zeigt nie Zahlen eines Ortes unter dem Namen
 * eines anderen. Danach kommen gespeicherte Daten dieses Ortes, dann die Vorhersage, dann alles Weitere.
 */
```

- Kommentare erklären das **Warum**: Grund, Quelle, Falle, Besonderheit eines Dienstes oder Browsers. Was der Code tut, sagt der Code.
- Ein Kommentar beschreibt den jetzigen Zustand, nicht die Geschichte. „Neu“, „geändert“, „früher war hier“ gehören in den Commit.
- Exportierte Funktionen haben `/** … */`, sobald Name und Argumente nicht alles sagen.
- Schwellen aus Messungen nennen ihre Grundlage: „Geprüft an 35 DWD-Stationen über zwei Winter“.
- Kein `TODO` und kein `FIXME` im Code. Offenes wird erledigt oder als Aufgabe festgehalten.
- Typen mit `@param`, `@returns` und `@typedef` dort, wo Daten eine feste Form haben oder `null` möglich ist: `@returns {number | null}`.
- `any` nur für ungeprüfte Antworten von außen. `@ts-ignore` ist verboten. Eine nötige Umdeutung steht direkt am Ausdruck: `/** @type {HTMLElement} */ (el)`.
- Allgemeine Typen für Fenster, Navigator und Bauwerte stehen in `core/env.d.ts`.

---

## 7. Wetterdaten

### Grundsätze

- Rohdaten werden **zuerst geprüft** (`core/contracts.js`), dann benutzt. Unmögliche Werte werden begrenzt, fehlende bleiben `null`.
- Messung, Radar und Vorhersage sind verschiedene Dinge. Jede Anzeige sagt, was sie zeigt, mit Quelle und Uhrzeit. Modellregen heißt nie „Messung“.
- Als Stand gilt der wirkliche Abruf beim Dienst, nie das Speichern oder Zeichnen.
- Angaben zur Trefferquote stehen nur da, wenn sie gemessen sind.
- Eine amtliche Warnung oder Lawinenstufe zeigt die App nur aus einer amtlichen Quelle. Die App berechnet keine eigene Lawinenstufe.
- „Keine Warnung“ steht nur da, wenn die Abfrage geklappt hat. Sonst: „konnten nicht geprüft werden“.

### Erlaubte Abweichungen vom Dienst

Alle sind an Messungen geprüft. Weitere gibt es nur mit derselben Prüfung über `npm run check:accuracy`.

1. **Schneefall- und Nullgradgrenze** berechnet die App aus den Druckflächen (`core/alpinePhysics.js`).
2. **Schnee statt Regen** ab der Schneefallgrenze, von 100 m darunter bis 100 m darüber Schneeregen (`core/physics/snowAtHeight.js`).
3. **Temperatur**, an die nächste Messstation angepasst (`core/localTemperature.js`, Rechnung in `core/modelBlend.js`). Nur sie, die gefühlte Temperatur und der Taupunkt ändern sich. Der Wert des Dienstes bleibt unter `_local.serviceTemperature`, die Anzeige nennt die Anpassung. Hintergrund: [docs/wetterdaten.md](docs/wetterdaten.md).

### Eine Stelle je Regel

| Frage | Funktion |
| --- | --- |
| Wie heißt das Wetter, welches Symbol? | `describeConditions`, für jetzt `describeNow` in `core/conditions.js` |
| Welche Werte hat eine Stunde? | `hourAt` |
| Welche Werte hat ein beliebiger Zeitpunkt? | `forecastAt`, mit Radar `weatherAt` |
| Ist es nass? | `WET_RATE`, `staysDry` |
| Regen, Schneeregen oder Schnee? | `wetPhase`, `phaseDuring`, `phaseFromCode` |
| Glätte oder Glatteis? | `glazeLevel` in `core/physics/precipAndComfort.js` |
| Gewitterstufe? | `describeThunderstorm`, `findThunderstorms` in `core/nowcastEngine.js` |
| Regenverlauf in Worten? | `describeRainCourse` |
| Tageswerte? | `core/dayData.js` |
| Gleicher Ort? | `isSamePlace` in `core/contracts.js` |

Wettercodes werden **nie** in einer Ansicht selbst ausgewertet, etwa mit `code >= 61`.

### Stundenwerte: die häufigste Falle

Open-Meteo stempelt Mengen, Böen, Wahrscheinlichkeit, Sonnenschein und Wettercode mit dem **Ende** der Stunde. Temperatur, Wind und Luftdruck gelten **zum** Zeitpunkt.

„14 Uhr“ heißt in der App 14 bis 15 Uhr. Temperatur kommt aus Eintrag 14, Regen aus Eintrag 15.

```js
// richtig
const { temp, rate, code } = hourAt(hourly, i);

// falsch: Regen der Stunde davor
const rain = hourly.precipitation[i];
```

- Ein Tag reicht von 0 bis 24 Uhr Ortszeit. Die Tagesmenge sind die Einträge 1 bis 24, nicht 0 bis 23.
- Darum enthält die Vorhersage einen Eintrag mehr als Stunden (`forecast_hours = Tage × 24 + 1`).
- Windrichtungen nie einfach mitteln: 350° und 10° ergeben 0°, nicht 180°. Dafür gibt es `meanDirection`.
- Windrichtung ist immer die Richtung, **aus** der der Wind kommt.
- `snowfall` zählt in cm Neuschnee, `precipitation` in mm Wasser.
- `current.precipitation` gilt für 15 Minuten. Für mm/h gibt es `current.precip_rate`.
- Unterschiede zweier Temperaturen rechnet `formatTempDelta` um. Bei °F kommen dabei keine 32 dazu.

---

## 8. Zeit und Datum

- Zeitstempel der Vorhersage sind Ortszeiten ohne Zone: `2026-07-01T14:00`. `new Date('2026-07-01T14:00')` deutet sie als Gerätezeit und ist deshalb **verboten**.
- Umrechnen nur mit `core/timeUtils.js`:

| Aufgabe | Funktion |
| --- | --- |
| Ortszeit → Zeitpunkt | `locationTimeMs(time, utcOffsetSeconds)` |
| Zeitpunkt → Tag am Ort | `toLocationDateKey(ms, offset)` |
| Zeitpunkt → Uhrzeit am Ort | `toLocationClockHM(ms, offset)` |
| Uhrzeit eines Stempels | `forecastClock(time)` |
| laufende Stunde | `runningTimeIndex` oder `getRunningHourIndex` |
| nächstliegende Stunde | `closestTimeIndex` oder `getClosestHourlyIndex` |
| Tage weiterzählen | `addCalendarDays` |
| „heute 13 bis 19 Uhr“ | `describeSpan`, `describeMoment` |

- `getHours()`, `getDate()` und `getDay()` nur für Dinge, die wirklich das Gerät betreffen.
- Zeitpunkte in Millisekunden, Name endet auf `Ms`. Tage als Text `JJJJ-MM-TT`.
- Rechenfunktionen bekommen die Uhrzeit als Argument: `nowMs = Date.now()`. Nur so sind sie testbar.
- Nie 24 Stunden addieren, um einen Tag weiterzugehen. An Tagen der Zeitumstellung stimmt das nicht.
- Kurze Daten kommen aus `shortDate`, weil Browser verschiedene Satzzeichen setzen.

---

## 9. Zahlen, Einheiten und Anzeige

- Vor dem Rechnen prüfen: `finite(v)` aus `core/metrics.js`. `isNaN` und `if (value)` reichen nicht, denn 0 ist ein gültiger Wert.
- Anzeigen nur über Formatierer. `toFixed` ist für Adressen und SVG, nie für Texte.

| Wert | Funktion | Ergebnis |
| --- | --- | --- |
| Zahl | `formatNumber(1234.5, 1)` | 1.234,5 |
| Temperatur | `formatTemp(5.46, { decimals: 1, unit })` | 5,5 °C |
| Unterschied | `formatTempDelta(2, { signed: true })` | +2,0 °C |
| Luftdruck | `formatPressure(1013.2)` | 1013 |
| Höhe | `formatHeight(2962)` | 2.962 m |
| Regenrate | `formatRate(0.8)` | 0,8 mm/h |
| Dauer | `formatDuration(9.5)` | 9 h 30 min |

- Fehlt ein Wert, liefern sie „–“, `formatHeight` einen leeren Text. Nie `NaN`, `null`, `undefined` oder „-0“ anzeigen.
- Intern wird immer in °C, km/h, mm, cm, m und hPa gerechnet. Umgerechnet wird erst bei der Anzeige.
- Gerundet wird einmal, ganz am Ende.
- Nicht genauer anzeigen, als der Wert ist. Regenbeginn aus dem Radar steht auf fünf Minuten gerundet.
- Zahl und Einheit bleiben zusammen. Schmales Leerzeichen als `\u202F`, geschütztes als `\u00A0` schreiben, **nie** als unsichtbares Zeichen im Code.

---

## 10. Abrufe bei Diensten

- JSON von Wetter- und Ortsdiensten läuft **nur** über `resilientFetch` aus `httpClient.js`. Das bringt Zwischenspeicher, Zeitgrenze, Pause nach 429, gemeinsame Abrufe und Ersatz bei Ausfall mit.
- Direktes `fetch` gibt es nur für eigene Dateien, Kartenkacheln, die Regendateien der Karte und das Push-Relay.
- `core/apiBudget.js` zählt jeden Abruf und hält ihn vor der Grenze des Anbieters zurück. Ein neuer Dienst bekommt dort seine Grenze. Abrufe, ohne die die App auskommt, tragen `optional: true`.
- Jeder Abruf eines Ortes bekommt ein `signal` und lässt sich abbrechen.
- `AbortError` ist kein Fehler. Er wird weitergereicht und nie gemeldet.

```js
try {
  raw = await resilientFetch(url, { ttlMs: 60 * MINUTE, timeoutMs: 9000, signal, onMeta: (m) => { meta = m; } });
} catch (err) {
  if (err?.name === 'AbortError') throw err;
  failure = err;
}
```

- `ttlMs` richtet sich danach, wie oft der Dienst neue Werte hat, nicht nach Gefühl. Vorhersage: 60 Minuten.
- `minAgeMs: RELOAD_AFTER_MS` gehört an jeden teuren Abruf mit `forceRefresh`: Zweimal neu laden kostet dann nur einmal Kontingent.
- `stale: true` heißt, dass ein alter Stand kommt. Dann nennt die Anzeige das Alter.
- **Sparsam abfragen:** Open-Meteo zählt viele Felder und lange Zeiträume mehrfach. Nur Felder abfragen, die angezeigt oder gebraucht werden. Was sich exakt berechnen lässt, wird berechnet, etwa der Taupunkt.
- Abrufe für Karte, Tour und Modellvergleich starten erst, wenn jemand sie öffnet.
- Koordinaten in Adressen: höchstens 3 Nachkommastellen (rund 100 m), bei Luft und Pollen und beim Push-Relay 2 (rund 1 km). Das Abfragen der Hangneigung mit fünf Punkten um den gerundeten Ort darf 4 haben.
- Adressen baut eine eigene Funktion (`build…Url`, `…Url`). Werte darin mit `encodeURIComponent`.
- Eine Antwort gilt nur für den Ort, für den sie angefragt wurde. Nach jedem `await` prüfen, ob er noch geöffnet ist:

```js
activeRequest?.abort();
const request = new AbortController();
activeRequest = request;
const isCurrent = () => activeRequest === request;

const weather = await loadPlaceForecast(place, { signal: request.signal });
if (!isCurrent()) return;
```

---

## 11. Zustand und Ablauf

- Gemeinsamer Zustand liegt nur in `core/state.js`. Jedes Feld ist dort mit Startwert angelegt, unklare Felder sind erklärt.
- In `state` steht, was geladen oder gewählt wurde. Was sich daraus ergibt, wird beim Zeichnen berechnet und nicht zusätzlich gespeichert.
- Zustand einer einzelnen Ansicht bleibt als `let` in ihrer Datei.
- Fester Ablauf: Eingabe → `state` ändern → speichern → `render…()`.
- Beim Wechsel des Ortes werden zuerst alle alten Werte geleert. Zahlen eines Ortes dürfen nie unter dem Namen eines anderen stehen.
- `render…` darf beliebig oft laufen und kommt mit fehlenden Daten zurecht. Es verbindet keine Eingaben.
- `setup…` läuft genau einmal beim Start und steht in der Liste `steps` in `app.js`. Fällt ein Schritt aus, laufen die übrigen weiter.
- Wer neue Wetterdaten braucht, ohne das Laden zu kennen, meldet sich mit `onWeatherUpdated` an.

---

## 12. Speicher auf dem Gerät

| Was | Wo |
| --- | --- |
| Einstellungen und kleine Werte | `localStorage` über `AlpineStorage.safeGetItem` / `safeSetItem` |
| Wetter je Ort, Touren, Antworten der Dienste, Kacheln | IndexedDB über `storage.js` und `core/database.js` |
| Dateien der App, Bildkacheln | Cache Storage im Service Worker |

- Direkter Zugriff auf `localStorage` nur in Dateien, die vor `storage.js` laufen oder ohne sie auskommen müssen, wie `core/pageStart.js`, `httpClient.js` und `core/verification.js`. Dann immer in `try/catch`: Der Speicher kann gesperrt oder voll sein.
- Schlüssel beginnen mit `best_weather_` (Einstellungen) oder `bw_` (Technik). Andere Anfänge löscht „Alle App-Daten löschen“ nicht.
- Ändert sich die Form eines Werts, bekommt der Schlüssel eine neue Nummer: `…_v1` → `…_v2`. Den alten in `OUTDATED_KEYS` eintragen und wichtige Daten übernehmen.
- Gelesenes ist fremd. Es kann alt oder kaputt sein und wird vor der Benutzung geprüft.
- Eigene Daten (Favoriten, Tour, Einstellungen) und Zwischengespeichertes werden getrennt gelöscht. „Speicher leeren“ darf nie Favoriten entfernen.
- Einstellungen, die in die Sicherung der iOS-App sollen, müssen zu `SETTINGS_KEYS` passen.
- Einstellungen speichern sofort bei der Änderung. Es gibt keinen Speichern-Knopf.

---

## 13. HTML und Anzeige aus JavaScript

- Feste Teile stehen in `index.html`, JavaScript füllt sie. Neue Karten bekommen dort ihren Platz mit einer `id`.
- Sprechende Elemente: `button` für Aktionen, `a` für Adressen, `dl` für Wertepaare, `table` für Tabellen, `details` zum Aufklappen. Kein `div` mit Klick.
- `type="button"` steht an jedem Knopf.
- Skripte und Klick-Befehle stehen **nie** im HTML (`onclick`, `<script>` ohne `src`). Die Sicherheitsregel blockiert sie.
- Einfache Texte setzt `textContent`. `innerHTML` ist erlaubt für ganze Blöcke, aber jeder Wert von außen läuft durch `escapeHtml`. Von außen heißt: Dienste, Suche, GPX-Dateien, gespeicherte Daten, Adresszeile.

```js
// richtig
slot.innerHTML = `<dt>${label}</dt><dd>${escapeHtml(place.name)}</dd>`;

// falsch
slot.innerHTML = `<h2>${place.name}</h2>`;
```

- Elemente können fehlen: `const slot = document.getElementById('summit-body'); if (!slot) return;`
- Ein- und Ausblenden mit dem Attribut `hidden`, nicht mit `style.display`. Ältere Stellen mit `style="display:none;"` werden umgestellt, wenn man sie ohnehin ändert.
- Eingaben neu gezeichneter Listen über ein festes Elternelement abfangen (`closest('[data-…]')`), nicht an jeder Zeile.
- Daten für Skripte stehen in `data-…`, nicht in Klassennamen.
- Wird oberhalb der sichtbaren Stelle neu gezeichnet, läuft das in `holdPage(() => { … })`, damit die Seite nicht springt.
- Der Tastaturfokus darf beim Neuzeichnen nicht verloren gehen.

**Vorhandene Bausteine benutzen:**

| Zweck | Baustein |
| --- | --- |
| Fenster über der Seite | `ModalManager` (`core/modalManager.js`) |
| kurzer Hinweis | `showNotice` (`core/notice.js`) |
| Rückfrage vor dem Löschen | `confirmInPage` (`core/confirmBox.js`), nie `alert` oder `confirm` |
| Teilen | `shareText` (`core/share.js`) |
| Diagramm | `features/charts.js` |
| Ziehen auf einer Fläche | `bindDrag` (`core/dragArea.js`) |

**Symbole:** Im Code stehen Emojis, `core/uiIcons.js` ersetzt sie durch gezeichnete Symbole. Ein neues Emoji braucht dort eine Zeichnung (Feld 24 × 24, Farben aus den Variablen `--ic-…`). Symbole neben Text haben `aria-hidden="true"`.

---

## 14. CSS

### Aufbau

- Die Ebenen stehen in `styles/main.css`: `vendor, tokens, base, components, layout, overrides`. Spätere gewinnen. Bei einem Konflikt in die richtige Ebene schreiben, nicht den Selektor verlängern.
- Ein Bereich, eine Datei: `components-map.css` für die Karte, `components-overview.css` für die Übersicht und so weiter.
- `layout-….css` enthält nur Regeln für bestimmte Geräte.
- `!important` ist nur für `[hidden]` und „Weniger Bewegung“ erlaubt. Die fünf Warnungen von Stylelint dazu sind bekannt, eine sechste ist ein Fehler.

### Werte

- Farben, Schatten, Radien und Schriftgrößen kommen aus `styles/tokens.css`. Neue Farben werden dort angelegt, für **beide** Designs.
- Abstufungen mit `rgb(var(--ink) / 0.1)`, damit sie auch im hellen Design stimmen.
- Größen in `rem`, damit sie der Schriftgröße des Geräts folgen. `px` nur für Linien, Schatten und Vorgaben des Betriebssystems.
- Schrift nie kleiner als `--text-xs` (12 px). Eingabefelder nie unter 16 px, sonst zoomt iOS hinein.
- Tippflächen mindestens `var(--tap)` (44 px) hoch und breit.
- Selektoren flach halten: eine Klasse, höchstens zwei. Keine Stile an IDs, außer bei einmaligen Bereichen wie `#tab-map`.
- Zustände als Attribut oder Klasse mit `is-`/`has-`: `[aria-expanded="true"]`, `.is-active`.
- `transition: all` ist verboten. Die Eigenschaften nennen, möglichst nur `transform` und `opacity`.
- `:hover` nur in `@media (hover: hover)`, sonst bleibt der Zustand auf dem Handy hängen.
- Keine Kästen in Kästen. Innerhalb einer Karte trennen Abstand und Linien.

### Anpassung an Geräte

- Zuerst flexible Raster (`minmax(0, 1fr)`, `flex-wrap`), dann Container-Abfragen, erst dann Bildschirmbreiten.
- Übliche Grenzen: 768 px (Handy/Tablet), 1024 px (Leiste oben), Höhe 520 px (Handy quer). Keine neuen Zahlen erfinden, wenn eine davon passt.
- `rem` in `@container` folgt der gewählten Schriftgröße, `rem` in `@media` nicht. Für „zu wenig Platz bei großer Schrift“ also `@container` nehmen.
- Mindesthöhen in `rem` wachsen mit der Schrift und können höher werden als der Bildschirm. Deshalb begrenzen: `min-height: min(24rem, 55vh)`.
- Scrollbereiche (`overflow: auto`) schneiden Schatten ab. Innenabstand geben und mit negativem Außenabstand ausgleichen.
- Kinder in Flex und Grid brauchen oft `min-width: 0`, sonst drücken lange Wörter das Raster auseinander.
- Ränder am Gerät: `env(safe-area-inset-…)`. Fensterhöhe: `var(--app-height, 100dvh)`, nicht `100vh`.
- `overflow-x: clip` statt `hidden` an `html` und `body`, sonst verrutscht die Leiste unten auf iOS.
- Faltgeräte: `--bw-hinge-x` und `--bw-hinge-w` nennen das Gelenk. Im Falz liegen kein Text und kein Knopf.

### Höhenlagen (`z-index`)

| Wert | Was |
| --- | --- |
| 0 bis 3 | innerhalb eines Bausteins |
| 100 bis 900 | Kopfzeile und Tabs |
| 1000, 1200 | Anzeigen auf der Tourkarte, Suchergebnisse |
| 3000 | große Suche |
| 5000 | Karte im Vollbild |
| 9800 bis 10000 | Tischuhr, Hinweis, Aktualisieren, Statusstreifen, Ladebalken |
| 99999 | Leiste unten |
| 100000, 100001 | Fenster, Verbindungsfehler |

Neue Werte nur, wenn keine dieser Lagen passt. Innerhalb eines Bausteins hilft `isolation: isolate`.

---

## 15. Bedienung und Barrierefreiheit

- Alles ist mit Finger, Maus und Tastatur bedienbar. Der Fokus ist immer sichtbar.
- Kontrast mindestens 4,5:1 für Text, 3:1 für große Schrift, Symbole und Rahmen von Bedienelementen, in beiden Designs.
- Farbe sagt nie allein etwas aus. Die Stufe steht immer auch als Wort oder Zahl da.
- Knöpfe nur mit Symbol haben ein `aria-label`. Aufklappbares pflegt `aria-expanded` und `aria-controls`, Schalter `aria-pressed`.
- Meldungen haben `role="status"`, Fehler `role="alert"`.
- Fenster halten den Fokus, schließen mit Escape und geben den Fokus zurück. Das macht `ModalManager`.
- Diagramme haben eine Beschreibung und denselben Inhalt als Tabelle. Neue Farben auf Unterscheidbarkeit bei Farbfehlsichtigkeit prüfen.
- „Weniger Bewegung“ wird beachtet, auch bei Animationen aus JavaScript und beim Scrollen.
- Zoom wird nicht gesperrt. Die App funktioniert bis 160 % Schriftgröße.
- Nichts springt: Antwort auf eine Eingabe erscheint dort, wo getippt wurde.
- Der zweite Tipp auf den aktiven Tab scrollt nach oben. Beim Wechsel kehrt jeder Tab an seine alte Stelle zurück.

---

## 16. Texte in der App

- Deutsch, du-Form, kurze Sätze, einfache Wörter. Keine Fachbegriffe ohne Erklärung.
- Erst das Ergebnis, dann der Grund: „Regen ab etwa 15 Uhr.“
- Knöpfe sagen, was passiert: „Neu laden“, „Ort suchen“. Nicht „OK“ oder „Weiter“.
- Fehlermeldungen sagen, was los ist und was hilft: „Dieser Bereich ließ sich nicht laden. Prüfe die Verbindung und öffne ihn noch einmal.“
- Keine technischen Einzelheiten wie Statuscodes oder Namen von Funktionen.
- **Sicherheit:** Texte nennen Gefahren und geben keine Tour frei. Nie „sicher“, „unbedenklich“ oder „garantiert“. Richtig ist: „Im Wettermodell nichts Auffälliges“.
- Unsicherheit steht dabei: „möglich“, „laut Vorhersage“, „wohl“.
- Uhrzeiten als „14 Uhr“ oder „14:20 Uhr“, Zeiträume als „13 bis 19 Uhr“, Anführungszeichen „so“, Gedankenstrich „–“.
- Dieselbe Sache heißt überall gleich. Regen ist nicht einmal „Niederschlag“ und einmal „Nass“.
- Texte müssen in 320 px Breite und mit größter Schrift passen. Wichtiges wird nie mit „…“ abgeschnitten.

---

## 17. Fehler

- Ein Dienst darf ausfallen, ohne dass der Rest stehen bleibt. Jede Karte kommt mit fehlenden Daten zurecht.
- `catch` nur, wenn es einen sinnvollen Umgang gibt. Sonst durchlassen: `reportError` in `app.js` fängt den Rest und sagt einmal Bescheid.
- Ein leeres `catch` braucht einen Kommentar, warum das in Ordnung ist:

```js
} catch (_) {
  // Ohne Webspeicher beginnt die App ohne Pausen
}
```

- `console.warn` für erwartbare Ausfälle, `console.error` für Fehler im Programm. `console.log` bleibt nicht im App-Code.
- Protokolle enthalten keine Koordinaten, Kennungen oder Schlüssel. Beim Fehler genügt `err?.message || err`.
- Eigene Fehler haben einen Satz, der die Ursache nennt, und bei Bedarf `{ cause: err }`.
- Fehlt etwas Wesentliches, kommt `null` zurück. Halb gefüllte Ergebnisse gibt es nicht.

---

## 18. Sicherheit und Datenschutz

- Die Content-Security-Policy in `index.html`, `privacy.html` und `support.html` bleibt streng: Skripte nur von der eigenen Adresse, Server einzeln genannt, kein `https:` als Freigabe für alle.
- Schlüssel, Passwörter und private Kennungen kommen **nie** ins Repository. Das Repository ist öffentlich lesbar. Geheimnisse des Relays setzt `wrangler secret put`.
- Keine Konten, keine Werbung, keine Messung des Verhaltens, keine Skripte oder Schriften von fremden Servern.
- Der Standort wird erst abgefragt, wenn jemand darauf tippt oder ihn schon erlaubt hat. Der Grund steht dabei.
- Das Pollenprofil ist ein Gesundheitsdatum. Es bleibt auf dem Gerät und geht nur ans Relay, solange der Pollenalarm eingeschaltet ist.
- Jede neue Datenart, jeder neue Empfänger und jede neue Speicherdauer steht im selben Commit in `privacy.html`. Bei iOS zusätzlich in `PrivacyInfo.xcprivacy` und in den Angaben bei App Store Connect.
- „Alle App-Daten löschen“ entfernt wirklich alles: Webspeicher, Datenbank, Zwischenspeicher und Daten der iOS-App.
- Links nach außen haben `target="_blank"` und `rel="noopener noreferrer"`.
- GPX-Dateien sind fremde Daten: Größe begrenzen (10 MB), im Worker lesen, Werte prüfen, Namen maskieren.

---

## 19. Geschwindigkeit und Akku

- Zuerst Gespeichertes zeigen, dann neu laden.
- Schwere Rechnungen und Dauerzeichnen laufen im Worker (`gpx.worker.js`, `background.worker.js`). Gestartet wird genau so, sonst findet der Bau ihn nicht:

```js
new Worker(new URL('../background.worker.js', import.meta.url), { type: 'module' });
```

- Animationen mit `requestAnimationFrame` und nur, solange sie zu sehen sind. Bei `document.hidden` ruht alles.
- Zeitgeber (`setInterval`) sparsam: Bei verdeckter App nichts tun, beim Zurückkehren einmal auffrischen.
- `scroll`, `touchstart` und `touchmove` mit `{ passive: true }`, außer die Bewegung muss verhindert werden.
- Erst messen (`getBoundingClientRect`), dann ändern. Nicht abwechselnd in einer Schleife.
- Alle Zwischenspeicher haben eine Obergrenze und löschen das Älteste.
- Was beim Start nicht zu sehen ist, wird später geladen.

---

## 20. Service Worker und Updates

- `sw.js` gilt nur für die Web-App. Er hebt eine Version vollständig auf oder gar nicht. Dateien verschiedener Versionen dürfen sich nie mischen.
- Wetterdaten und Kartenkacheln speichert er nicht, das machen `httpClient.js` und `core/geo/tileBytes.js`.
- Eine neue Version wird angeboten und erst nach Zustimmung aktiv. Kein erzwungenes Neuladen.
- Dateiliste und Kennung schreibt `scripts/generate-sw-manifest.mjs` beim Bauen. Nie von Hand ändern.
- Eine Mitteilung wird immer angezeigt, auch wenn ihr Inhalt beschädigt ist. Sonst entzieht der Browser die Erlaubnis.
- Jede Änderung hier braucht einen Lauf von `test_offline.py` gegen `dist-web`.

---

## 21. Push-Relay

- Die Regeln der Mitteilungen stehen in `core/push/alertEngine.js` und gelten für App und Relay gleich. Im Relay steht keine eigene Wetterlogik.
- Diese Module laufen auch im Relay und dürfen weder Seite noch Zustand anfassen: `core/push/alertEngine.js`, `core/alpinePhysics.js`, `core/dayData.js`, `core/physics/snowAtHeight.js`, `core/pollenEngine.js` und alles, was sie importieren.
- Wer sie ändert, ändert auch das Relay. Es wird getrennt veröffentlicht, deshalb bei der Übergabe ausdrücklich erwähnen.
- Jede Eingabe wird in `security.mjs` geprüft: Form, Länge, Wertebereich. SQL nur mit gebundenen Werten (`?`), nie zusammengesetzt.
- Grenzen des kostenlosen Tarifs: 50 Abrufe je Lauf, 1.000 KV-Schreibvorgänge am Tag, `LIKE`-Muster in D1 höchstens 50 Byte.
- Ein Gerät gilt erst als benachrichtigt, wenn der Versand geklappt hat. Bei 404 und 410 wird es entfernt.
- Gespeichert wird nur, was `services/push-relay/README.md` und `privacy.html` nennen.
- Veröffentlicht wird immer zuerst nach `staging` und nur mit ausdrücklicher Freigabe.

### Regenkarte (`services/rain-map/`)

- Es gibt drei Dateiformate: für den Regen `rainpack.py` und `features/map/rainPack.js`, für Luft und Pollen `air.py` und `core/airFiles.js`, für alle übrigen Kartenwerte `valuepack.py` und `features/map/valuePack.js`. Wer eines ändert, ändert beide Seiten, erhöht `FORMAT` und erneuert `tests/fixtures/rain-map/`. Ältere Apps wechseln dann auf die stündlichen Raster und das Punktgitter, statt etwas Falsches zu zeigen.
- Der Ablauf rechnet um, er deutet nicht: Regen übernimmt die nächste Modellzelle, die übrigen Werte sind das Mittel der Zellen um ihren Punkt. Keine weitere Glättung, keine ergänzten Einzelheiten. Alles Weitere entscheidet die App.
- Einzige Ausnahme ist die gelernte Regenstärke (`learn.py`). Sie gilt nur, wenn die Probe an fremden Tagen einen klaren Vorteil zeigt. Die Schwellen dafür werden nicht gelockert, damit sie öfter gilt. Gelernt wird nur aus Regenmessern und unveränderten Läufen.
- Kartenwerte in Europa kommen nie von Open-Meteo, solange die eigenen Dateien da sind. Eine neue Ebene bekommt ihre Größe in `valuepack.py`, keinen weiteren Abruf.
- Python-Pakete stehen mit fester Version in `requirements.txt`. Tests: `python -m unittest` im Ordner.
- Der Ablauf im Repository `regenkarte` holt sich den Code bei jedem Lauf von `main`, etwa alle halbe Stunde. Eine Änderung hier gilt also ohne weiteres Veröffentlichen.
- Dort und hier gibt es dafür keine Schlüssel, kein weiteres Konto und keine Kosten. Das bleibt so.

### Vorhersage (`services/forecast/`)

- Der Ablauf im Repository `vorhersage` zerlegt die Modelldateien, die auch Open-Meteo benutzt, in kleine Dateien. Er ändert keine Werte; gerechnet wird in `core/ownForecast/`.
- Die Regeln dort bilden Open-Meteo nach, auch wo eine andere Rechnung besser wäre. Sonst zeigten eigene Dateien und Ersatz verschiedene Werte. Eine Verbesserung gehört in `prepareForecast`, hinter beide Wege.
- Der Quelltext von Open-Meteo steht unter AGPL. Nichts daraus wird übernommen; geprüft wird an den Antworten (`compare.mjs`).
- Wer ein Dateiformat ändert, ändert `cellpack.py` oder `grids.py` und `core/ownForecast/files.js`, erhöht auf beiden Seiten `FORMAT` und erneuert `tests/fixtures/forecast/`.

---

## 22. iOS-App

### Grundsätze

- Wetter, Regeln und Texte kommen aus `Wetter_App`. Swift zeigt an und spricht mit dem System. Keine Wetterlogik in Swift.
- `www/` wird **nie** von Hand geändert, nur über `./scripts/sync-from-core.sh`.
- `project.yml` ist die Quelle des Xcode-Projekts, `Info.plist` und Entitlements entstehen daraus.

### Swift

- 2 Leerzeichen, Kommentare auf Deutsch mit `///`, Abschnitte mit `// MARK: -`.
- Mindestversion iOS 16. Alles Neuere steht hinter `#available` oder `@available` und hat einen Ersatzweg.
- Kein `try!`, kein `as!`, kein Erzwingen mit `!`. `guard` und früh zurückkehren.
- `struct` und `enum` vor `class`. Klassen sind `final`.
- `[weak self]` in Rückrufen, die länger leben als der Aufruf.
- Oberfläche und WebKit nur auf dem Hauptthread.
- Was App und Widgets brauchen, liegt in `ios/Shared/`.
- Adressen und erlaubte Ziele stehen in `AppConfig.swift`. Das WebView öffnet nur das eigene Schema, fremde Seiten übernimmt iOS.
- Daten gehen als JSON an JavaScript, nie als zusammengesetzter Code.

### Brücke zwischen Seite und Swift

- Die Seite ruft nur über `core/nativeBridge.js` an. Im Browser liefert jede Abfrage `null`, und die Seite funktioniert ohne sie.
- Eine neue Funktion braucht drei Stellen: `nativeBridge.js`, das Startskript und den `case` in `NativeBridge.swift`. `tests/nativeBridgeContract.test.js` vergleicht beide Seiten.
- Swift meldet sich mit Ereignissen `bw:…`. Jede Meldung hat einen Empfänger in der Seite.

### Skripte ohne WebView

`core/widgetForecast.js`, `core/driveWeather.js` (CarPlay) und `core/pollenAlarmPlan.js` laufen in JavaScriptCore. Dort fehlen `fetch`, `URLSearchParams`, `localStorage`, `window` und `document`. Laden übernimmt Swift. `npm run build:ios` startet alle drei Skripte in einer leeren Umgebung und bricht ab, wenn etwas fehlt.

### Regeln von Apple

- Keine privaten Schnittstellen, kein nachgeladener Code.
- Jede Berechtigung hat einen verständlichen Grund in `project.yml` und wird erst bei Bedarf abgefragt.
- Keine Hinweise auf andere Bezahlwege und keine leeren oder unfertigen Bereiche.

---

## 23. Tests

### Module (`tests/*.test.js`)

- Jede Rechenregel, jede Schwelle und jeder Text mit Bedingungen hat einen Test. Getestet wird das Verhalten, nicht der Aufbau.
- Der Name ist ein deutscher Satz, der die Regel nennt: `'heute zählt nur, was noch kommt'`.
- Immer dabei: Normalfall, beide Seiten jeder Schwelle, fehlende Werte (`null`), Mitternacht, andere Zeitzone.
- Die Uhrzeit ist fest: `t.mock.method(Date, 'now', () => at('2026-07-01T14:20'))` oder das Argument `nowMs`.
- Vorhersagen baut `forecast()` aus `tests/helpers/weather.js`. `during()` setzt Werte an das Ende der Stunde wie der Dienst.
- Kein Internet, keine Zufallswerte, keine Abhängigkeit von der Reihenfolge.

### Browser (`tests/e2e/`)

- Alle Dienste antworten mit festen Werten aus `services.py`. Der Zeitpunkt ist immer Dienstag, 24. November 2026, 13:20 Uhr.
- Bedient wird wie von Menschen: sichtbare Knöpfe antippen, sichtbaren Text prüfen.
- Auf Zustände warten (`app.wait`, `app.reach`) oder bis die Seite ruht (`app.settle`), nicht auf Zeit. `app.pause` nur, wo es um eine Dauer geht.
- Jede Suite prüft auch: keine Fehler im Protokoll, keine gesperrten Adressen, keine zu genauen Standorte.
- Jede Suite läuft immer in beiden Techniken, auch in der CI. Ein grüner Lauf nur in Chrome sagt nichts über iPhone, iPad und Mac.
- Jeder Zustand eines Bedienteils zählt: Erscheint beim Bedienen ein Knopf oder ändert sich ein Text, gehört dieser Zustand in `visual_matrix.py`.
- Kein Browser-Test fragt das Internet. Ob die festen Antworten noch stimmen, prüft jeden Montag `check-services.mjs`. Ein neuer Dienst bekommt dort eine kleine Prüfung.
- Eine neue Regel in `layout.js` zuerst an einem absichtlich eingebauten Fehler erproben.

### Geräte

`visual_matrix.py` prüft 23 Geräte und Lagen, Apple-Geräte in der Technik von Safari, Android und Windows in der von Chrome, dunkel mit normaler und hell mit größter Schrift. Ein grüner Lauf ersetzt nicht den Blick auf die Bilder (`BW_SHOTS=<Ordner>`).

| Zielgerät | Größe |
| --- | --- |
| iPhone | 402 × 874 |
| iPhone Duo außen | 466 × 678 |
| iPhone Duo innen | 890 × 626 und 626 × 890 |
| iPad | 1032 × 1376 |
| Mac | Fenster ab 1180 × 800 |
| kleinster Fall | 320 × 568 |

### Umgang mit roten Tests

- Zuerst die Ursache finden. Eine Prüfung wird nie gelockert oder gelöscht, nur damit sie grün wird.
- Wackelt ein Test, wird er repariert, nicht wiederholt, bis er zufällig besteht.
- Was nicht geprüft werden konnte, wird bei der Übergabe genannt.

---

## 24. Git, Versionen und Veröffentlichung

- Committet und gepusht wird nur auf ausdrückliche Anweisung.
- `push pwa` und `push ios` sind zwei verschiedene Vorgänge mit eigenen Regeln in [AGENTS.md](AGENTS.md). Sagt jemand nur „push“, wird nachgefragt. Der Remote `gitlab` wird nie wieder angelegt.
- Ein Commit enthält eine abgeschlossene Sache samt Tests und Doku.
- Commit-Nachrichten auf Englisch nach Conventional Commits, bei neuer Version mit Nummer:

```text
feat: pollen alarm for web and iOS (v0.69.0)
fix(relay): device deletion no longer fails on D1's 50-byte LIKE limit
```

- Übliche Anfänge: `feat`, `fix`, `chore`, `ci`, `docs`, `refactor`, `test`.
- Nie committen: `node_modules/`, `dist-web/`, `dist-ios/`, Bildschirmfotos, `.env`, Schlüssel.

**Versionen**

- Bis zum Start im App Store immer `0.x.x`, danach `1.0.0`.
- Die Nummer steht nur in `package.json`. `npm run sync:version` überträgt sie nach `version.json` und `index.html`.
- Mittlere Stelle für neue Funktionen, letzte Stelle für Korrekturen.
- Die Version der iOS-App und die Build-Nummer setzt `sync-from-core.sh`.

---

## 25. Bibliotheken, Lizenzen und Quellen

- Neue Bibliotheken sind die Ausnahme. Erst prüfen, ob es in unter etwa 100 Zeilen selbst geht.
- Eine Bibliothek muss gepflegt sein, Safari 16 unterstützen, ohne `eval` laufen und eine passende Lizenz haben (MIT, BSD, ISC, Apache 2.0). GPL und AGPL sind ausgeschlossen.
- Einzige Ausnahme: `services/rain-map/om-reader/` steht unter GPL 2.0, weil die Bibliothek `omfiles` das verlangt. Es läuft nur im Ablauf auf GitHub, als eigener Prozess, und gibt nur Zahlen weiter. Nichts daraus kommt in die App, in `vendor/` oder in anderen Code. Weitere Ausnahmen entscheidet der Projektinhaber.
- Was ausgeliefert wird, liegt mit Lizenztext in `vendor/` und steht in `vendor/LICENSES.txt`. Dateien darin werden nicht verändert.
- Datenquellen, Karten, Bilder und Touren brauchen eine Erlaubnis für den geplanten Zweck. „Kostenlos“ heißt oft nur „nicht kommerziell“. Das gilt etwa für den freien Zugang von Open-Meteo und muss geklärt sein, bevor die App Geld kostet.
- Jede Quelle steht in `data/sources.js` mit dem Wortlaut, den der Anbieter verlangt. Die Namensnennung auf den Karten bleibt immer sichtbar.
- Code aus dem Netz oder von einer KI wird nur übernommen, wenn seine Herkunft geklärt und er verstanden ist.

---

## 26. Checklisten

### Vor jedem Commit

- [ ] `npm run verify` ist grün, Stylelint zeigt nicht mehr als die fünf bekannten Warnungen
- [ ] Die passende Browser-Suite ist grün
- [ ] Neue Regeln und behobene Fehler haben einen Test
- [ ] Fehlende Werte zeigen „–“
- [ ] Änderungen an der Anzeige sind geprüft: Dunkel, Hell, größte Schrift, 320 px, quer
- [ ] Mit Tastatur bedienbar, Tippflächen mindestens 44 px
- [ ] Nichts Unbenutztes, kein `console.log`, kein `TODO`
- [ ] README, Datenschutz und diese Datei passen noch

### Neuer Server oder neue Datenquelle

- [ ] Lizenz erlaubt den Einsatz
- [ ] `connect-src` oder `img-src` in der Sicherheitsregel von `index.html`
- [ ] `privacy.html` nennt den Server als `<code>server.example</code>` mit Zweck
- [ ] `data/sources.js` mit Namensnennung und Lizenz
- [ ] Abruf über `resilientFetch`, Koordinaten gerundet, Antwort geprüft
- [ ] Feste Antwort in `tests/e2e/services.py`, Test für Ausfall und fehlende Werte

### Neue Einstellung

- [ ] Schlüssel mit `best_weather_`, geprüfter Startwert
- [ ] Wirkt und speichert sofort
- [ ] Wird von „Alle App-Daten löschen“ entfernt und in iOS gesichert
- [ ] Beschriftung sagt, was sie bewirkt
- [ ] Test in `test_settings.py`

### Neue Karte oder Ansicht

- [ ] Platz in `index.html`, eigene Datei in `features/`
- [ ] `render…` ohne Eingaben, `setup…` einmal in `app.js`
- [ ] Rechnung in `core/` oder `engines/` mit Test
- [ ] Ohne Daten, mit alten Daten und ohne Netz geprüft
- [ ] Quelle und Uhrzeit stehen dabei
- [ ] In der Geräte-Matrix ohne Befund

### Geänderte Wetterregel

- [ ] Nur an der zentralen Stelle geändert
- [ ] Schwelle begründet und auf beiden Seiten getestet
- [ ] `npm run check:accuracy` ist grün
- [ ] Übersicht, Karte, Tour, Widget und Mitteilung sagen dasselbe
- [ ] Hinweis, dass das Relay neu veröffentlicht werden muss, falls es betroffen ist

### Vor `push ios`

- [ ] `Wetter_App` ist sauber committet
- [ ] `python3 tests/e2e/visual_matrix.py` ist grün und die Bilder sind angesehen
- [ ] `./scripts/sync-from-core.sh` ist ohne Fehler gelaufen
- [ ] Quell-Commit, geänderte Dateien und Ergebnis von `verify-bundle.mjs` sind gezeigt
- [ ] Der Push ist ausdrücklich bestätigt
