"""Wetterkarte: Vollbild, Ebenen, Grundkarten, Zeitleiste, Punkte antippen, Tasten"""

import json

from app import DESKTOP, PHONE, main
from services import RAIN_MAP, Services

TIME = "radar-time-display"


def open_map(app, hours=48):
    """Öffnet die Karte; die meisten Prüfungen brauchen den längsten Zeitraum, voreingestellt sind 3 Stunden."""
    app.tab("tab-map")
    app.wait("() => window.state.map.unifiedRadarFrames.length > 10 && document.querySelector('#interactive-map canvas')")
    if hours != 3:
        choose_range(app, hours)
    app.pause(500)


def choose_range(app, hours):
    app.click(f"#map-ranges [data-range-hours='{hours}']")
    app.pause(150)


def go_to(app, clock):
    """Stellt die Zeitleiste auf eine Uhrzeit, z. B. 2026-11-24T15:00."""
    app.js("""(clock) => {
      const at = Date.parse(clock + ':00+01:00');
      const times = window.state.map.unifiedRadarFrames.map((f) => f.timestampMs);
      const slider = document.getElementById('radar-time-slider');
      slider.value = (at - times[0]) / 60000;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }""", clock)
    app.pause(250)


def choose(app, kind, name):
    """Wählt eine Ebene oder Grundkarte im Fenster „Karte wählen“."""
    app.click("#map-layer-pill")
    app.click(f".map-{kind}-btn[data-{kind}='{name}']")
    app.pause(350)
    if app.visible("#map-layer-drawer"):
        app.click("#map-layer-close-btn")
    app.pause(250)


def box(app, selector):
    return app.js("(s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }", selector)


def overlap(a, b):
    return min(a["right"], b["right"]) - max(a["left"], b["left"]) > 1 and min(a["bottom"], b["bottom"]) - max(a["top"], b["top"]) > 1


def small_buttons(app, area):
    return app.js("(area) => [...document.querySelectorAll(area + ' button')].filter((e) => e.checkVisibility()).map((e) => [e.id || e.className, e.getBoundingClientRect()])"
                  ".filter(([, r]) => r.width < 43.5 || r.height < 43.5).map(([name, r]) => `${name} ${Math.round(r.width)}×${Math.round(r.height)}`)", area)


def picture(app):
    """Prüfzahl des gezeichneten Wetters, um Änderungen zu erkennen."""
    return app.js("""() => [...document.querySelectorAll('#interactive-map canvas, #wind-flow-canvas')].map((c) => {
      const small = document.createElement('canvas');
      small.width = small.height = 24;
      small.getContext('2d').drawImage(c, 0, 0, 24, 24);
      return small.getContext('2d').getImageData(0, 0, 24, 24).data.reduce((a, v, i) => (a * 31 + v * (i % 7 + 1)) % 1000003, 7);
    }).join()""")


def rain_picture(app):
    """Prüfzahl aller Bildpunkte des Niederschlagsbilds."""
    return app.js("""() => {
      const c = document.getElementById('wind-flow-canvas');
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      let [hash, wet] = [7, 0];
      for (let i = 0; i < data.length; i++) { hash = (hash * 31 + data[i]) % 1000003; if (i % 4 === 3 && data[i]) wet++; }
      return [hash, wet];
    }""")


def places(app):
    """Lage aller Teile über der Karte außer der Legende."""
    return app.js("""() => Object.fromEntries([...document.querySelectorAll('.map-ui :is(.map-pick, .map-btn, .map-card, .map-dock)')]
      .filter((e) => e.checkVisibility() && !e.closest('#map-legend-card')).map((e) => { const r = e.getBoundingClientRect(); return [e.id || e.className, [r.left, r.top, r.width, r.height].map(Math.round)]; }))""")


