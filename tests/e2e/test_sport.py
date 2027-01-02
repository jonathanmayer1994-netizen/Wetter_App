"""Touren: Beispiele und eigene Dateien, Zeitplan, Ampel, Skitour mit Lawinenbericht, Karte und Profil"""

from datetime import timedelta

from app import DESKTOP, NOW, PHONE, Services, main

RISING = [(47.4080, 10.2790, 813), (47.4125, 10.3085, 1280), (47.4185, 10.3280, 1800), (47.4223, 10.3444, 2224), (47.4420, 10.3010, 867)]
LAMPSENSPITZE = [(47.1950, 11.0850, 1513), (47.1890, 11.0780, 1820), (47.1810, 11.0690, 2150), (47.1740, 11.0580, 2480), (47.1680, 11.0490, 2875),
                 (47.1750, 11.0600, 2450), (47.1820, 11.0710, 2100), (47.1885, 11.0775, 1810), (47.1950, 11.0850, 1513)]
PARSENN = [(46.8150, 9.8400, 1560), (46.8250, 9.8175, 2130), (46.8350, 9.7950, 2693)]
PANELS = "window.__shared = null; navigator.share = (data) => { window.__shared = data; return Promise.resolve(); };"


def gpx(name, points, waypoints=(), kind="trk"):
    height = lambda z: "" if z is None else f"<ele>{z}</ele>"
    tag = "trkpt" if kind == "trk" else "rtept"
    rows = "".join(f'<{tag} lat="{lat}" lon="{lon}">{height(z)}</{tag}>' for lat, lon, z in points)
    places = "".join(f'<wpt lat="{lat}" lon="{lon}">{height(z)}<name>{title}</name></wpt>' for lat, lon, z, title in waypoints)
    body = f"<trk><name>{name}</name><trkseg>{rows}</trkseg></trk>" if kind == "trk" else f"<rte><name>{name}</name>{rows}</rte>"
    return f'<?xml version="1.0"?><gpx version="1.1">{places}{body}</gpx>'


def finer(points, steps=20):
    """Zwischenpunkte, wie sie eine echte Aufzeichnung hat."""
    line = []
    for a, b in zip(points, points[1:]):
        line += [tuple(round(x + (y - x) * i / steps, 6) for x, y in zip(a, b)) for i in range(steps)]
    return line + [points[-1]]


STORED_TOUR = """() => new Promise((done) => {
  const open = indexedDB.open('BestWeatherAlpineDB');
  open.onerror = () => done(null);
  open.onsuccess = () => {
    const read = open.result.transaction('tours').objectStore('tours').get('current_tour');
    read.onsuccess = () => { open.result.close(); done(read.result?.tourName ?? null); };
  };
})"""


def open_file(app, content, title=None):
    app.page.set_input_files("#sports-file-input", files=[{"name": "tour.gpx", "mimeType": "application/gpx+xml", "buffer": content.encode()}])
    if title:
        app.wait(f"() => document.getElementById('sports-active-tour-title').textContent.trim() === {title!r} && window.state.sports.tour?.isCovered")
    app.pause(400)


def open_sport(app):
    app.tab("tab-sports")
    app.wait("() => window.state.sports.tour?.isCovered && document.querySelectorAll('#sp-10day-list .tour-day').length === 10")
    app.pause(300)


def light(app):
    app.wait("() => document.getElementById('outdoor-light-card').dataset.color !== 'grey'")
    return [app.js("() => document.getElementById('outdoor-light-card').dataset.color"), app.text("#outdoor-light-title"), app.text("#outdoor-light-reason")]


def press(app, selector):
    """Tippt einen Knopf der Tourplanung an und wartet, bis neu gerechnet ist."""
    app.click(selector)
    app.pause(300)


def position(app):
    return round(app.js("() => window.state.sports.positionKm"), 2)


