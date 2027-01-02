"""Einstellungen: Darstellung, Pollen, Daten für unterwegs, Quellen, Rechtliches, alles löschen, Umzug alter Daten"""

import json
import re
from urllib.parse import urlsplit

from app import DESKTOP, KEMPTEN, PHONE, Services, main

FAVORITES = json.dumps([{"name": "Zugspitze", "lat": 47.4211, "lon": 10.9853, "elevation": 2962, "country": "Deutschland", "isMountain": True}])
STORE = "() => Object.keys(localStorage).filter((k) => /^(best_weather_|bw_|alpine_)/.test(k))"


def saved(app, key):
    return app.js("(k) => localStorage.getItem(k)", key)


def database(app, store):
    """Alle Einträge einer Tabelle der Gerätedatenbank."""
    return app.js("""(store) => new Promise((resolve) => {
      const request = indexedDB.open('BestWeatherAlpineDB');
      request.onsuccess = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(store)) { db.close(); resolve(null); return; }
        db.transaction(store).objectStore(store).getAll().onsuccess = (e) => { db.close(); resolve(e.target.result); };
      };
      request.onerror = () => resolve(null);
    })""", store)


def test_display(t):
    app = t.open(PHONE)
    app.tab("tab-settings")
    t.section("Darstellung")
    app.click("#settings-unit-f")
    app.tab("tab-overview")
    t.equal([app.text("#hero-current-temp"), app.text("#hero-temp-max")], ["47", "48°"], "Temperaturen in °F")
    app.reload()
    t.equal(app.text("#hero-current-temp"), "47", "bleibt nach dem Neustart")
    app.tab("tab-settings")
    app.click("#settings-unit-c")
    app.tab("tab-overview")
    t.equal(app.text("#hero-current-temp"), "9", "zurück auf °C")

    app.tab("tab-settings")
    theme = "() => [document.documentElement.dataset.theme, getComputedStyle(document.body).colorScheme || getComputedStyle(document.documentElement).colorScheme, document.querySelector('meta[name=theme-color]').content]"
    dark = app.js(theme)
    t.equal(dark[0], "dark", "beginnt dunkel")
    app.click("[data-theme-choice='light']")
    app.pause(100)
    light = app.js(theme)
    t.check(light[0] == "light" and light[2] != dark[2], "Hell gilt sofort, auch für die Statusleiste", [dark, light])
    app.reload()
    t.equal(app.js(theme)[0], "light", "bleibt nach dem Neustart")
    app.tab("tab-settings")
    app.click("[data-theme-choice='auto']")
    themes = []
    for scheme in ("dark", "light"):
        app.page.emulate_media(color_scheme=scheme)
        app.until(f"() => document.documentElement.dataset.theme === {scheme!r}")
        themes.append(app.js(theme)[0])
    t.equal(themes, ["dark", "light"], "Automatisch folgt dem Gerät")
    app.click("[data-theme-choice='dark']")

    colors = set()
    for name in ("alpine-navy", "aurora", "alpenglow", "glacier", "obsidian", "auto"):
        app.click(f"[data-bg-theme='{name}']")
        app.pause(60)
        colors.add(app.js("() => getComputedStyle(document.documentElement).getPropertyValue('--page-top').trim()"))
        t.check(app.js("() => document.documentElement.dataset.bgTheme") == name and app.all("#bg-theme-chips [aria-pressed='true']").count() == 1, f"Hintergrund {name}")
    t.check(len(colors) >= 5, "jeder Hintergrund hat eine eigene Farbe", colors)
    before = app.js("() => document.getElementById('calm-background-toggle').checked")
    app.all("#calm-background-toggle").set_checked(not before)
    app.reload()
    t.equal(app.js("() => document.getElementById('calm-background-toggle').checked"), not before, "ruhiger Hintergrund bleibt gespeichert")

    t.section("Bereiche")
    app.tab("tab-settings")
    for target in ("settings-sec-offline", "settings-sec-notifications", "settings-sec-legal", "settings-sec-display"):
        app.all(f"[data-settings-target='{target}']").scroll_into_view_if_needed()
        app.click(f"[data-settings-target='{target}']")
        app.wait(f"() => {{ const r = document.getElementById('{target}').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight - 120; }}")
        t.check(True, f"Sprung zu {app.text(f'#{target} h2')}")
    t.close(app)