def test_phone(t):
    app = t.open(PHONE)
    open_map(app)
    t.section("Vollbild auf dem iPhone")
    frame = box(app, "#fullscreen-map-wrapper")
    t.check(frame["left"] <= 0 and frame["top"] <= 0 and frame["width"] >= 402 and frame["height"] >= 874, "Karte füllt den Bildschirm", frame)
    t.check(not app.visible(".global-navbar") and not app.visible("#mobile-bottom-nav"), "Kopfzeile und Menü sind ausgeblendet")
    t.equal(small_buttons(app, "#fullscreen-map-wrapper"), [], "alle Knöpfe mindestens 44 Punkte groß")
    t.equal(app.text("#mlp-text"), "Regen und Schnee", "Ebene beim Öffnen")
    t.equal([app.text(f"#{TIME}"), app.text("#radar-mode-chip")], ["Heute, 13:20 Uhr", "Radarmessung"], "beginnt bei jetzt")
    app.all("#interactive-map").dblclick(position={"x": 200, "y": 400})
    app.pause(500)
    t.check(app.js("() => document.getElementById('fullscreen-map-wrapper').classList.contains('is-fullscreen')"), "Doppeltipp verlässt das Vollbild nicht")
    app.press("Escape")
    app.pause(150)
    if app.js("() => window.state.activeTab") == "tab-map":
        app.click("#map-mobile-close-btn")
    app.wait("() => document.getElementById('tab-overview').classList.contains('active')")
    t.check(app.visible("#mobile-bottom-nav"), "Schließen führt zum vorigen Reiter zurück")

    t.section("Ebenen")
    open_map(app)
    go_to(app, "2026-11-24T15:30")
    pictures = {}
    texts = {"precip": "Radar und Vorhersage", "wind": "In 10 m Höhe", "lightning": "Neigung laut Modell", "clouds": "Bedeckung in %",
             "temp": "An die Geländehöhe angepasst", "pressure": "Auf Meereshöhe", "pollen": "Belastung und Wind"}
    for overlay, text in texts.items():
        choose(app, "overlay", overlay)
        app.pause(500)
        pictures[overlay] = picture(app)
        t.equal(app.text("#map-overlay-subtitle"), text, app.text("#mlp-text"))
        t.equal(app.visible("#map-wind-compass-widget"), overlay == "wind", "  Kompass nur beim Wind")
        if overlay in ("wind", "temp"):
            t.equal(app.all(".map-value").count() > 0, overlay == "temp", "  Zahlen auf der Karte bei der Temperatur, nicht beim Wind")
        t.equal(app.visible("#map-pollen-filter-bar"), overlay == "pollen", "  Pollenauswahl nur beim Pollenflug")
        if overlay == "precip":
            t.check("© DWD (Radar via Bright Sky)" in app.text("#ms-map-attribution"), "  Radarquelle genannt")
        if overlay == "pollen":
            t.check("Copernicus CAMS" in app.text("#ms-map-attribution"), "  Pollenquelle genannt")
    t.check(len(set(pictures.values())) >= 6, "jede Ebene sieht anders aus", pictures)

    t.section("Grundkarten")
    credits = {"osm-standard": ("OpenStreetMap", "OpenMapTiles"), "osm-dark": ("OpenStreetMap", "OpenFreeMap")}
    t.equal(app.js("() => [...document.querySelectorAll('.map-base-btn b')].map((e) => e.textContent)"), ["Dunkel", "Hell"], "zwei Hintergründe zur Wahl")
    for base, names in credits.items():
        choose(app, "base", base)
        shown = app.text("#ms-map-attribution")
        t.check(all(name in shown for name in names), f"{base}: Urheber genannt", shown)
    choose(app, "base", "osm-standard")
    app.click("#map-mobile-close-btn")
    app.reload()
    open_map(app)
    t.equal(app.js("() => window.state.map.activeBase"), "osm-standard", "gewählte Grundkarte bleibt nach dem Neustart")
    t.close(app)
    for saved, theme, base in (("satellite", "dark", "osm-dark"), ("osm-outdoor", "light", "osm-standard")):
        app = t.open(PHONE, storage={"best_weather_map_base": json.dumps(saved), "best_weather_theme": theme})
        open_map(app)
        t.equal([app.js("() => window.state.map.activeBase"), app.all(".map-base-btn.active").count()], [base, 1], f"eine Karte, die es nicht mehr gibt ({saved}), weicht der zum Design passenden")
        t.close(app)


