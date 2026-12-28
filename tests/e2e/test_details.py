"""Wetter Details: Landansicht, Bergansicht, Lawinenbericht, Schnee, Notruf und der Vergleich mit Messungen"""

import re

from app import DESKTOP, Services, main
from services import DAVOS, KUEHTAI, ZUGSPITZE

FORECASTS = "api.open-meteo.com/v1/forecast"


def facts(app, card):
    """Beschriftungen und Werte einer Karte."""
    return app.js("(s) => Object.fromEntries([...document.querySelectorAll(s + ' .fact-grid > div')].map((e) => ['dt', 'dd'].map((tag) => e.querySelector(tag).innerText.replace(/\\s+/g, ' ').trim())))", card)


def test_land(t):
    services = Services()
    services.pollen = {"alder": {0: 5, 1: 80, 2: 250}, "birch": {0: 0}}
    app = t.open(services=services)
    app.tab("tab-mountain")
    app.wait("() => document.querySelector('#land-rain-body dt')")
    t.section("Landansicht")
    rain = facts(app, "#land-rain-body")
    t.equal([rain["Nächste 24 Stunden"], rain["Nächste 7 Tage"], rain["Letzte 24 Stunden"]], ["2,0 mm", "12 mm", "0 mm"], "Regenmengen: 2,0 mm heute, 4,0 mm morgen, 6,0 mm Freitag")
    t.equal(rain["Wasserbilanz, nächste 7 Tage"], "+7 mm", "Wasserbilanz: Regen minus Verdunstung")
    t.check(app.visible("#land-rain-chart .chart-marks"), "Regendiagramm")
    app.js("() => document.querySelector('#land-rain-chart').closest('section').querySelector('summary').click()")
    t.check(app.visible("#land-rain-chart table"), "derselbe Verlauf als Tabelle")

    windows = "() => [...document.querySelectorAll('#land-dry-list > *')].map((e) => e.innerText.split('\\n')[0].replace(/\\s+/g, ' ').trim())"
    t.equal(app.js(windows)[0], "Heute 17 Uhr bis morgen 14 Uhr", "erste trockene Zeit beginnt nach dem Regen und endet vor dem Gewitter")
    app.click("#land-dry-choices [data-hours='24']")
    t.equal(app.js(windows)[0], "Morgen 15 Uhr bis Fr 6 Uhr", "mindestens 24 Stunden trocken")
    t.equal(app.text("#land-calm-list > *"), "Heute 13 bis 15 Uhr", "windarm und trocken")
    soil = facts(app, "#land-soil-body")
    t.equal([soil["Oberfläche"], soil["In 6 cm Tiefe"], soil["Bodenfeuchte"]], ["8 °C", "5 °C", "31 %"], "Boden")
    t.check("5,0 mm verdunsten" in app.text("#land-rain-body"), "Verdunstung")

    air = app.text("#air-quality-card")
    t.check("Luft: Ordentlich" in air and "PM2,5 8 µg/m³" in air, "Luftqualität", air[:200])
    t.check("Erle" in air and "Birke" not in air, "Pollen: nur was fliegt", air[200:600])
    app.click("#land-view-panel ~ * [data-toggle-view], [data-toggle-view]:visible")
    app.wait("() => !document.getElementById('mountain-view-panel').hidden")
    t.check(app.visible("#altitude-card"), "„Bergansicht für diesen Ort“")
    app.all("[data-toggle-view]:visible").first.click()
    app.wait("() => document.getElementById('mountain-view-panel').hidden")
    t.check(app.visible("#land-rain-body"), "und zurück")
    app.click("[data-mountain='Zugspitze']")
    app.wait("() => document.getElementById('hero-location-name').textContent === 'Zugspitze' && window.state.weatherData && !document.getElementById('avalanche-danger-card').hidden")
    t.check(app.visible("#summit-card"), "Knopf „Zugspitze“ öffnet die Bergansicht")
    t.close(app)