def test_sample(t):
    app = t.open(PHONE, init=PANELS)
    open_sport(app)
    t.section("Beispieltour")
    t.equal(app.text("#sports-active-tour-title"), "Grünten über Kammeregg", "Tour zum Ausprobieren")
    t.check("Beispieltour" in app.text("#sports-active-tour-sub"), "als Beispiel gekennzeichnet")
    t.equal([app.text(f"#sm-val-{k}") for k in ("dist", "ascent", "dur", "finish")], ["5,7 km", "↑ 611 m ↓ 611 m", "3 h 58 min", "11:58 Uhr"], "Länge, Höhenmeter, Dauer und Ankunft")
    t.equal(app.text("#tour-extras"), "Sonne 07:38 bis 16:33 Uhr · UV-Index bis 1", "Tageslicht und UV")
    stops = app.js("() => [...document.querySelectorAll('#sports-waypoints-list .tour-stop')].map((s) => s.textContent.replace(/\\s+/g, ' ').trim())")
    t.check(len(stops) == 5 and stops[0].startswith("08:00") and "Höchster Punkt" in stops[2] and stops[2].startswith("10:22") and stops[4].startswith("11:58"), "Fahrplan mit Start, höchstem Punkt und Ziel", stops)
    t.check("Im Wettermodell nichts Auffälliges" in app.text("#hazard-alerts-list"), "keine Gefahren am sonnigen Vormittag")
    t.equal(light(app)[:2], ["yellow", "Gelb: erhöhte Vorsicht"], "Ampel gelb wegen des Lawinenberichts")
    app.click("#outdoor-light-card")
    app.pause(200)
    t.check("Amtlicher Lawinenbericht:" in app.text("#outdoor-light-list"), "Gründe mit Quelle", app.text("#outdoor-light-list"))
    app.click("#sports-briefing-btn")
    app.pause(200)
    shared = app.js("() => window.__shared")
    t.check(shared and "Grünten über Kammeregg" in shared.get("text", "") and "11:58" in shared["text"], "Tour teilen übergibt den Zeitplan", shared)

    t.section("Stelle wählen")
    app.click("[data-jump='top']")
    top = position(app)
    t.equal([app.text("#cwc-title"), app.text("#cwc-time")], ["Höchster Punkt", "10:22 Uhr"], "höchster Punkt")
    app.click("[data-jump='finish']")
    t.check(position(app) > top and app.text("#cwc-title") == "Ziel", "Ziel", position(app))
    app.click("[data-jump='start']")
    t.equal([position(app), app.text("#cwc-title"), app.text("#cwc-sub")], [0, "Start", "km 0,0 · 1.078 m"], "Start")
    slider = app.all("#sports-route-slider")
    slider.focus()
    app.press("ArrowRight")
    t.check(position(app) > 0, "Regler mit der Tastatur")
    slider.evaluate("(s) => { s.value = 3; s.dispatchEvent(new Event('input', { bubbles: true })); }")
    app.pause(100)
    t.check(2.9 < position(app) < 3.1, "Regler", position(app))
    profile = app.all("#tour-profile svg").first
    profile.scroll_into_view_if_needed()
    area = profile.bounding_box()
    y = area["y"] + area["height"] / 2
    app.page.mouse.move(area["x"] + area["width"] * 0.3, y)
    app.page.mouse.down()
    app.page.mouse.move(area["x"] + area["width"] * 0.8, y, steps=5)
    app.page.mouse.up()
    app.pause(150)
    t.check(4 < position(app) < 5.3, "über das Höhenprofil ziehen", position(app))
    app.click("#sports-waypoints-list .tour-stop >> nth=2")
    app.pause(300)
    t.equal(position(app), top, "Station antippen")

    t.section("Karte im Vollbild")
    app.click("#sports-map-fullscreen-btn")
    app.pause(700)
    frame = app.js("() => ['#sports-map-container', '.tour-dock'].map((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [r.top, r.bottom, r.height]; })")
    t.check(frame[0][2] > 400 and frame[1][0] >= frame[0][1] - 1 and frame[1][1] <= 875, "Karte und Höhenprofil teilen sich den Bildschirm", frame)
    # Alle vier Ebenen müssen auch in der größten Stufe scharf gezeichnet sein: zwei Bildpunkte je Punkt, nichts hochgezogen
    app.js("() => window.state.sports.map.setView([47.05, 11.6], 18, { animate: false })")
    drawn = """(pane) => {
      const tiles = [...document.querySelectorAll(`#sports-map-container .leaflet-${pane}-pane canvas.leaflet-tile-loaded`)];
      const size = window.state.sports.map.getSize();
      const isInked = (tile) => tile.getContext('2d').getImageData(0, 0, tile.width, tile.height).data.some((v, i) => i % 4 === 3 && v > 0);
      return tiles.length >= Math.floor(size.x / 256) * Math.floor(size.y / 256) && tiles.every((tile) => tile.offsetWidth === 256 && tile.width >= 256 * Math.min(2, devicePixelRatio)) && tiles.some(isInked);
    }"""
    for pane, name in (("tile", "Flächen"), ("terrain", "Schummerung und Höhenlinien"), ("lines", "Wege und Namen")):
        t.check(app.until(f"() => ({drawn})({pane!r})"), f"{name} sind in Stufe 18 scharf gezeichnet")
    app.click("#sports-map-close-btn")
    app.pause(300)
    is_open = "() => document.getElementById('sports-map-wrapper').classList.contains('sports-map-fullscreen')"
    t.check(not app.js(is_open), "Knopf schließt")
    app.click("#sports-map-fullscreen-btn")
    app.pause(300)
    app.press("Escape")
    app.pause(300)
    t.check(not app.js(is_open), "Escape schließt")
    t.close(app)