def test_timeline(t):
    app = t.open(PHONE)
    open_map(app)
    t.section("Zeitleiste")
    slider = box(app, "#radar-time-slider")
    t.check(slider["height"] >= 43.5, "Regler mindestens 44 Punkte hoch", slider)
    expected = {
        "2026-11-24T12:20": ("Heute, 12:20 Uhr", "Radarmessung", "0,0 mm/h"),
        "2026-11-24T15:05": ("Heute, 15:05 Uhr", "Radar-Vorhersage", "1,2 mm/h"),
        "2026-11-24T16:00": ("Heute, 16:00 Uhr", "Wettermodell", "0,8 mm/h"),
        "2026-11-25T14:00": ("Morgen, 14:00 Uhr", "Wettermodell", "4,0 mm/h"),
        "2026-11-26T09:00": ("Do, 26.11., 09:00 Uhr", "Wettermodell", "0,0 mm/h"),
    }
    app.click("#mpw-mobile-toggle-btn")
    for clock, (time, source, rain) in expected.items():
        go_to(app, clock)
        t.equal([app.text(f"#{TIME}"), app.text("#radar-mode-chip"), app.text("#mpw-rain-val")], [time, source, rain], f"{time}: {source}, {rain}")
    end = app.js("() => new Date(window.state.map.unifiedRadarFrames.at(-1).timestampMs + 3600000).toISOString().slice(0, 16)")
    t.check("2026-11-26T09:30" <= end <= "2026-11-26T10:00", "die Leiste endet mit der feinen Vorhersage", end)
    go_to(app, "2026-11-25T14:00")
    t.check("Gewitter" in app.text("#mpw-condition-label"), "Mittwoch 14 Uhr Gewitter", app.text("#mpw-condition-label"))

    go_to(app, "2026-11-24T13:20")
    y = slider["top"] + slider["height"] / 2
    app.page.mouse.move(slider["left"] + slider["width"] * 0.5, y)
    app.page.mouse.down()
    app.page.mouse.move(slider["left"] + slider["width"] * 0.6, y, steps=4)
    app.pause(150)
    t.check(app.visible("#radar-floating-scrubber-hud"), "Anzeige über dem Finger beim Ziehen")
    t.equal(app.text("#rfh-time-label") + " Uhr", app.text(f"#{TIME}"), "sie nennt dieselbe Zeit")
    for share in (0.0, 1.0):
        app.page.mouse.move(slider["left"] + slider["width"] * share, y, steps=4)
        app.pause(150)
        hud = box(app, "#radar-floating-scrubber-hud")
        t.check(hud["left"] >= 0 and hud["right"] <= 402, "  bleibt am Rand im Bild", hud)
    app.page.mouse.up()
    app.pause(400)
    t.check(not app.visible("#radar-floating-scrubber-hud"), "und verschwindet beim Loslassen")

    go_to(app, "2026-11-24T13:20")
    before = app.text(f"#{TIME}")
    app.click("#radar-play-btn")
    app.pause(1800)
    app.click("#radar-play-btn")
    after = app.text(f"#{TIME}")
    app.pause(500)
    t.check(before != after and app.text(f"#{TIME}") == after, "Abspielen und Anhalten", [before, after])

    t.section("Karten und Punktkarte")
    point, dock = box(app, "#map-point-weather-card"), box(app, "#radar-floating-controls")
    t.check(not overlap(point, dock), "Punktkarte und Zeitleiste überdecken sich nicht", [point, dock])
    app.click("#map-legend-toggle-btn")
    app.pause(200)
    legend = box(app, "#map-legend-card")
    t.check(app.visible("#map-legend-body") and legend["left"] >= 0 and legend["right"] <= 402 and not overlap(legend, dock), "Legende passt ins Bild", legend)
    button = box(app, "#map-legend-toggle-btn")
    t.check(legend["top"] >= button["bottom"] - 1 and legend["height"] <= 80, "sie ist eine flache Leiste direkt unter dem Info-Knopf", legend)
    t.equal(app.js("() => [...document.querySelectorAll('.map-legend-scale li')].map((e) => e.textContent)"), ["leicht bis 2,5", "mäßig bis 10", "stark bis 25", "sehr stark"], "vier Stufen für Regen")
    t.check(app.visible("#map-point-weather-card") and not overlap(box(app, "#map-point-weather-card"), legend), "die Punktkarte bleibt daneben sichtbar")
    app.click("#map-legend-toggle-btn")
    t.check(not app.visible("#map-legend-card"), "der Info-Knopf schließt sie wieder")
    app.click("#map-layer-pill")
    app.pause(300)
    sheet = box(app, "#map-layer-drawer")
    t.check(sheet["left"] >= 0 and sheet["right"] <= 402 and sheet["top"] >= 0 and sheet["bottom"] <= 875, "Fenster „Karte wählen“ passt ins Bild", sheet)
    app.press("Escape")
    app.pause(200)
    t.check(not app.visible("#map-layer-drawer") and app.js("() => window.state.activeTab") == "tab-map", "Escape schließt nur das Fenster")
    t.close(app)


