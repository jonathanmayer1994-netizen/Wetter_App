"""Orte: Suche, eigener Standort, Favoriten, Ort beim nächsten Start, Ausfall der Dienste und fehlendes Netz"""

from app import DESKTOP, KEMPTEN, Services, main

DURACH = {"latitude": 47.6931234, "longitude": 10.3451234, "accuracy": 20}
RECENTS = "() => JSON.parse(localStorage.getItem('alpine_recent_searches') || '[]').map((p) => p.name)"


def results(app):
    return app.js("() => [...document.querySelectorAll('#search-results-dropdown .place-pick')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")


def find(app, text):
    app.all("#location-search-input").fill(text)
    app.js("() => { window.oldResults = document.querySelector('#search-results-dropdown').firstChild; }")
    app.wait("() => document.querySelector('#search-results-dropdown').firstChild !== window.oldResults && !document.querySelector('#search-results-dropdown .place-chips')")
    return results(app)


def pick(app, text, name):
    """Sucht einen Ort und nimmt mit Enter den ersten Treffer."""
    find(app, text)
    app.press("Enter")
    app.wait(f"() => document.getElementById('hero-location-name').textContent === {name!r} && window.state.weatherData")


def test_search(t):
    app = t.open()
    t.section("Suche")
    app.click("#location-search-input")
    chips = app.js("() => [...document.querySelectorAll('.place-chip')].map((e) => e.innerText.replace(/\\s+/g, ' ').trim())")
    t.check("Zugspitze 2.962 m" in chips and "München 519 m" in chips, "Vorschläge ohne Eingabe", chips)
    found = find(app, "Kempten")
    t.equal(len(found), 2, "zwei Orte namens Kempten")
    t.check(found[0].startswith("Kempten") and "674 m" in found[0] and "Rheinland-Pfalz" in found[1], "der bekanntere steht oben", found)
    t.check(app.visible("#clear-search-btn"), "✕ zum Leeren")
    app.click("#clear-search-btn")
    t.equal([app.all("#location-search-input").input_value(), app.js("() => document.activeElement.id")], ["", "location-search-input"], "✕ leert das Feld und behält den Fokus")
    find(app, "Xyzhausen")
    t.equal(app.text("#search-results-dropdown"), "Kein Ort und kein Berg namens „Xyzhausen“ gefunden.", "klare Antwort ohne Treffer")
    app.press("Escape")
    t.check(not app.visible("#search-results-dropdown"), "Escape schließt die Liste")

    app.click("#location-search-input")
    find(app, "Matterhorn")
    app.press("ArrowDown")
    t.check(app.js("() => document.activeElement.classList.contains('place-pick')"), "Pfeiltaste führt in die Liste")
    app.press("Enter")
    app.wait("() => document.getElementById('hero-location-name').textContent === 'Matterhorn' && window.state.weatherData")
    t.equal(app.text("#hero-elevation-pill"), "4.478 m", "Berg mit seiner Höhe")
    app.tab("tab-mountain")
    t.check(app.visible("#mountain-view-panel") and not app.visible("#land-view-panel"), "Berg öffnet die Bergansicht")
    app.tab("tab-overview")
    pick(app, "Hamburg", "Hamburg")
    t.equal(app.js(RECENTS), ["Hamburg", "Matterhorn"], "Verlauf, zuletzt gesucht zuerst")
    app.click("#location-search-input")
    app.all("#search-results-dropdown .place-side").nth(1).click()
    t.equal(app.js(RECENTS), ["Hamburg"], "einzeln entfernt")
    app.all("#search-results-dropdown .place-group-title button").first.click()
    t.equal(app.js(RECENTS), [], "Verlauf gelöscht")
    app.press("Escape")

    app.click("#location-search-input")
    find(app, "47.4076, 10.2776")
    app.press("Enter")
    app.wait("() => window.state.currentLocation.lat === 47.4076 && window.state.weatherData")
    t.equal(app.text("#hero-location-name"), "47.408°, 10.278°", "Koordinaten werden erkannt")
    t.close(app)

    services = Services()
    services.down = {"geocoding-api.open-meteo.com"}
    app = t.open(services=services)
    app.allowed_logs = [r"status of 503"]
    find(app, "Hamburg")
    t.check("Ortssuche ist gerade nicht erreichbar" in app.text("#search-results-dropdown"), "Ausfall der Suche wird genannt", app.text("#search-results-dropdown"))
    t.close(app)


KEYBOARD = """(height) => {
  window.__keyboard = height;
  if (!window.__isFaked) Object.defineProperty(window.visualViewport, 'height', { configurable: true, get: () => window.innerHeight - window.__keyboard });
  window.__isFaked = true;
  window.visualViewport.dispatchEvent(new Event('resize'));
}"""
BAR = """() => {
  const bar = document.getElementById('mobile-bottom-nav');
  return { isVisible: bar.checkVisibility({ checkVisibilityCSS: true }), gap: Math.round(window.innerHeight - bar.getBoundingClientRect().bottom) };
}"""


