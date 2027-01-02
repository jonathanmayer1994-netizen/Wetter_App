"""Wetterkarte: woher das Bild stammt, Ersatz bei Ausfällen, ruhiges Bild beim Abspielen"""

import json

from app import DESKTOP, PHONE, main
from map_tools import TIME, open_map, go_to, choose, box, rain_picture, places, tap, asked_open_meteo
from services import RAIN_MAP, Services


def test_steady_picture(t):
    for size in (PHONE, DESKTOP, (1032, 1376), (890, 626)):
        app = t.open(size)
        open_map(app)
        t.section(f"Ruhige Karte bei {size[0]} × {size[1]}")
        before = places(app)
        app.click("#map-legend-toggle-btn")
        app.pause(400)
        t.equal(places(app), before, "die Legende verschiebt beim Öffnen und Schließen nichts")
        if size not in (PHONE, DESKTOP):
            t.close(app)
            continue
        slider = box(app, "#radar-time-slider")
        y = slider["top"] + slider["height"] / 2
        for clock, name in (("2026-11-24T15:05", "Radar-Vorhersage"), ("2026-11-24T16:30", "Vorhersage"), ("2026-11-25T14:30", "Gewitter morgen")):
            go_to(app, clock)
            share = app.js("() => { const s = document.getElementById('radar-time-slider'); return (s.value - s.min) / (s.max - s.min); }")
            app.page.mouse.move(slider["left"] + slider["width"] * share - 25, y)
            app.page.mouse.down()
            app.page.mouse.move(slider["left"] + slider["width"] * share, y, steps=4)
            app.pause(500)
            dragging, time = rain_picture(app), app.text(f"#{TIME}")
            app.page.mouse.up()
            app.pause(700)
            t.check(dragging[1] > 1000, f"{name}: beim Ziehen ist Regen zu sehen", [time, dragging])
            t.equal([app.text(f"#{TIME}"), rain_picture(app)], [time, dragging], "  nach dem Loslassen dasselbe Bild")
        t.close(app)


def test_fine_forecast(t):
    services = Services()
    services.rain_chance = 60
    app = t.open(PHONE, services=services)
    open_map(app)
    t.section("Vorhersage aus der Regenkarte")
    files = lambda: [url for url in app.services.requests if RAIN_MAP in url and url.endswith(".bin") and "/values-" not in url and "/air/" not in url]  # noqa: E731
    app.pause(800)
    first = len(files())
    t.check(1 <= first <= 24, "beim Öffnen nur die nächsten Stunden", first)
    tap(app)
    go_to(app, "2026-11-25T14:30")
    app.pause(1200)
    parts = files()
    asked = [url for url in app.services.requests if "nwp-v2-1h-1km" in url or ("maps.dwd.de" in url and "Probabilities" not in url)]
    t.equal(asked, [], "die stündlichen Raster werden nicht geladen")
    t.check(len(parts) == len(set(parts)) and first < len(parts) <= 60, "wer vorausblickt, bekommt den Rest, jede Datei einmal", len(parts))
    t.check({url.split("/")[-2][:3] + url.split("/")[-1][0] for url in parts} == {"ruc0", "ruc4", "d2-4"}, "nichts für trockene und vergangene Stunden", parts)
    t.equal(len([url for url in app.services.requests if url.endswith("latest.json")]), 1, "das Verzeichnis einmal")
    t.check("DWD" in app.text("#ms-map-attribution") and "GeoSphere" not in app.text("#ms-map-attribution"), "nur der DWD genannt", app.text("#ms-map-attribution"))
    # Bis kurz vor 18 Uhr zählt das letzte Radarbild (1,2 mm/h) noch mit
    card = "#map-point-weather-card"
    for clock, rain in (("2026-11-24T15:30", "1,2 mm/h"), ("2026-11-24T17:45", "0,0 mm/h"), ("2026-11-25T14:30", "3,8 mm/h"), ("2026-11-25T15:30", "0,0 mm/h")):
        go_to(app, clock)
        # Auf langsamen Rechnern steht kurz ein Zwischenwert da, solange noch geladen wird
        app.until(f"() => document.getElementById('mpw-rain-val').textContent.replace('\\u00a0', ' ') === {rain!r}")
        t.equal(app.text("#mpw-rain-val"), rain, f"{clock[8:].replace('T', '., ')} Uhr am angetippten Punkt")
        t.check("2-km-Raster" in app.text(card), "  aus dem Raster von ICON-D2", app.text(card))
    app.pause(800)
    t.equal(len(files()), len(parts), "die Zeitleiste fragt nichts nach")

    t.section("Wie sicher der Regen ist")
    for clock, runs, is_vague in (("2026-11-24T17:45", 0, False), ("2026-11-25T14:30", 12, True), ("2026-11-25T18:30", 0, False)):
        go_to(app, clock)
        app.until(f"() => document.getElementById('mpw-source-val').textContent.includes('In {runs} von 20')")
        text = app.text("#mpw-source-val")
        t.check(f"In {runs} von 20 Modellläufen" in text, f"{runs} von 20 Läufen zeigen Regen", text)
        t.equal("noch offen" in text, is_vague, "  Hinweis auf die offene Lage nur, wenn sich die Läufe nicht einig sind")
    t.close(app)