def test_mountain(t):
    app = t.open()
    app.load(ZUGSPITZE)
    app.pause(500)
    t.section("Bergansicht")
    t.equal(app.text("#hha-badge"), "Amtliche Lawinenwarnstufe 3", "Übersicht nennt die Lawinenstufe")
    now = app.text("#hero-current-temp")
    app.click("#hha-action-btn")
    app.wait("() => document.getElementById('tab-mountain').classList.contains('active')")
    app.pause(900)
    top = app.js("() => document.getElementById('avalanche-danger-card').getBoundingClientRect().top")
    t.check(-2 <= top < 400, "Knopf führt zum Lawinenbericht", top)

    summit = facts(app, "#summit-card")
    pill = app.text("#altitude-hours .hour-pill")
    table = app.text("#altitude-levels tr.is-place strong")
    t.equal([summit["Temperatur"], pill, table], [f"{now} °C", f"Jetzt {now}°", f"{now} °C"], "eine Temperatur für jetzt: Übersicht, Gipfel, Höhenstufen")
    t.equal([app.text("#gc-gauge-pressure-sub") != "", app.text("#gc-gauge-wind")], [True, "12 km/h"], "Anzeigen für Druck und Wind")
    t.equal(summit["Nullgradgrenze"], "1.990 m", "Nullgradgrenze")
    t.check("50 km/h" in app.text("#summit-card"), "Hinweis auf stärkeren Wind in freier Luft", app.text("#summit-card")[:300])

    pills = app.all("#altitude-hours .hour-pill")
    t.equal([pills.nth(i).inner_text().split("\n")[0].replace("\u00a0", " ").strip() for i in range(3)], ["Jetzt", "14 Uhr", "15 Uhr"], "Stunden ab jetzt")
    pills.nth(2).click()
    t.equal([app.text("#altitude-time"), pills.nth(2).get_attribute("aria-pressed")], ["15 Uhr", "true"], "Stunde gewählt")
    rows = app.js("() => [...document.querySelectorAll('#altitude-levels tbody tr')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")
    head = app.text("#altitude-levels thead")
    snow_line = next((i for i, r in enumerate(rows) if r.startswith("Schneefallgrenze")), -1)
    t.check("(1,2 mm)" in head and snow_line > 0, "Regenmenge und Schneefallgrenze dieser Stunde", [head, rows])
    above = [r for r in rows[:snow_line] if not r.startswith("Nullgrad")]
    below = rows[snow_line + 1:]
    t.check(all("Schnee" in r for r in above) and all("Regen" in r or "Schneeregen" in r for r in below), "darüber Schnee, darunter Regen", rows)
    app.click("#altitude-chart-tabs [data-chart='wind']")
    t.check("km/h" in app.text("#altitude-chart"), "Verlauf „Wind am Gipfel“")

    t.section("Hang")
    asked = len([u for u in app.services.requests if FORECASTS in u])
    before = facts(app, "#slope-card")
    app.click("#slope-choices [data-slope='north']")
    after = facts(app, "#slope-card")
    t.check(before["Direkte Sonne"] != "keine" and after["Direkte Sonne"] == "keine", "steiler Nordhang bekommt im November keine Sonne", [before, after])
    t.equal(after["Lage zum Wind"], "Lee", "bei Südwestwind liegt der Nordhang im Lee")
    t.equal(len([u for u in app.services.requests if FORECASTS in u]), asked, "ohne neue Abfrage der Vorhersage")

    t.section("Lawinen und Schnee")
    report = app.text("#avalanche-danger-card")
    t.check("3 Erheblich" in report and "LWD Bayern" in report, "Bericht des bayerischen Warndienstes", report[:200])
    t.check("Triebschnee Nord, Nordost, Nordwest · über 2.000 m" in report, "Problem mit Richtung und Höhe")
    t.check("gültig bis Mi, 25.11., 10:20 Uhr, abgerufen Di, 24.11., 13:20 Uhr" in report, "Gültigkeit und Abruf", report[-260:])
    snow = app.text("#snow-card")
    t.check("95 cm Zugspitzplatt, 2.600 m, 1 km entfernt" in snow, "gemessene Schneehöhe der nächsten Station", snow[:200])
    cams = app.js("() => [...document.querySelectorAll('#mountain-webcams-list a')].map((a) => [new URL(a.href).hostname, a.rel])")
    t.check(cams and all(host == "www.foto-webcam.eu" and "noopener" in rel for host, rel in cams), "Webcams öffnen bei foto-webcam.eu", cams)
    t.check(app.js("() => !document.getElementById('mbn-dot-mountain').hidden"), "Punkt am Reiter ab Stufe 3")
    t.close(app)

    for place, agency in ((KUEHTAI, "Tirol"), (DAVOS, "SLF")):
        app = t.open()
        app.load(place)
        app.tab("tab-mountain")
        app.wait("() => !document.getElementById('avalanche-danger-card').hidden")
        report = app.text("#avalanche-danger-card")
        t.check("3 Erheblich" in report and agency in report, f"{place['name']}: Bericht von {agency}", report[-300:])
        t.close(app)

    services = Services()
    services.down = {"avalanche.report", "static.avalanche.report"}
    app = t.open(services=services)
    app.allowed_logs = [r"status of 503"]
    app.load(KUEHTAI)
    app.tab("tab-mountain")
    app.wait("() => !document.getElementById('avalanche-danger-card').hidden && document.getElementById('avalanche-body').innerText.length > 40")
    report = app.text("#avalanche-danger-card")
    t.check("Die App schätzt keine Gefahrenstufe" in report and "Erheblich" not in report, "Ausfall: keine geschätzte Stufe, sondern der Weg zum Dienst", report)
    t.close(app)