# Rohe Emojis sind je nach Betriebssystem verschieden breit. So breit brechen die Zeilen um, bis die App sie durch Symbole ersetzt
WIDE_EMOJI = """document.addEventListener('DOMContentLoaded', () => {
  const font = new FontFace('WideEmoji', 'local("Apple Color Emoji"), local("Noto Color Emoji")', { sizeAdjust: '400%', unicodeRange: 'U+2600-27BF, U+1F300-1FAFF' });
  document.fonts.add(font);
  font.load().catch(() => {});
  document.documentElement.style.setProperty('--font-main', 'WideEmoji, sans-serif');
});"""


def test_wide_emoji(t):
    app = t.open(PHONE, init=WIDE_EMOJI)
    open_sport(app)
    t.section("Bester Tag, wo Emojis breiter sind als die Symbole")
    row = app.all("#sp-10day-list .tour-day").nth(3)
    row.scroll_into_view_if_needed()
    y = row.bounding_box()["y"]
    row.click()
    app.pause(300)
    after = app.all("#sp-10day-list .tour-day").nth(3).bounding_box()["y"]
    t.check(abs(after - y) < 3, "die Seite springt beim Antippen nicht", [y, after])
    t.close(app)


def test_planning(t):
    app = t.open(PHONE)
    open_sport(app)
    t.section("Zeitplan ändern")
    app.click("#sports-setup-drawer summary")
    press(app, "[data-pause='30']")
    t.equal(app.text("#sm-val-finish"), "12:28 Uhr", "30 Minuten Pause verschieben die Ankunft")
    press(app, "[data-pause='0']")
    before = app.text("#tour-pace-ascentMh >> xpath=../..//output")
    press(app, "[data-pace='ascentMh'] .tour-step[data-step='1']")
    faster = app.text("#sm-val-finish")
    t.check(app.text("#tour-pace-ascentMh >> xpath=../..//output") != before and faster < "11:58 Uhr", "schnelleres Tempo", [before, faster])
    press(app, "[data-pace='ascentMh'] [data-usual]")
    t.equal(app.text("#sm-val-finish"), "11:58 Uhr", "„Üblich“ stellt das Tempo zurück")

    press(app, "[data-clock='13:00']")
    t.equal([app.text("#sm-val-finish"), app.text("#tour-setup-summary")], ["16:58 Uhr", "Wandern · Morgen, 13:00 Uhr"], "anderer Start")
    hazards = app.text("#hazard-alerts-list")
    t.check("Gewitter" in hazards and light(app)[0] == "red", "Gewitter am Mittwochnachmittag macht die Ampel rot", [hazards, light(app)])
    t.check("Sonnenuntergang 16:33 Uhr, Ziel 16:58 Uhr" in hazards, "Ankunft nach Sonnenuntergang wird genannt", hazards)
    t.check(app.visible("#sports-opt-start-btn"), "Vorschlag für einen besseren Start", app.text("#sports-setup-body"))
    better = app.js("() => document.getElementById('sports-opt-start-btn').dataset.clock")
    press(app, "#sports-opt-start-btn")
    t.equal(app.js("() => document.getElementById('sports-time-input').value"), better, "ein Tippen übernimmt ihn")
    t.check("Starkes Gewitter" not in app.text("#hazard-alerts-list"), "danach ohne Gewitter", app.text("#hazard-alerts-list"))

    t.section("Bester Tag")
    press(app, "[data-clock='08:00']")
    row = app.all("#sp-10day-list .tour-day").nth(3)
    row.scroll_into_view_if_needed()
    y = row.bounding_box()["y"]
    row.click()
    app.pause(300)
    friday = f"{NOW + timedelta(days=3):%Y-%m-%d}"
    t.equal(app.js("() => document.getElementById('sports-date-input').value"), friday, "Tag antippen übernimmt ihn")
    after = app.all("#sp-10day-list .tour-day").nth(3).bounding_box()["y"]
    t.check(abs(after - y) < 3, "die Seite springt dabei nicht", [y, after])
    t.check("Schnee" in app.text("#sports-waypoints-list") or "schnee" in app.text("#sports-waypoints-list"), "Freitagvormittag Schnee im Fahrplan", app.text("#sports-waypoints-list"))
    app.reload()
    open_sport(app)
    t.equal([app.js("() => window.state.sports.startDate"), app.js("() => window.state.sports.startClock")], [friday, "08:00"], "Planung bleibt nach dem Neustart")
    t.close(app)

    t.section("Amtliche Warnung an der Strecke")
    services = Services()
    begin, end = NOW + timedelta(hours=2), NOW + timedelta(hours=30)
    services.alerts = [{"id": 1, "alert_id": "sturm", "status": "actual", "effective": NOW.isoformat(), "onset": begin.isoformat(), "expires": end.isoformat(), "category": "met",
                        "response_type": "prepare", "urgency": "immediate", "severity": "severe", "certainty": "likely", "event_code": 53, "event_en": "heavy storm gusts",
                        "event_de": "ORKANARTIGE BÖEN", "headline_en": "", "headline_de": "Amtliche Unwetterwarnung vor orkanartigen Böen", "description_en": "",
                        "description_de": "Es treten orkanartige Böen auf.", "instruction_en": "", "instruction_de": "Aufenthalt im Freien vermeiden."}]
    app = t.open(PHONE, services=services)
    open_sport(app)
    shown = light(app)
    t.check(shown[0] == "red" and "orkanartig" in shown[2].lower(), "Ampel rot mit der amtlichen Warnung als Grund", shown)
    t.close(app)

    t.section("Warndienst nicht erreichbar")
    services = Services()
    services.down = {"api.brightsky.dev"}
    app = t.open(PHONE, services=services)
    app.allowed_logs.append("503")
    open_sport(app)
    app.pause(1500)
    app.click(".tour-sample-btn[data-tour='allgaeu-radtour']")
    app.wait("() => document.getElementById('sports-active-tour-title').textContent.includes('Allgäu')")
    app.wait("() => !document.getElementById('outdoor-light-title').textContent.includes('läuft')")
    shown = [app.js("() => document.getElementById('outdoor-light-card').dataset.color"), app.text("#outdoor-light-title"), app.js("() => document.getElementById('outdoor-light-list').textContent.replace(/\\s+/g, ' ')")]
    t.check(shown[0] == "grey" and "Angabe fehlt" in shown[2], "ohne amtliche Warnungen nie grün, sondern grau mit Grund", shown)
    t.close(app)