def test_pollen(t):
    services = Services()
    services.pollen = {"hazel": {0: 5}, "alder": {0: 80, 1: 80}, "birch": {}}
    app = t.open(PHONE, services=services)
    app.tab("tab-settings")
    t.section("Pollen")
    t.equal(app.all("#pollen-allergen-chips [aria-pressed='true']").count(), 5, "alle fünf Allergene gewählt")
    app.click("[data-pollen-preset='spring']")
    pressed = "() => [...document.querySelectorAll('#pollen-allergen-chips [aria-pressed=true]')].map((c) => c.dataset.allergen)"
    t.equal(app.js(pressed), ["alder", "birch"], "Schnellauswahl Frühblüher")
    app.click("[data-allergen='alder']")
    app.click("[data-allergen='birch']")
    t.equal(app.js(pressed), ["birch"], "das letzte Allergen lässt sich nicht abwählen")
    app.click("#pollen-sens-sensitive")
    app.reload()
    app.tab("tab-settings")
    t.equal([app.js(pressed), app.js("() => document.getElementById('pollen-sens-sensitive').getAttribute('aria-pressed')")], [["birch"], "true"], "Auswahl und Empfindlichkeit bleiben")
    card = "() => document.getElementById('air-quality-card').textContent"
    t.check("Luft und Pollen" in app.js(card), "eingeschaltet heißt die Karte „Luft und Pollen“")
    app.all("#pollen-toggle").set_checked(False)
    app.pause(200)
    t.check(not app.visible("#pollen-profile-panel"), "ausgeschaltet sind die Einzelheiten weg")
    t.check("Pollen" not in app.js(card) and "Luft" in app.js(card), "und die Karte zur Luft nennt sofort keine Pollen mehr", app.js(card))
    asked = len([u for u in services.requests if "pollen" in u])
    app.reload()
    t.check(len([u for u in services.requests if "pollen" in u]) == asked, "ausgeschaltet fragt die App keine Pollen ab")
    t.equal(app.js("() => document.getElementById('map-overlay-pollen-btn').hidden"), True, "und die Karte bietet keinen Pollenflug an")
    t.close(app)