def test_ranges(t):
    t.section("Zeitraum: 3, 12 oder 48 Stunden")
    app = t.open(PHONE)
    open_map(app, hours=3)
    files = lambda: {url for url in app.services.requests if RAIN_MAP in url and url.endswith(".bin") and "/air/" not in url}  # noqa: E731
    end = lambda: round(app.js("() => (window.state.map.unifiedRadarFrames.at(-1).timestampMs - Date.now()) / 3600000"))  # noqa: E731
    chosen = lambda: app.js("() => [...document.querySelectorAll('#map-ranges [aria-pressed=true]')].map((e) => e.dataset.rangeHours).join()")  # noqa: E731
    ticks = lambda: app.text("#ms-axis-ticks")  # noqa: E731
    t.equal([chosen(), end()], ["3", 3], "voreingestellt sind drei Stunden")
    t.equal(app.js("() => [...document.querySelectorAll('#map-ranges button')].filter((e) => e.checkVisibility()).length"), 3, "alle drei Zeiträume stehen zur Wahl")
    t.check("Jetzt" in ticks() and "+3 h" in ticks(), "Beschriftung bis +3 h", ticks())
    go_to(app, "2026-11-24T16:00")
    app.pause(900)
    short = len(files())
    choose_range(app, 48)
    t.equal(chosen(), "48", "umgeschaltet")
    t.equal(app.text(f"#{TIME}"), "Heute, 16:00 Uhr", "der gezeigte Zeitpunkt bleibt")
    app.pause(1500)
    t.check(len(files()) > short, "erst jetzt lädt die Karte die übrigen Stunden", [short, len(files())])
    go_to(app, "2026-11-25T14:00")
    choose_range(app, 12)
    t.check(end() == 12 and app.text("#map-relative") in ("", "Jetzt") and "13:2" in app.text(f"#{TIME}"), "liegt er nicht mehr im Zeitraum, zeigt die Karte jetzt", app.text(f"#{TIME}"))

    app.click("#radar-play-btn")
    app.pause(2500)
    app.click("#map-ranges [data-range-hours='3']")
    app.pause(300)
    t.check(app.js("() => window.state.map.radarPlaying"), "beim Umschalten läuft das Abspielen weiter")
    app.click("#radar-play-btn")
    app.reload()
    open_map(app, hours=3)
    choose_range(app, 12)
    app.reload()
    app.tab("tab-map")
    app.pause(600)
    t.equal(chosen(), "12", "die Wahl bleibt nach dem Neustart")
    t.close(app)