def test_ski(t):
    app = t.open(DESKTOP)
    open_sport(app)
    t.section("Skitour in Tirol")
    app.click(".tour-sample-btn[data-tour='skitour-ponten']")
    app.wait("() => document.getElementById('sports-active-tour-title').textContent.includes('Ponten')")
    t.check("davon 10 min Pause" in app.text("#tour-extras"), "zehn Minuten zum Abfellen", app.text("#tour-extras"))
    open_file(app, gpx("Lampsenspitze", finer(LAMPSENSPITZE)), "Lampsenspitze")
    app.click("#sports-setup-drawer summary")
    app.click("[data-category='skitour']")
    app.wait("() => document.querySelector('#ski-avalanche')?.textContent.includes('Erheblich') && document.querySelector('#ski-slopes')?.textContent.includes('Steilster')")
    app.pause(300)
    bulletin = app.text("#ski-avalanche")
    t.check("Gefahr vor allem über 2.000 m" in bulletin and "Triebschnee" in bulletin and "Amtlicher Bericht von" in bulletin and "gültig bis" in bulletin, "Lawinenbericht mit Dienst und Gültigkeit", bulletin)
    levels = app.js("() => [...document.querySelectorAll('#sports-waypoints-list .tour-stop')].map((s) => [Number(s.dataset.km) >= 0, s.textContent.replace(/\\s+/g, ' ').match(/([\\d.]+) m/)?.[1], s.textContent.match(/Lawinenbericht\\s*(\\d)/)?.[1]])")
    heights = [(int(h.replace(".", "")), level) for _, h, level in levels]
    t.check(heights and all(level == ("3" if h >= 2000 else "2") for h, level in heights), "Stufe je Höhe: unter 2.000 m zwei, darüber drei", heights)
    shares = app.js("() => [...document.getElementById('ski-slopes').textContent.matchAll(/(\\d+)\\s*%/g)].map((m) => Number(m[1]))")
    t.equal([len(shares), sum(shares)], [4, 100], "Anteile der Hangneigung ergeben 100 %")
    days = app.js("() => [...document.querySelectorAll('#sp-10day-list .tour-day')].map((d) => d.textContent.includes('Lawinen'))")
    t.check(days[0] and not any(days[3:]), "Stufen nur für Tage mit Bericht", days)
    t.check("Kühtai / Sellrain" in app.text("#ski-snow") and "122 cm" in app.text("#ski-snow"), "gemessene Schneehöhe mit Station", app.text("#ski-snow"))
    app.click("#sports-slope-overlay-btn")
    app.pause(800)
    t.check(app.visible("#sports-slope-legend") and "30" in app.text("#sports-slope-legend"), "steile Hänge auf der Karte mit Legende", app.text("#sports-slope-legend"))
    app.click("[data-category='mountain']")
    app.pause(300)
    t.check(not app.visible("#skitour-dashboard-card") and "Lawinenbericht" not in app.text("#sports-waypoints-list"), "zu Fuß ohne Skikarte")

    t.section("Skitour in der Schweiz")
    open_file(app, gpx("Weissfluhjoch", finer(PARSENN)), "Weissfluhjoch")
    app.click("[data-category='skitour']")
    app.wait("() => document.querySelector('#ski-avalanche')?.textContent.includes('SLF')")
    t.check("Lawinenforschung SLF" in app.text("#ski-avalanche"), "Bericht des SLF", app.text("#ski-avalanche"))
    t.close(app)