def test_keyboard(t):
    """Chromium hat keine Bildschirmtastatur, deshalb meldet hier die Seite selbst einen kleineren sichtbaren Bereich."""
    app = t.open()
    t.section("Suche mit Bildschirmtastatur")
    # Nach dem Start zeichnet die App die Leiste kurz um 1 px versetzt neu (core/dockAnchor.js)
    app.pause(600)
    app.wait("() => !document.getElementById('mobile-bottom-nav').style.getPropertyValue('--dock-nudge')")
    before = app.js(BAR)
    app.click("#location-search-input")
    app.js(KEYBOARD, 380)
    app.pause(900)
    t.check(not app.js(BAR)["isVisible"], "die Leiste unten bleibt hinter der Tastatur", app.js(BAR))
    app.js("() => document.getElementById('hero-location-name').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))")
    t.equal(app.js("() => document.activeElement === document.body"), True, "ein Tipp neben die Liste schließt auch die Tastatur")
    app.pause(200)
    t.check(not app.js(BAR)["isVisible"], "während sie zufährt, steht keine Leiste mitten im Bild", app.js(BAR))
    app.pause(1100)
    t.equal(app.js(BAR), before, "meldet iOS das Ende nicht, steht die Leiste trotzdem wieder unten")
    app.js(KEYBOARD, 0)
    app.pause(500)
    t.equal(app.js(BAR), before, "ohne Tastatur ist alles wie vorher")
    app.click("#location-search-input")
    app.pause(1000)
    t.check(app.js(BAR)["isVisible"], "mit angeschlossener Tastatur bleibt die Leiste da")
    boxes = app.js("() => ['#search-results-dropdown', '#mobile-bottom-nav', '#cancel-search-btn', '.search-input-box'].map((s) => document.querySelector(s).getBoundingClientRect().toJSON())")
    t.check(boxes[0]["bottom"] <= boxes[1]["top"], "die Liste endet über der Leiste", boxes[:2])
    t.check(boxes[2]["height"] >= 43.5 and boxes[2]["right"] <= 402 and boxes[3]["right"] <= boxes[2]["left"], "✕ steht neben dem Suchfeld", boxes[2:])
    app.shot("suche")
    app.all("#location-search-input").fill("Kemp")
    app.click("#cancel-search-btn")
    t.equal([app.visible("#search-results-dropdown"), app.visible("#cancel-search-btn"), app.all("#location-search-input").input_value(), app.js("() => document.activeElement.id !== 'location-search-input'")],
            [False, False, "", True], "✕ schließt Liste und Tastatur und leert das Feld")
    app.pause(400)
    t.check(not app.visible("#search-results-dropdown"), "und die Suche von eben öffnet sie nicht wieder")
    t.close(app)


def test_start_place(t):
    app = t.open()
    t.section("Ort beim Start")
    t.check(app.visible("#first-place-card") and app.text("#hero-location-name") == "Kempten (Allgäu)", "beim allerersten Start ein Beispiel mit Frage nach dem Ort")
    app.click("#first-place-search-btn")
    t.equal(app.js("() => document.activeElement.id"), "location-search-input", "„Ort suchen“ führt ins Suchfeld")
    pick(app, "Hamburg", "Hamburg")
    app.wait("() => document.getElementById('first-place-card').hidden")
    app.pause(200)
    app.reload()
    t.equal(app.text("#hero-location-name"), "Hamburg", "öffnet danach mit dem zuletzt gewählten Ort")
    t.check(not app.visible("#first-place-card"), "und fragt nicht mehr")
    t.close(app)


def test_location(t):
    app = t.open(permissions=["geolocation"], geolocation=DURACH, storage={"best_weather_last_place": '{"name":"Hamburg","lat":53.5507,"lon":9.993,"elevation":6}'})
    t.section("Eigener Standort")
    t.equal(app.text("#hero-location-name"), "Hamburg", "gewählter Ort bleibt offen, bis der Standort gefragt ist")
    app.click("#quick-gps-btn")
    app.wait("() => document.getElementById('hero-location-name').textContent === 'Mein Standort (Durach)' && window.state.weatherData")
    t.equal(app.text("#hero-elevation-pill"), "674 m", "mit Name der Gemeinde und Höhe")
    t.equal(app.js(RECENTS), [], "Standort steht nicht im Suchverlauf")
    app.reload()
    t.equal(app.text("#hero-location-name"), "Mein Standort (Durach)", "nächster Start beginnt am Standort")
    t.close(app)

    app = t.open(geolocation=DURACH, storage={"best_weather_last_gps": '{"name":"Mein Standort (Durach)","lat":47.693,"lon":10.345,"elevation":720,"isGps":true,"updatedAt":1}'})
    app.click("#quick-gps-btn")
    app.wait("() => document.querySelector('#app-notice:not([hidden])')")
    t.check("darf deinen Standort nicht abfragen" in app.text("#app-notice"), "ohne Erlaubnis kommt ein klarer Hinweis", app.text("#app-notice"))
    app.reload()
    t.equal(app.text("#hero-location-name"), KEMPTEN["name"], "ein alter Standort gilt dann nicht mehr")
    t.close(app)