def test_offline(t):
    services = Services()
    flight_mode = "Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !sessionStorage.getItem('flugmodus') });"
    app = t.open(PHONE, services=services, storage={"best_weather_favorites_v4": FAVORITES}, init=flight_mode)
    t.section("Daten für unterwegs")
    app.wait("() => !document.getElementById('offline-use-btn').hidden")
    t.check(re.fullmatch(r"Ohne Empfang nutzbar bis \w\w, \d+\.\d+\.", app.text("#offline-use-text")), "die Übersicht nennt den Tag", app.text("#offline-use-text"))
    app.click("#places-menu-btn")
    app.wait("() => document.querySelectorAll('.my-place-status:not(:empty)').length === document.querySelectorAll('.my-place').length")
    row = app.all(".my-place").filter(has_text="Zugspitze")
    t.check("Nur mit Empfang" in row.inner_text(), "ein nie geöffneter Favorit ist nicht gespeichert", row.inner_text())
    row.locator(".my-place-load").focus()
    app.press("Enter")
    app.wait("() => [...document.querySelectorAll('.my-place')].some((r) => r.textContent.includes('Zugspitze') && r.textContent.includes('Offline bis'))")
    t.check(app.js("() => document.activeElement.matches('.my-place-load')"), "der Fokus bleibt nach dem Laden auf dem Knopf")
    t.equal(len(database(app, "weather")), 2, "geladen wird nur der angetippte Ort")
    app.press("Escape")
    app.tab("tab-settings")
    app.wait("() => document.getElementById('offline-pack-status').textContent.startsWith('2 Orte gespeichert')")
    details = app.text("#offline-pack-details")
    t.check("Kempten (Allgäu)" in details and "Zugspitze" in details and "10 Tage Vorhersage" in details, "aktueller Ort und Favorit gespeichert", details)
    t.check("belegt" in app.text("#offline-pack-size"), "belegter Platz", app.text("#offline-pack-size"))
    app.click("#offline-ttl-group [data-ttl-hours='24']")
    t.equal(saved(app, "best_weather_offline_ttl_hours"), "24", "Aufbewahren gespeichert")

    services.offline = True
    asked = len(services.requests)
    app.js("() => sessionStorage.setItem('flugmodus', '1')")
    app.reload()
    app.pause(800)
    t.equal(len(services.requests), asked, "im Flugmodus versucht die App keine Abfragen")
    t.equal(app.text("#hero-current-temp"), "9", "ohne Empfang erscheint die gespeicherte Vorhersage")
    t.check(app.visible("#header-offline-pill") and app.js("() => document.getElementById('header-offline-text').textContent") == "Offline · 13:20", "Hinweis mit Stand in der Kopfzeile", app.js("() => document.getElementById('header-offline-text').textContent"))
    app.tab("tab-settings")
    t.equal(app.text("#connection-status"), "Keine Verbindung · Stand 13:20 Uhr", "Zeile „Verbindung“ nennt den Stand")
    app.click("#places-menu-btn")
    row = app.all(".my-place").filter(has_text="Zugspitze")
    row.locator(".my-place-load").click()
    app.pause(200)
    t.check("Laden geht nur mit Empfang" in row.inner_text(), "Laden ohne Empfang wird erklärt", row.inner_text())
    app.press("Escape")
    app.tab("tab-overview")
    t.check(app.text("#offline-use-text").startswith("Gespeichertes Wetter, gilt bis"), "ohne Empfang sagt die Zeile, wie lange das Gespeicherte gilt", app.text("#offline-use-text"))
    app.tab("tab-settings")
    services.offline = False
    app.js("() => { sessionStorage.removeItem('flugmodus'); window.dispatchEvent(new Event('online')); }")
    app.wait("() => document.getElementById('connection-status').textContent.startsWith('Verbunden')")
    t.check(not app.visible("#header-offline-pill"), "mit Empfang verschwindet der Hinweis")

    app.click("#offline-pack-clear-btn")
    app.click(".confirm-box .action-btn-secondary")
    t.check(database(app, "weather"), "Abbrechen löscht nichts")
    app.click("#offline-pack-clear-btn")
    app.click(".confirm-box .action-btn-danger")
    app.wait("() => document.getElementById('offline-pack-status').textContent.startsWith('Noch kein Ort')")
    t.check(not database(app, "weather") and saved(app, "best_weather_favorites_v4") == FAVORITES, "Löschen leert nur das Wetter, Favoriten bleiben")
    t.check(not app.js("() => document.getElementById('offline-use-btn').checkVisibility()"), "danach verspricht die Übersicht nichts mehr")
    t.close(app)


def test_offline_hint(t):
    t.section("Hinweis auf das Speichern, Löschen nach Ablauf")
    shown = "() => document.getElementById('offline-hint').checkVisibility()"
    app = t.open(PHONE, storage={"best_weather_favorites_v4": FAVORITES})
    app.wait(shown)
    app.reload()
    app.wait(shown)
    t.check(True, "ohne Antippen bleibt er auch nach dem Neustart")
    app.click("#offline-hint-more")
    t.check(app.visible("#settings-sec-offline"), "„Mehr dazu“ führt zu den Einstellungen")
    app.reload()
    app.wait("() => !document.getElementById('offline-use-btn').hidden")
    t.check(not app.js(shown), "danach kommt er nicht wieder")
    # Auf einer Seite ohne App, denn sie räumt auch nach jedem Speichern auf
    app.page.goto(f"{app.url}/privacy.html")
    app.js("""() => new Promise((done) => { const open = indexedDB.open('BestWeatherAlpineDB'); open.onsuccess = () => {
      const store = open.result.transaction('weather', 'readwrite').objectStore('weather');
      const all = store.getAll(); all.onsuccess = () => { const old = all.result[0];
        store.put({ ...old, id: 'alt', timestamp: old.timestamp - 8 * 86400000 }).onsuccess = () => { open.result.close(); done(); }; }; }; })""")
    t.equal(len(database(app, "weather")), 2, "ein alter Ort liegt im Speicher")
    app.start()
    app.pause(500)
    t.equal(len(database(app, "weather")), 1, "beim nächsten Start ist er gelöscht")
    t.close(app)