def test_radar_area(t):
    t.section("Radar nur für die Gegend der Karte")
    app = t.open(PHONE)
    asked = lambda: [url for url in app.services.requests if "/radar?format=compressed" in url]  # noqa: E731
    move = lambda lat, lon, zoom: (app.js("([lat, lon, zoom]) => window.state.map.instance.setView([lat, lon], zoom, { animate: false })", [lat, lon, zoom]), app.pause(1600))  # noqa: E731
    open_map(app, hours=3)
    app.pause(800)
    t.check(len(asked()) == 1 and "bbox=" in asked()[0], "ein Abruf mit Ausschnitt", asked())
    move(47.9, 10.5, 9)
    t.equal(len(asked()), 1, "etwas verschoben: kein neuer Abruf")
    move(52.5, 13.4, 9)
    t.check(len(asked()) == 2 and asked()[0] != asked()[1], "nach Berlin verschoben: neuer Ausschnitt", asked())
    t.equal(app.text("#radar-mode-chip"), "Radarmessung", "  und dort zeigt die Karte das Radar")
    move(40.4, -3.7, 9)
    t.equal([len(asked()), app.text("#radar-mode-chip")], [2, "Wettermodell"], "in Madrid misst kein Radar, also kein Abruf")
    move(50.5, 10.3, 5)
    t.check(len(asked()) == 3 and "bbox=" not in asked()[2], "weit herausgezoomt: das ganze Bild", asked()[2:])
    t.close(app)


def test_range_layout(t):
    t.section("Zeitraum-Auswahl hat Platz")
    for size in [(320, 568), (402, 874), (874, 402), (890, 626), (1180, 800), (1440, 900)]:
        app = t.open(size)
        open_map(app, hours=3)
        for state in ("in Ruhe", "beim Abspielen"):
            frame, track = box(app, "#map-ranges"), box(app, "#map-dock-body .map-track")
            buttons = app.js("() => [...document.querySelectorAll('#map-ranges button')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; })")
            t.check(all(left >= frame["left"] and right <= frame["right"] and right - left >= 44 for left, right in buttons), f"{size[0]} × {size[1]} {state}: alle drei Knöpfe liegen im Rahmen", [frame, buttons])
            t.check(not overlap(frame, track), "  und der Regler daneben", [frame, track])
            app.click("#radar-play-btn")
            app.pause(200)
        t.close(app)


def test_tempo(t):
    t.section("Tempo beim Abspielen")
    tempo = "#map-tempo-btn"
    for size in [(320, 568), (402, 874), (667, 375), (874, 402)]:
        # Größte Schrift wie in visual_matrix.py
        for font in (100, round(100 * min(1.6, size[0] / 300))):
            app = t.open(size)
            app.js("(font) => { document.documentElement.style.fontSize = `${font}%`; }", font)
            open_map(app, hours=3)
            name = f"{size[0]} × {size[1]}, Schrift {font} %"
            t.check(not app.visible(tempo), f"{name}: in Ruhe kein Tempo-Knopf")
            app.click("#radar-play-btn")
            app.pause(200)
            button, dock, track = box(app, tempo), box(app, "#radar-floating-controls"), box(app, "#map-dock-body .map-track")
            t.check(app.visible(tempo) and button["left"] >= dock["left"] and button["right"] <= dock["right"], "  beim Abspielen sichtbar und in der Leiste", [button, dock])
            t.check(min(button["right"] - button["left"], button["bottom"] - button["top"]) >= 44, "  groß genug für den Finger", button)
            t.check(dock["top"] >= 0 and dock["bottom"] <= size[1] and track["right"] - track["left"] >= 100 and not overlap(button, track), "  der Regler bleibt daneben bedienbar", [dock, track])
            ends = app.js("() => [...document.querySelectorAll('#ms-axis-ticks span')].map((e) => e.getBoundingClientRect().right)")
            t.check(len(ends) >= 2 and max(ends) <= dock["right"], "  die Beschriftung rückt mit", [ends, dock["right"]])
            t.close(app)
    app = t.open(PHONE)
    open_map(app, hours=3)
    app.click("#radar-play-btn")
    seen = [app.text(tempo)]
    for _ in range(3):
        app.click(tempo)
        seen.append(app.text(tempo))
    t.equal(seen, ["1×", "2×", "3×", "1×"], "jeder Tipp eine Stufe, dann von vorn")
    app.click(tempo)
    app.click("#map-ranges [data-range-hours='12']")
    t.equal([app.text(tempo), app.js("() => window.state.map.radarPlaying")], ["2×", True], "ein anderer Zeitraum behält das Tempo")
    app.click("#radar-play-btn")
    t.check(not app.visible(tempo), "nach Pause ist der Knopf weg")
    app.click("#radar-play-btn")
    t.equal(app.text(tempo), "1×", "und das nächste Abspielen beginnt ruhig")
    t.close(app)