def test_favorites(t):
    app = t.open()
    t.section("Favoriten")
    app.click("#location-search-input")
    find(app, "Nebelhorn")
    star = app.all("#search-results-dropdown .place-side").first
    star.click()
    t.equal([star.inner_text(), star.get_attribute("aria-pressed")], ["★", "true"], "Stern gleich in der Suche")
    app.press("Escape")
    saved = "() => window.AlpineStorage.getFavorites().map((p) => p.name)"
    app.wait("async () => (await window.AlpineStorage.findSavedFavorites()).length === 1")
    t.equal(app.js(saved), ["Nebelhorn"], "gesichert im Webspeicher und in der Datenbank")
    app.js("() => localStorage.clear()")
    app.reload()
    t.check(app.until("() => window.state.favorites.length === 1"), "überstehen das Leeren des Webspeichers")
    t.equal(app.js(saved), ["Nebelhorn"], "und stehen danach wieder in beiden")

    for name in ("Hamburg", "Berlin", "Innsbruck", "Zugspitze"):
        app.click("#location-search-input")
        find(app, name)
        app.all("#search-results-dropdown .place-side").first.click()
        app.press("Escape")
    app.pause(200)
    app.reload()
    t.equal(app.js("() => window.state.favorites.map((p) => p.name)"), ["Nebelhorn", "Hamburg", "Berlin", "Innsbruck", "Zugspitze"], "fünf Favoriten bleiben in ihrer Reihenfolge")
    app.click("#places-menu-btn")
    app.all(".my-place-open").filter(has_text="Berlin").click()
    app.wait("() => document.getElementById('hero-location-name').textContent === 'Berlin' && window.state.weatherData")
    t.check(not app.visible("#places-menu"), "Tipp auf einen Ort in „Meine Orte“ öffnet ihn und schließt das Fenster")
    app.click("#places-menu-btn")
    t.check("Berlin" in app.text(".my-place-open[aria-current='true']"), "der geöffnete Ort ist dort markiert")
    app.press("Escape")

    app.tab("tab-settings")
    app.js("() => document.querySelector('#favorites-grid').scrollIntoView({ block: 'center' })")
    app.all("#favorites-grid .fav-del-btn").nth(2).click()
    t.equal(app.all("#favorites-grid .favorite-card").count(), 4, "in den Einstellungen entfernt")
    app.click(".app-notice-action")
    t.equal(app.all("#favorites-grid .favorite-card").count(), 5, "„Rückgängig“ holt ihn zurück")
    sent = [url for url in app.services.requests if "Nebelhorn" in url and "geocoding" not in url]
    t.equal(sent, [], "Favoriten verlassen das Gerät nicht")
    t.close(app)


def test_fallback(t):
    services = Services()
    services.down = {"api.open-meteo.com"}
    app = t.open(services=services)
    app.allowed_logs = [r"status of 503"]
    t.section("Ausfall von Open-Meteo")
    t.check(app.text("#hero-source-badge").startswith("Deutscher Wetterdienst"), "Vorhersage kommt vom Deutschen Wetterdienst", app.text("#hero-source-badge"))
    t.equal(app.text("#hero-current-temp"), "9", "Temperatur")
    t.equal(app.all(".daily-interactive-row").count(), 10, "zehn Tage")
    t.check("2,0 mm" in app.text("#daily-item-0 .daily-interactive-row"), "Regen heute", app.text("#daily-item-0 .daily-interactive-row"))
    t.equal(app.text("#uv-index-val"), "–", "UV-Index fehlt dort und bleibt leer")
    app.tab("tab-settings")
    app.click("#settings-open-networks-btn")
    app.pause(200)
    t.check("Von der App berechnet" in app.text("#active-routing-badge") or "Deutscher Wetterdienst" in app.text("#active-routing-badge"), "Quellenseite nennt den Ersatz", app.text("#active-routing-badge"))
    t.close(app)