def test_sources(t):
    app = t.open(DESKTOP)
    app.tab("tab-settings")
    t.section("Quellen und Rechtliches")
    app.click("#settings-open-networks-btn")
    app.wait("() => document.querySelectorAll('#source-groups li').length > 10")
    names = app.text("#source-groups")
    for name in ("Open-Meteo", "Deutscher Wetterdienst", "GeoSphere Austria", "OpenStreetMap", "OpenFreeMap", "SLF", "Copernicus", "Leaflet"):
        t.check(name in names, f"nennt {name}")
    t.check("Aktuelle Vorhersage: Open-Meteo" in app.text("#sources-current-forecast") and "Kempten" in app.text("#active-routing-badge").title(), "aktuelle Quelle und Messstation", [app.text("#sources-current-forecast"), app.text("#active-routing-badge")])
    links = app.js("() => [...document.querySelectorAll('#source-groups a')].filter((a) => !a.href.startsWith('https://') || a.rel !== 'noopener noreferrer').map((a) => a.href)")
    t.equal(links, [], "alle Verweise verschlüsselt und ohne Rückverweis")
    app.js("() => { const d = document.querySelector('#source-groups details[data-file]'); d.open = true; }")
    app.wait("() => document.querySelector('#source-groups details[data-file] pre').textContent.length > 2000")
    t.check("Leaflet" in app.js("() => document.querySelector('#source-groups details[data-file] pre').textContent"), "Lizenztexte der Bibliotheken liegen bei")
    app.click("#networks-back-btn")
    t.check(app.js("() => window.state.activeTab") == "tab-settings", "Zurück führt in die Einstellungen")

    for link, heading in (("#legal-privacy-link", "Datenschutz"), ("#legal-terms-link", "Nutzungshinweise"), ("#legal-imprint-link", "Impressum"), ("#legal-support-link", "Hilfe")):
        app.tab("tab-settings")
        app.click(link)
        app.page.wait_for_load_state("domcontentloaded")
        app.pause(200)
        title = app.js("() => { const id = location.hash.slice(1); const part = id && document.getElementById(id); return (part || document.querySelector('h1')).textContent.slice(0, 200) + (id && !part ? ' FEHLT' : ''); }")
        t.check(heading in title and "FEHLT" not in title, f"{heading} öffnet sich", title)
        app.page.go_back()
        app.wait("() => !!window.loadLocation && document.getElementById('hero-current-temp').textContent !== '–'")
    t.close(app)


def test_delete_all(t):
    app = t.open(PHONE, storage={"best_weather_favorites_v4": FAVORITES, "fremde_seite": "bleibt"})
    app.tab("tab-settings")
    t.section("Alle App-Daten löschen")
    app.click("[data-theme-choice='light']")
    app.click("#delete-all-data-btn")
    t.check("Favoriten, Touren, Einstellungen" in app.text(".confirm-box"), "fragt vorher nach", app.text(".confirm-box"))
    app.press("Escape")
    t.check(not app.visible(".confirm-box") and saved(app, "best_weather_favorites_v4") == FAVORITES, "Escape bricht ab")
    app.click("#delete-all-data-btn")
    app.click(".confirm-box .action-btn-danger")
    app.wait("() => window.state && window.state.activeTab === 'tab-overview' && document.documentElement.dataset.theme === 'dark'")
    app.pause(600)
    left = app.js(STORE)
    t.check(not [k for k in left if "favor" in k or "theme" in k or "last_" in k], "Favoriten, Einstellungen und Standort sind weg", left)
    t.check(not database(app, "device_favorites") and not database(app, "tours"), "auch in der Datenbank")
    t.equal(saved(app, "fremde_seite"), "bleibt", "Daten anderer Seiten unter derselben Adresse bleiben")
    t.check(app.visible("#first-place-card"), "die App fragt wieder nach dem ersten Ort")
    t.close(app)