def test_collapse(t):
    t.section("Leiste einklappen")
    app = t.open(PHONE)
    open_map(app, hours=3)
    app.click("#radar-player-toggle-btn")
    t.check(not app.visible("#radar-play-btn"), "im Hochformat klappt der Pfeil die Leiste ein")
    app.page.set_viewport_size({"width": 874, "height": 402})
    app.pause(400)
    t.check(app.visible("#radar-play-btn") and not app.visible("#radar-player-toggle-btn"), "im Querformat ist sie immer offen und braucht keinen Pfeil")
    t.close(app)


def test_point(t):
    app = t.open(PHONE)
    open_map(app)
    t.section("Punkt antippen")
    zoom = app.js("() => window.state.map.instance.getZoom()")
    asked = len(app.services.requests)
    app.page.mouse.click(120, 300)
    app.wait("() => window.state.map.inspectedPoint")
    app.pause(600)
    t.equal(app.js("() => window.state.currentLocation.name"), "Kempten (Allgäu)", "der gewählte Ort bleibt")
    t.check(app.visible("#mpw-load-primary-btn") and app.text("#mpw-location-name") != "Kempten (Allgäu)", "Karte zeigt den angetippten Punkt", app.text("#mpw-location-name"))
    # Die Regenbilder der Zeitleiste laden unabhängig vom Antippen im Hintergrund weiter
    new = [url for url in app.services.requests[asked:] if "request=GetCoverage" not in url]
    t.check(len(new) < 6, "höchstens einzelne neue Abfragen", new)
    app.click("#mpw-clear-inspect-btn")
    t.check(app.js("() => !window.state.map.inspectedPoint") and app.text("#mpw-location-name") == "Kempten (Allgäu)", "✕ führt zum Ort zurück")
    app.page.mouse.click(120, 300)
    app.wait("() => window.state.map.inspectedPoint")
    app.pause(300)
    app.click("#mpw-load-primary-btn")
    app.wait("() => window.state.currentLocation.name !== 'Kempten (Allgäu)' && window.state.weatherData")
    t.check(app.js("() => JSON.parse(localStorage.getItem('alpine_recent_searches') || '[]').length === 0"), "Kartenpunkte stehen nicht im Suchverlauf")
    t.equal(app.js("() => window.state.map.instance.getZoom()"), zoom, "Zoom bleibt")
    app.js("() => window.state.map.instance.setZoom(1)")
    app.pause(300)
    t.check(app.js("() => window.state.map.instance.getZoom()") >= 4, "weiter als Europa lässt sich nicht herauszoomen", app.js("() => window.state.map.instance.getZoom()"))
    t.close(app)