def test_own_values(t):
    app = t.open(PHONE)
    open_map(app)
    t.section("Kartenwerte aus eigenen Dateien")
    files = lambda: [url.split("/values-")[1] for url in app.services.requests if "/values-" in url]  # noqa: E731
    app.pause(600)
    first = files()
    t.check(1 <= len(first) <= 24 and {name.split("-")[0] for name in first} == {"d2"}, "beim Öffnen nur wenige Dateien von ICON-D2", first)
    tap(app)
    temps = {}
    for overlay in ("temp", "wind", "clouds", "pressure", "lightning"):
        choose(app, "overlay", overlay)
        for clock in ("2026-11-24T15:30", "2026-11-25T14:30", "2026-11-26T09:00"):
            go_to(app, clock)
            app.pause(500)
            temps[clock] = app.text("#mpw-temp-val")
        t.check("DWD" in app.text("#ms-map-attribution") and "Open-Meteo" in app.text("#ms-map-attribution"), f"{app.text('#mlp-text')}: Quellen genannt", app.text("#ms-map-attribution"))
    t.check(len(set(temps.values())) == 3, "jede Zeit hat ihre eigene Temperatur", temps)
    t.equal(asked_open_meteo(app), [], "kein einziger Abruf bei Open-Meteo für die Karte")
    names = files()
    t.check(len(names) == len(set(names)), "jede Datei nur einmal", len(names))
    t.equal(len([url for url in app.services.requests if url.endswith("latest.json")]), 1, "das Verzeichnis einmal")
    app.js("() => window.state.map.instance.setZoom(4)")
    app.pause(1500)
    t.check(any(name.startswith("eu") for name in files()), "beim Herauszoomen kommt ICON-EU dazu")
    t.close(app)

    services = Services()
    services.down.add(RAIN_MAP)
    app = t.open(PHONE, services=services)
    app.allowed_logs = [r"status of 503"]
    open_map(app)
    tap(app)
    for clock, temp in temps.items():
        go_to(app, clock)
        app.pause(500)
        t.equal(app.text("#mpw-temp-val"), temp, f"ohne die Dateien nennt Open-Meteo dieselbe Temperatur, {clock[8:].replace('T', '., ')} Uhr")
    t.check(1 <= len(asked_open_meteo(app)) <= 3, "  mit wenigen Abrufen", len(asked_open_meteo(app)))
    t.close(app)


def test_without_rain_map(t):
    t.section("Ersatz: Vorhersage aus den stündlichen Rastern")
    services = Services()
    services.down.add(RAIN_MAP)
    app = t.open(PHONE, services=services)
    app.allowed_logs = [r"status of 503"]
    open_map(app)
    asked = lambda: [url for url in app.services.requests if "nwp-v2-1h-1km" in url]  # noqa: E731
    app.until("() => document.getElementById('ms-map-attribution').textContent.includes('GeoSphere Austria')")
    t.check("GeoSphere Austria" in app.text("#ms-map-attribution") and "© DWD" in app.text("#ms-map-attribution"), "beide Quellen genannt", app.text("#ms-map-attribution"))
    tap(app)
    app.pause(1200)
    loaded = len(asked())
    t.check(1 <= loaded <= 2, "alle Stunden mit höchstens zwei Abrufen", asked())
    # Eine Stundensumme gilt für die Mitte ihrer Stunde, zur vollen Stunde liegt der Wert zwischen beiden
    for clock, rain in (("2026-11-24T15:30", "1,2 mm/h"), ("2026-11-24T18:30", "0,0 mm/h"), ("2026-11-25T14:00", "2,0 mm/h"), ("2026-11-25T14:30", "4,0 mm/h"),
                        ("2026-11-25T15:30", "0,0 mm/h")):
        go_to(app, clock)
        # Auf langsamen Rechnern steht kurz ein Zwischenwert da, solange noch geladen wird
        app.until(f"() => document.getElementById('mpw-rain-val').textContent.replace('\\u00a0', ' ') === {rain!r}")
        t.equal(app.text("#mpw-rain-val"), rain, f"{clock[8:].replace('T', '., ')} Uhr am angetippten Punkt")
        t.check("1-km-Raster" in app.text("#map-point-weather-card"), "  aus dem feinen Raster", app.text("#map-point-weather-card"))
    app.pause(800)
    t.equal(len(asked()), loaded, "die Zeitleiste fragt nichts nach")
    end = app.js("() => (window.state.map.unifiedRadarFrames.at(-1).timestampMs - Date.now()) / 3600000")
    t.check(end > 47, "die Leiste reicht 48 Stunden weit", end)
    t.close(app)

    dwd = [url for url in app.services.requests if "maps.dwd.de" in url]
    t.check(len(dwd) == len(set(dwd)) and len(dwd) <= 130, "jede Datei des DWD höchstens einmal", len(dwd))