def test_second_fallback(t):
    services = Services()
    services.down = {"api.open-meteo.com", "api.brightsky.dev"}
    app = t.open(services=services)
    app.allowed_logs = [r"status of 503"]
    t.section("Ausfall von Open-Meteo und Bright Sky")
    t.check(app.text("#hero-source-badge").startswith("MET Norway"), "Vorhersage kommt aus Norwegen", app.text("#hero-source-badge"))
    t.equal(app.text("#hero-current-temp"), "9", "Temperatur")
    t.equal(app.all(".daily-interactive-row").count(), 3, "nur Tage mit stündlichen Werten")
    t.check("2,0 mm" in app.text("#daily-item-0 .daily-interactive-row"), "Regen heute steht an der richtigen Stunde", app.text("#daily-item-0 .daily-interactive-row"))
    t.close(app)


def test_offline(t):
    services = Services()
    services.offline = True
    app = t.open((375, 667), services=services, start=False)
    app.allowed_logs = [r"ERR_INTERNET_DISCONNECTED|Wetter nicht geladen|access control checks|due to access"]
    app.page.goto(f"{app.url}/index.html", wait_until="domcontentloaded")
    app.wait("() => document.getElementById('connection-error-overlay').style.display === 'flex'")
    t.section("Ohne Netz")
    t.equal([app.text("#ceo-title"), app.text("#ceo-badge")], ["Keine Wetterdaten", "Dienst nicht erreichbar"], "erster Start ohne Netz: klare Meldung statt leerer Seite")
    box = app.all(".connection-error-card").bounding_box()
    t.check(box["x"] >= 0 and box["x"] + box["width"] <= 375 and box["y"] >= 0 and box["y"] + box["height"] <= 667, "Meldung passt auf ein kleines iPhone", box)
    numbers = app.js("() => ['hero-temp-min', 'hero-temp-max', 'hero-temp-apparent'].map((id) => document.getElementById(id).textContent)")
    t.equal(numbers, ["–", "–", "–"], "keine erfundenen Werte")
    services.offline = False
    app.click("#ceo-retry-btn")
    t.check(app.until("() => window.state.weatherData && document.getElementById('connection-error-overlay').style.display === 'none'"), "„Erneut versuchen“ lädt, sobald das Netz wieder da ist")
    app.pause(500)

    app.context.set_offline(True)
    app.wait("() => document.getElementById('header-offline-pill').style.display !== 'none'")
    t.equal(app.text("#header-offline-text"), "Offline · 13:20", "Kopfzeile nennt Offline und den Stand")
    app.js("(p) => window.loadLocation(p)", {"name": "Hamburg", "lat": 53.55, "lon": 9.99, "elevation": 6})
    t.check(app.until("() => document.getElementById('ceo-badge').textContent === 'Keine Verbindung'"), "Ort ohne gespeicherte Daten", app.text("#ceo-badge"))
    t.check("„Hamburg“" in app.text("#ceo-desc") and app.text("#hero-temp-max") == "–", "zeigt keine Werte eines anderen Ortes")
    app.click("#ceo-dismiss-btn")
    app.js("(p) => window.loadLocation(p)", KEMPTEN)
    t.check(app.until("() => document.getElementById('hero-temp-max').textContent === '9°'"), "gespeicherter Ort ist sofort wieder da")
    t.equal(app.text("#hero-update-time"), "Stand 13:20 Uhr", "mit seinem wirklichen Stand")
    app.js("(p) => window.loadLocation(p)", {"name": "Durach", "lat": 47.693, "lon": 10.345, "elevation": 712})
    app.wait("() => document.getElementById('hero-update-time').textContent.includes('entfernt')")
    t.equal(app.text("#hero-update-time"), "Werte von Kempten (Allgäu), 4 km entfernt · Stand 13:20 Uhr", "naher Ort nutzt die Werte des Nachbarn und sagt es dazu")
    app.context.set_offline(False)
    t.check(app.until("() => document.getElementById('header-offline-pill').style.display === 'none'"), "Hinweis verschwindet mit dem Netz")
    t.close(app)


def test_desktop(t):
    app = t.open(DESKTOP)
    t.section("Schnellsuche am Mac")
    app.press("ControlOrMeta+k")
    app.all("#spotlight-search-input").fill("Zugspitze")
    app.wait("() => document.querySelector('#spotlight-results-list .place-pick')")
    app.press("Enter")
    t.check(app.until("() => document.getElementById('hero-location-name').textContent === 'Zugspitze' && window.state.weatherData"), "Enter nimmt den ersten Treffer")
    t.check(not app.visible("#spotlight-modal-overlay"), "und schließt das Fenster")
    app.click("#location-search-input")
    t.check(app.visible("#search-results-dropdown") and not app.visible("#cancel-search-btn"), "am Mac ist neben der Liste Platz, kein zweites ✕")
    t.close(app)


def run(t):
    test_search(t)
    test_keyboard(t)
    test_start_place(t)
    test_location(t)
    test_favorites(t)
    test_fallback(t)
    test_second_fallback(t)
    test_offline(t)
    test_desktop(t)


main("Orte", run)
