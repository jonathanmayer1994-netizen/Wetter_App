"""Wetterkarte: Zeitraum, Abspielen und Aufbau der Zeitleiste, Radar nur für die gezeigte Gegend"""

from app import PHONE, main
from map_tools import TIME, open_map, choose_range, go_to, box, overlap
from services import RAIN_MAP

TEMPO = "#map-tempo-btn"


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
    move = lambda lat, lon, zoom: (app.js("([lat, lon, zoom]) => window.state.map.instance.setView([lat, lon], zoom, { animate: false })", [lat, lon, zoom]), app.pause(600), app.settle(150))  # noqa: E731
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


def test_bar_layout(t):
    """Eine geöffnete Karte durch alle Größen ziehen: schneller als neu laden, und es prüft zugleich das Drehen des Geräts."""
    t.section("Aufbau der Leiste in Ruhe und beim Abspielen")
    app = t.open(PHONE, text_scale=1)
    open_map(app, hours=3)
    for width, height in [(320, 568), (402, 874), (667, 375), (874, 402), (890, 626), (1180, 800), (1440, 900)]:
        # Größte Schrift wie in visual_matrix.py
        for scale in (1, min(1.6, width / 300)):
            app.page.set_viewport_size({"width": width, "height": height})
            app.set_text_scale(scale)
            app.settle(150)
            name = f"{width} × {height}, Schrift {scale * 100:.0f} %"
            t.check(not app.visible(TEMPO), f"{name}: in Ruhe kein Tempo-Knopf")
            for state in ("in Ruhe", "beim Abspielen"):
                dock, track = box(app, "#radar-floating-controls"), box(app, "#map-dock-body .map-track")
                t.check(dock["left"] >= 0 and dock["right"] <= width and dock["top"] >= 0 and dock["bottom"] <= height and track["right"] - track["left"] >= 100, f"  {state}: Leiste im Bild, Regler breit genug", [dock, track])
                ends = app.js("() => [...document.querySelectorAll('#ms-axis-ticks span')].map((e) => e.getBoundingClientRect().right)")
                t.check(len(ends) >= 2 and max(ends) <= dock["right"], "  Beschriftung in der Leiste", [ends, dock["right"]])
                if app.visible("#map-ranges"):
                    frame = box(app, "#map-ranges")
                    buttons = app.js("() => [...document.querySelectorAll('#map-ranges button')].map((e) => { const r = e.getBoundingClientRect(); return [r.left, r.right]; })")
                    t.check(all(left >= frame["left"] and right <= frame["right"] and right - left >= 44 for left, right in buttons) and not overlap(frame, track), "  Zeiträume im Rahmen, Regler daneben", [frame, buttons, track])
                if state == "beim Abspielen":
                    button = box(app, TEMPO)
                    t.check(button["left"] >= dock["left"] and button["right"] <= dock["right"] and min(button["width"], button["height"]) >= 44 and not overlap(button, track), "  Tempo-Knopf sichtbar und groß genug", [button, dock, track])
                app.click("#radar-play-btn")
                app.frames()
    # Im selben Augenblick gemessen: Beim Abspielen ändert die Uhrzeit daneben laufend die Breite
    gap = app.js("""() => {
      const dock = document.getElementById('radar-floating-controls');
      dock.style.paddingRight = '120px';
      const room = document.getElementById('ms-axis-ticks').getBoundingClientRect().right;
      const end = Math.max(...[...document.querySelectorAll('#ms-axis-ticks span')].map((e) => e.getBoundingClientRect().right));
      dock.style.paddingRight = '';
      return end - room;
    }""")
    t.check(gap <= 1, "Wird die Leiste schmaler, folgt die Beschriftung sofort", gap)
    t.close(app)


def test_tempo(t):
    t.section("Tempo beim Abspielen")
    app = t.open(PHONE)
    open_map(app, hours=3)
    app.click("#radar-play-btn")
    seen = [app.text(TEMPO)]
    for _ in range(3):
        app.click(TEMPO)
        seen.append(app.text(TEMPO))
    t.equal(seen, ["1×", "2×", "3×", "1×"], "jeder Tipp eine Stufe, dann von vorn")
    app.click(TEMPO)
    app.click("#map-ranges [data-range-hours='12']")
    t.equal([app.text(TEMPO), app.js("() => window.state.map.radarPlaying")], ["2×", True], "ein anderer Zeitraum behält das Tempo")
    app.click("#radar-play-btn")
    t.check(not app.visible(TEMPO), "nach Pause ist der Knopf weg")
    app.click("#radar-play-btn")
    t.equal(app.text(TEMPO), "1×", "und das nächste Abspielen beginnt ruhig")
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


def run(t):
    test_ranges(t)
    test_radar_area(t)
    test_bar_layout(t)
    test_tempo(t)
    test_collapse(t)


main("Karte: Zeitleiste", run)