def test_failures(t):
    t.section("Ausfälle")
    geosphere, dwd = "dataset.api.hub.geosphere.at", "maps.dwd.de"
    failures = (
        ({RAIN_MAP, geosphere}, "2-km-Raster", "4,0", "ohne die Regenkarte und das 1-km-Modell zählt das Ensemble"),
        ({RAIN_MAP, dwd}, "1-km-Raster", "4,0", "ohne die Regenkarte und den DWD zählt das 1-km-Modell"),
        ({RAIN_MAP, geosphere, dwd}, "Zwischen den Modellpunkten", "4,0", "fallen alle aus, gilt das Modellgitter"),
        ({geosphere, dwd}, "2-km-Raster", "3,8", "die Regenkarte braucht die anderen nicht"),
    )
    for down, source, rain, name in failures:
        services = Services()
        services.down.update(down)
        app = t.open(PHONE, services=services)
        app.allowed_logs = [r"status of 503"]
        open_map(app)
        tap(app)
        go_to(app, "2026-11-25T14:30")
        app.until(f"() => document.getElementById('map-point-weather-card').textContent.includes({json.dumps(source)})")
        t.check(source in app.text("#map-point-weather-card"), name, app.text("#map-point-weather-card"))
        t.equal(app.text("#mpw-rain-val"), f"{rain} mm/h", "  mit derselben Menge")
        t.equal(app.text("#radar-mode-chip"), "Wettermodell", "  und die Leiste meldet kein Laden mehr")
        t.close(app)


def test_no_selection(t):
    app = t.open(DESKTOP)
    open_map(app)
    t.section("Ziehen mit der Maus markiert nichts")
    selected = "() => String(window.getSelection())"

    def drag(start, end):
        app.page.mouse.move(*start)
        app.page.mouse.down()
        app.page.mouse.move(*end, steps=8)
        app.page.mouse.up()
        return app.js(selected)

    slider, ticks = box(app, "#radar-time-slider"), box(app, "#ms-axis-ticks")
    y = slider["top"] + slider["height"] / 2
    t.equal(drag((slider["left"] + 60, y), (slider["right"] - 60, ticks["top"] - 40)), "", "am Zeitregler, auch wenn die Maus nach oben gerät")
    head = box(app, ".map-dock")
    t.equal(drag((head["left"] + 16, head["top"] + 16), (head["right"] - 16, head["bottom"] - 8)), "", "quer über die Zeitleiste")
    for tab in ("tab-overview", "tab-mountain", "tab-sports", "tab-settings"):
        app.tab(tab)
        app.pause(300)
        t.equal(drag((300, 150), (1200, 850)), "", f"quer über {tab}")
        free = app.js("""() => [...document.querySelectorAll('body *')].filter((e) => !e.matches('input, textarea, select, option') && !e.closest('svg')
          && ![getComputedStyle(e).userSelect, getComputedStyle(e).webkitUserSelect].includes('none')).map((e) => e.id || e.className || e.tagName).slice(0, 5)""")
        t.equal(free, [], "  kein Text ist markierbar")
    app.page.fill("#location-search-input", "Kempten")
    app.page.locator("#location-search-input").press("ControlOrMeta+a")
    t.equal(app.js("() => { const e = document.getElementById('location-search-input'); return e.selectionEnd - e.selectionStart; }"), 7, "in Eingabefeldern bleibt es möglich")
    t.close(app)


def run(t):
    test_steady_picture(t)
    test_fine_forecast(t)
    test_own_values(t)
    test_without_rain_map(t)
    test_failures(t)
    test_no_selection(t)


main("Karte: Werte", run)