def test_files(t):
    app = t.open(PHONE)
    open_sport(app)
    t.section("Eigene Dateien")
    open_file(app, gpx("Nebelhorn &amp; zurück", finer(RISING), [(47.4125, 10.3085, 1280, "Seealpe Hütte"), (47.4223, 10.3444, 2224, "Nebelhorn Gipfelkreuz")]), "Nebelhorn & zurück")
    t.check("Eigene Datei" in app.text("#sports-active-tour-sub") and "2.224 m" in app.text("#sports-active-tour-sub"), "eigene Tour mit höchstem Punkt", app.text("#sports-active-tour-sub"))
    stops = app.text("#sports-waypoints-list")
    t.check("Seealpe Hütte" in stops and "Nebelhorn Gipfelkreuz" in stops, "Wegpunkte der Datei stehen im Fahrplan", stops)
    open_file(app, gpx("Nur Route", finer(RISING), kind="rte"), "Nur Route")
    t.check(app.text("#sm-val-dist") != "–", "Datei mit Route statt Aufzeichnung")
    open_file(app, gpx("Ohne Höhen", [(a, b, None) for a, b, _ in finer(RISING)]), "Ohne Höhen")
    t.check(app.js("() => window.state.sports.track.points.every((p) => p.ele > 0)"), "fehlende Höhen kommen aus dem Geländemodell")
    open_file(app, gpx("&lt;img src=x onerror=alert(1)&gt;", finer(RISING)), "<img src=x onerror=alert(1)>")
    t.check(app.js("() => !document.querySelector('#tab-sports img[src=x]')"), "Namen werden nie als Befehl ausgeführt")

    title = app.text("#sports-active-tour-title")
    for name, content, message in [("kaputt", "<gpx><trk>", "In der Datei stehen keine Streckenpunkte."), ("leer", "<gpx></gpx>", "In der Datei stehen keine Streckenpunkte."),
                                   ("zu groß", "x" * (10 * 1024 * 1024 + 100), "Die Datei ist größer als 10 MB.")]:
        open_file(app, content)
        t.equal([app.text("#tour-error"), app.text("#sports-active-tour-title")], [message, title], f"Datei {name}: Hinweis, bisherige Tour bleibt")

    t.section("Eigene Sportart bleibt")
    app.click("#sports-setup-drawer summary")
    app.click("[data-sport='trailrun']")
    app.click(".tour-sample-btn[data-tour='allgaeu-radtour']")
    app.wait("() => document.getElementById('sports-active-tour-title').textContent.includes('Allgäu')")
    app.pause(400)
    t.check("Rennrad" in app.text("#sports-active-tour-sub") and light(app)[0] == "green", "Radbeispiel als Rennrad, Ampel grün", [app.text("#sports-active-tour-sub"), light(app)])
    t.check(any(word in app.text("#sports-waypoints-list") for word in ("Rückenwind", "Gegenwind", "Seitenwind")), "Wind von vorn, hinten oder der Seite")
    open_file(app, gpx("Hausrunde", finer(RISING)), "Hausrunde")
    t.equal(app.js("() => window.state.sports.sportType"), "trailrun", "eigene Datei wieder als Trailrunning")
    t.check(app.reach(lambda: app.js(STORED_TOUR) == "Hausrunde"), "und gespeichert")
    app.reload()
    open_sport(app)
    t.equal([app.text("#sports-active-tour-title"), app.js("() => window.state.sports.sportType")], ["Hausrunde", "trailrun"], "Tour und Sportart nach dem Neustart")
    t.close(app)