def test_desktop(t):
    app = t.open(DESKTOP)
    open_map(app)
    t.section("Karte am Mac")
    frame, dock = box(app, "#fullscreen-map-wrapper"), box(app, "#radar-floating-controls")
    t.check(app.visible(".global-navbar") and frame["bottom"] <= 900 and dock["bottom"] <= frame["bottom"], "Karte samt Zeitleiste ist ohne Scrollen sichtbar", [frame, dock])
    names = {"2": "Wind", "3": "Gewitter", "4": "Bewölkung", "5": "Temperatur", "6": "Luftdruck", "7": "Pollenflug", "1": "Regen und Schnee"}
    for key, name in names.items():
        app.press(key)
        app.pause(150)
        t.equal(app.text("#mlp-text"), name, f"Taste {key}: {name}")
    before = app.text(f"#{TIME}")
    app.press("ArrowRight")
    app.pause(150)
    t.equal([before, app.text(f"#{TIME}")], ["Heute, 13:20 Uhr", "Heute, 13:25 Uhr"], "Pfeiltaste geht einen Schritt weiter")
    zoom = app.js("() => window.state.map.instance.getZoom()")
    app.click("#ms-fab-zoom-in")
    app.pause(500)
    t.check(app.js("() => window.state.map.instance.getZoom()") > zoom, "Plus vergrößert")
    choose(app, "overlay", "lightning")
    app.pause(300)
    t.equal([app.text("#tab-threat-level"), app.text("#tab-when-val")], ["Kein Gewitter in Sicht", "13:25 bis 01:00 Uhr laut Wettermodell, CAPE 20 J/kg"], "ohne Gewitter steht der geprüfte Zeitraum dabei")
    for clock, when in (("2026-11-25T12:00", "14:00 bis 15:00 Uhr"), ("2026-11-24T22:00", "Kein"), ("2026-11-25T03:30", "14:00 bis 15:00 Uhr")):
        go_to(app, clock)
        t.check(when in app.text("#thunderstorm-alert-box"), f"{clock[8:].replace('T', '., ')} Uhr: {when}", app.text("#thunderstorm-alert-box"))
    app.js("""() => {
      const { hourly } = window.state.weatherData;
      const i = hourly.time.indexOf('2026-11-25T02:00');
      Object.assign(hourly, { weather_code: hourly.weather_code.with(i, 95), precipitation: hourly.precipitation.with(i, 6), cape: hourly.cape.with(i, 900) });
    }""")
    go_to(app, "2026-11-24T20:00")
    t.check("Morgen, 01:00 bis 02:00 Uhr" in app.text("#tab-when-val"), "Gewitter nach Mitternacht nennt den Tag", app.text("#tab-when-val"))
    app.click("#map-layer-pill")
    app.pause(200)
    switches = "() => ['phase', 'fog', 'storms'].map((k) => document.getElementById('map-option-' + k).checked).concat(document.getElementById('map-solar-toggle-btn').checked)"
    app.click(".map-overlay-btn[data-overlay='precip']")
    t.equal(app.js(switches), [True, True, False, False], "ab Werk: Regen und Schnee unterscheiden und tiefe Wolken an, Gewitter sowie Tag und Nacht aus")
    for is_on in (True, False):
        app.all("#map-solar-toggle-btn").set_checked(is_on)
        t.equal(app.js("() => window.state.map.solarTransitionEnabled"), is_on, f"Tag und Nacht lässt sich {'ein' if is_on else 'aus'}schalten")
    app.press("Escape")
    t.close(app)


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


def tap(app):
    app.page.mouse.click(120, 300)
    app.wait("() => window.state.map.inspectedPoint")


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


def asked_open_meteo(app):
    """Abrufe des Punktgitters: viele Orte auf einmal. Die Abfrage der Modelle für den gewählten Ort und seine Station zählt nicht."""
    return [url for url in app.services.requests if "api.open-meteo.com/v1/forecast" in url and "models=" not in url and url.split("latitude=")[1].split("&")[0].count(",") > 1]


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
          && (getComputedStyle(e).userSelect ?? getComputedStyle(e).webkitUserSelect) !== 'none').map((e) => e.id || e.className || e.tagName).slice(0, 5)""")
        t.equal(free, [], "  kein Text ist markierbar")
    app.page.fill("#location-search-input", "Kempten")
    app.page.locator("#location-search-input").press("ControlOrMeta+a")
    t.equal(app.js("() => { const e = document.getElementById('location-search-input'); return e.selectionEnd - e.selectionStart; }"), 7, "in Eingabefeldern bleibt es möglich")
    t.close(app)


def run(t):
    test_phone(t)
    test_timeline(t)
    test_ranges(t)
    test_radar_area(t)
    test_range_layout(t)
    test_tempo(t)
    test_collapse(t)
    test_point(t)
    test_desktop(t)
    test_steady_picture(t)
    test_fine_forecast(t)
    test_own_values(t)
    test_without_rain_map(t)
    test_failures(t)
    test_no_selection(t)


main("Karte", run)