OLD_DATABASE = """
if (!sessionStorage.getItem('old-db')) {
  sessionStorage.setItem('old-db', '1');
  const request = indexedDB.open('BestWeatherAlpineDB', 5);
  request.onupgradeneeded = () => {
    const db = request.result;
    db.createObjectStore('tours', { keyPath: 'id' });
    db.createObjectStore('gpx_raw', { keyPath: 'id' });
    db.createObjectStore('weather', { keyPath: 'id' }).createIndex('timestamp', 'timestamp');
    db.createObjectStore('meta', { keyPath: 'key' });
    db.createObjectStore('device_favorites', { keyPath: 'deviceId' });
    db.createObjectStore('map_tiles', { keyPath: 'key' }).createIndex('timestamp', 'timestamp');
  };
  request.onsuccess = () => {
    const db = request.result;
    const tx = db.transaction(['tours', 'gpx_raw', 'weather', 'device_favorites'], 'readwrite');
    tx.objectStore('tours').put({ id: 'current_tour', tourName: 'Alte Tour', timestamp: 1, track: {} });
    tx.objectStore('gpx_raw').put({ id: 'current_tour', xml: GPX });
    tx.objectStore('weather').put({ id: 'alt', timestamp: 1 });
    tx.objectStore('device_favorites').put({ deviceId: 'alt', favorites: FAVORITES, updatedAt: 1 });
    tx.oncomplete = () => db.close();
  };
}
"""


def test_upgrade(t):
    t.section("Umzug alter Daten")
    points = "".join(f'<trkpt lat="{47.41 + i * 0.001:.4f}" lon="{10.3 + i * 0.001:.4f}"><ele>{900 + i * 20}</ele></trkpt>' for i in range(30))
    gpx = f'<gpx version="1.1"><trk><name>Alte Tour</name><trkseg>{points}</trkseg></trk></gpx>'
    app = t.open(PHONE, start=False, storage={"bw_l2_alt": "x"})
    app.page.goto(f"{app.url}/privacy.html")
    app.js("() => {" + OLD_DATABASE.replace("GPX }", f"{json.dumps(gpx)} }}").replace("FAVORITES,", f"{FAVORITES},") + "}")
    app.pause(500)
    app.start()
    app.pause(800)
    t.check("Zugspitze" in app.js("() => window.state.favorites.map((p) => p.name)"), "Favoriten einer früheren Version bleiben", app.js("() => window.state.favorites"))
    t.equal([k for k in app.js(STORE) if k.startswith("bw_l2_")], [], "Reste früherer Versionen sind entfernt")
    app.tab("tab-sports")
    app.wait("() => document.getElementById('sports-active-tour-title').textContent.includes('Alte Tour')")
    t.check(True, "die letzte Tour einer früheren Version öffnet sich")
    t.equal(database(app, "gpx_raw"), None, "alte Tabellen sind weg")
    t.close(app)


def test_hosts(t):
    """Beim Lesen der Einstellungen fließt nichts nach außen."""
    app = t.open(PHONE, place=KEMPTEN)
    app.pause(500)
    before = len(app.services.requests)
    app.tab("tab-settings")
    app.pause(800)
    t.section("Einstellungen öffnen")
    t.equal([urlsplit(u).netloc for u in app.services.requests[before:]], [], "löst keine Abfrage aus")
    t.close(app)


def run(t):
    test_display(t)
    test_pollen(t)
    test_offline(t)
    test_offline_hint(t)
    test_sources(t)
    test_delete_all(t)
    test_upgrade(t)
    test_hosts(t)


main("Einstellungen", run)