def test_weather_map(t, size, name):
    app = t.open(size)
    t.section(f"Strecke auf der Wetterkarte, {name}")
    view = """() => { const m = window.state.map.instance, c = m.getCenter(), p = window.state.currentLocation;
      return { zoom: m.getZoom(), atPlace: Math.abs(c.lat - p.lat) < 0.01 && Math.abs(c.lng - p.lon) < 0.01 }; }"""
    # Die ganze Strecke liegt im freien Teil der Karte, nicht unter Menü, Ortskarte oder Zeitleiste
    free = """() => { const m = window.state.map.instance, f = m.getContainer().getBoundingClientRect();
      const [top, card, dock] = ['.map-top', '#map-point-weather-card', '.map-dock'].map((s) => document.querySelector(s).getBoundingClientRect());
      return window.state.sports.track.points.every((q) => { const c = m.latLngToContainerPoint([q.lat, q.lon]), x = c.x + f.left, y = c.y + f.top;
        return x >= f.left && x <= f.right && y >= top.bottom && y <= dock.top && !(x >= card.left && x <= card.right && y >= card.top && y <= card.bottom); }); }"""

    def show_map():
        app.tab("tab-map")
        app.wait("() => !!window.state.map.instance")
        app.pause(500)

    def leave_map(tab):
        if app.visible("#map-mobile-close-btn"):
            app.click("#map-mobile-close-btn")
        app.tab(tab)

    open_sport(app)
    show_map()
    t.check(not app.visible("#gpx-active-tour-banner"), "eine Beispieltour erscheint nicht auf der Karte")
    t.equal(app.js(view), {"zoom": 9, "atPlace": True}, "die Karte zeigt den gewählten Ort")
    leave_map("tab-sports")
    open_file(app, gpx("Hausrunde", finer(RISING)), "Hausrunde")
    show_map()
    app.shot(f"Strecke {name}")
    t.equal(app.text("#gatb-name"), "Hausrunde", "eine eigene Datei erscheint")
    t.check(app.js(free) and app.js(view)["zoom"] > 9, "und die Karte zeigt sie ganz und frei", app.js(view))
    before = app.js(view)
    app.js("() => window.loadLocation(window.state.currentLocation, { forceRefresh: true })")
    app.pause(600)
    t.check(app.js(view) == before and app.js(free), "Auffrischen des Wetters lässt die Strecke im Bild")
    app.js("() => window.state.map.instance.setZoom(8, { animate: false })")
    leave_map("tab-overview")
    show_map()
    t.equal(app.js(view)["zoom"], 8, "ein selbst gewählter Ausschnitt bleibt")
    app.click("#gatb-close-btn")
    app.pause(300)
    t.check(not app.visible("#gpx-active-tour-banner") and app.js(view) == {"zoom": 9, "atPlace": True}, "✕ blendet sie aus und führt zum Ort zurück", app.js(view))

    leave_map("tab-sports")
    open_file(app, gpx("Zweite Runde", finer(RISING)), "Zweite Runde")
    show_map()
    t.check(app.text("#gatb-name") == "Zweite Runde" and app.js(free), "die nächste Datei erscheint wieder")
    app.load({"name": "Nebelhorn", "lat": 47.42, "lon": 10.34, "elevation": 2224, "country": "Deutschland", "isMountain": True})
    app.pause(600)
    t.check(app.js(view)["atPlace"], "ein neu gewählter Ort rückt in die Mitte", app.js(view))
    leave_map("tab-sports")
    app.click(".tour-sample-btn[data-tour='allgaeu-radtour']")
    app.wait("() => document.getElementById('sports-active-tour-title').textContent.includes('Allgäu')")
    show_map()
    t.check(not app.visible("#gpx-active-tour-banner") and app.js(view) == {"zoom": 9, "atPlace": True}, "nach dem Wechsel zu einer Beispieltour gilt wieder der Ort", app.js(view))
    t.close(app)


def run(t):
    test_sample(t)
    test_wide_emoji(t)
    test_planning(t)
    test_ski(t)
    test_files(t)
    test_weather_map(t, PHONE, "Handy")
    test_weather_map(t, DESKTOP, "Mac")


main("Sport", run)