def test_emergency(t):
    app = t.open(permissions=["geolocation"], geolocation={"latitude": 47.55498, "longitude": 10.32004, "accuracy": 12})
    app.load(ZUGSPITZE)
    app.tab("tab-mountain")
    t.section("Notruf")
    app.click("[data-open-emergency]:visible")
    app.wait("() => !document.getElementById('emergency-share').disabled")
    t.equal(app.text("#emergency-coords"), "47,55498° N, 10,32004° O", "genauer eigener Standort, nicht der Berg")
    t.check(re.fullmatch(r"auf etwa 12 m genau, bestimmt um \d\d:\d\d:\d\d Uhr", app.text("#emergency-detail")), "Genauigkeit und Uhrzeit", app.text("#emergency-detail"))
    t.equal(app.js("() => [...document.querySelectorAll('.emergency-number')].map((a) => a.getAttribute('href'))"), ["tel:112", "tel:140", "tel:1414"], "Notrufnummern")
    app.press("Escape")
    t.check(not app.visible("#emergency-modal"), "Escape schließt das Fenster")
    t.close(app)

    app = t.open()
    app.load(ZUGSPITZE)
    app.tab("tab-mountain")
    app.click("[data-open-emergency]:visible")
    app.wait("() => document.getElementById('emergency-detail').textContent.startsWith('Wähle 112')")
    t.check(app.text("#emergency-coords") == "Standort unbekannt" and app.js("() => document.getElementById('emergency-share').disabled"), "ohne Ortung: kein falscher Standort")
    t.close(app)


def test_comparison(t):
    app = t.open(DESKTOP)
    t.section("Vorhersage und Messung")
    app.click("#expert-mode-toggle-btn")
    text = app.text("#verification-dashboard-section")
    t.check("Kempten" in text and "8,1 °C" in text and "Deutscher Wetterdienst" in text, "Messwert neben der Vorhersage", text[:400])
    app.click(".vcb-btn[data-condition='rain']")
    t.check("Deine Meldung um 13:20 Uhr: Regen. Die Vorhersage sagte dagegen" in app.text("#verification-dashboard-section"), "eigene Beobachtung wird verglichen", app.text("#verification-dashboard-section")[-260:])
    app.reload()
    t.check(app.visible("#expert-details-container"), "Bereich bleibt nach dem Neustart aufgeklappt")
    t.equal(app.all(".vcb-btn.is-selected").get_attribute("data-condition"), "rain", "Meldung bleibt auf dem Gerät")
    app.click("#vfy-observation-reset")
    t.equal(app.all(".vcb-btn.is-selected").count(), 0, "und lässt sich löschen")
    t.close(app)


def run(t):
    test_land(t)
    test_mountain(t)
    test_emergency(t)
    test_comparison(t)


main("Wetter Details", run)
