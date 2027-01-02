"""Web-App mit Service Worker: Start ohne Netz, neue Versionen, Tourkarte und Push-Mitteilungen (prüft den fertigen Bau)"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

# Auch was der Service Worker selbst lädt, soll die festen Antworten bekommen
os.environ.setdefault("PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS", "1")
from app import PHONE, ROOT, main  # noqa: E402

BUILD = ROOT / os.environ.get("BW_ROOT", "dist-web")
IS_CHROMIUM = os.environ.get("BW_ENGINE", "chromium") == "chromium"
CACHES = """async () => {
  const out = {};
  for (const name of await caches.keys()) out[name] = (await (await caches.open(name)).keys()).map((request) => request.url);
  return out;
}"""
TOUR_MAP = "() => document.querySelectorAll('#sports-map-container .leaflet-terrain-pane canvas.leaflet-tile-loaded').length > 3"
NO_NETWORK = [r"ERR_INTERNET_DISCONNECTED|ERR_FAILED|ERR_EMPTY_RESPONSE|status of 503|Could not connect|offline|Failed to load resource|due to access control checks"]


def stamp(folder):
    """Schreibt Dateiliste und Kennung in den Service Worker, wie es der Bau am Ende tut."""
    subprocess.run(["node", str(ROOT / "scripts/generate-sw-manifest.mjs"), str(folder)], check=True, capture_output=True)


def copy_build(folder, name):
    target = Path(folder) / name
    shutil.copytree(BUILD, target)
    stamp(target)
    return target


def open_installed(t, build):
    """Öffnet die App und wartet, bis der Service Worker die Seite übernommen hat."""
    app = t.open(PHONE, root=build, service_workers="allow", permissions=["notifications"] if IS_CHROMIUM else [])
    app.wait("async () => !!(await navigator.serviceWorker.ready).active && !!navigator.serviceWorker.controller")
    app.pause(300)
    return app


def app_cache(app):
    return {name: urls for name, urls in app.js(CACHES).items() if name.startswith("best-weather-app-")}


def test_install_and_offline(t, build):
    app = open_installed(t, build)
    t.section("Erster Start speichert die App")
    listed = {path[1:] for path in json.loads(re.search(r"__BW_PRECACHE_MANIFEST = (.*);", (build / "sw.js").read_text()).group(1))}
    stored = app_cache(app)
    t.equal(len(stored), 1, "genau eine Version im Speicher")
    paths = {url.replace(app.url, "") for urls in stored.values() for url in urls}
    t.check(paths == listed, "vollständig und nichts darüber hinaus", sorted(paths ^ listed)[:5])
    needed = {"/index.html", "/privacy.html", "/support.html", "/manifest.json", "/logo.png"}
    t.check(needed <= paths, "auch Datenschutz und Hilfe", needed - paths)

    t.section("Zweiter Start")
    answers = []
    app.page.on("response", lambda r: answers.append((r.url, r.from_service_worker)))
    app.reload()
    app.pause(1500)
    own = [url.replace(app.url, "") for url, is_stored in answers if url.startswith(app.url) and not is_stored]
    t.check(not [path for path in own if not path.startswith(("/sw.js", "/version.json"))], "die App startet vom Gerät", own[:5])
    weather = [is_stored for url, is_stored in answers if "api.open-meteo.com" in url]
    t.check(not any(weather), "Wetterabfragen laufen am Service Worker vorbei", weather)

    t.section("Tourkarte")
    app.tab("tab-sports")
    t.check(app.until(TOUR_MAP), "zeigt das Gelände")
    # Das Speichern läuft nach dem Zeichnen weiter
    app.pause(800)

    t.section("Ohne Netz")
    app.allowed_logs = NO_NETWORK
    app.services.offline = True
    # In WebKit kennt der Flugmodus von Playwright keine Service Worker, dort bleibt nur der Server aus
    app.context.set_offline(IS_CHROMIUM)
    t.servers[-1].is_down = True
    before = app.text("#hero-current-temp")
    app.reload()
    app.pause(600)
    t.check(app.text("#hero-current-temp") == before and before != "", "startet mit dem gespeicherten Wetter", [before, app.text("#hero-current-temp")])
    if IS_CHROMIUM:
        t.check(app.visible("#header-offline-pill"), "nennt den fehlenden Empfang")
    for tab in ("tab-mountain", "tab-sports", "tab-settings", "tab-map"):
        app.tab(tab)
        t.check(app.until(f"() => [...document.querySelectorAll('#{tab} .glass-card, #{tab} .leaflet-container')].some((el) => el.getClientRects().length > 0)"), f"öffnet {tab}")
        if tab == "tab-sports":
            t.check(app.until(TOUR_MAP), "zeigt die gespeicherte Tourkarte")
    app.page.goto(f"{app.url}/privacy.html")
    t.check("Datenschutz" in app.text("h1"), "Datenschutzerklärung öffnet", app.text("h1"))
    app.page.goto(f"{app.url}/gibt-es-nicht.html")
    t.equal(app.text("h1"), "Keine Verbindung", "eine unbekannte Seite sagt, was los ist")
    app.context.set_offline(False)
    t.close(app)


def test_updates(t, build):
    app = open_installed(t, build)
    notice = "() => !!document.querySelector('#app-notice:not([hidden]) .app-notice-action')"
    first = list(app_cache(app))
    title = app.text("#daily-title")

    t.section("Gleicher Inhalt neu gebaut")
    before = (build / "sw.js").read_text()
    stamp(build)
    t.equal((build / "sw.js").read_text(), before, "behält seine Kennung")
    app.reload()
    app.pause(1200)
    t.check(not app.js(notice), "bietet keine neue Version an")

    t.section("Unvollständige neue Version")
    # Nebenan vorbereiten: Läge die gute Fassung auch nur kurz auf dem Server, könnte der Browser sie schon holen
    draft = copy_build(build.parent, "entwurf")
    page = draft / "index.html"
    page.write_text(page.read_text().replace(title, f"{title} neu"))
    stamp(draft)
    good = (draft / "sw.js").read_text()
    (build / "sw.js").write_text(good.replace('"./logo.png"', '"./logo.png","./fehlt.js"', 1))
    shutil.copy(page, build / "index.html")
    # Der Wechsel zur nächsten Seite bricht laufende Abfragen ab. Safari meldet das so
    app.allowed_logs = [r"fehlt\.js", r"status of 404 .*fehlt", r"due to access control checks"]
    app.reload()
    app.pause(2500)
    t.check(not app.js(notice) and app.text("#daily-title") == title, "die alte läuft heil weiter", app.text("#daily-title"))

    t.section("Neue Version")
    # Bis Version 0.71 lagen hier Bildkacheln der alten Tourkarte
    app.js("async () => (await caches.open('best-weather-picture-tiles')).put('https://a.tile.opentopomap.org/9/1/1.png', new Response('x'))")
    (build / "sw.js").write_text(good)
    app.reload()
    t.check(app.until(notice, 10000), "wird angeboten")
    t.equal([app.text("#app-notice p"), app.text("#daily-title")], ["Eine neue Version von Best Weather ist da.", title], "gilt aber erst nach Zustimmung")
    with app.page.expect_navigation():
        app.click(".app-notice-action")
    app.wait("() => !!window.loadLocation && !!window.state?.weatherData")
    app.pause(500)
    t.equal(app.text("#daily-title"), f"{title} neu", "„Jetzt laden“ schaltet um")
    now = list(app_cache(app))
    t.check(len(now) == 1 and now != first, "die alte Version ist gelöscht", [first, now])
    t.check("best-weather-picture-tiles" not in app.js(CACHES), "die Bildkacheln der alten Tourkarte sind weg", list(app.js(CACHES)))
    t.check(not app.js(notice), "danach kein weiterer Hinweis")
    t.close(app)


SHOWN = """async () => (await (await navigator.serviceWorker.ready).getNotifications()).map((n) => ({
  title: n.title, body: n.body, tag: n.tag, silent: n.silent, renotify: n.renotify, stays: n.requireInteraction, icon: n.icon.split('/').pop(), tab: n.data?.tab
}))"""


def test_push(t, build):
    app = open_installed(t, build)
    client = app.context.new_cdp_session(app.page)
    found = []
    client.on("ServiceWorker.workerRegistrationUpdated", lambda event: found.extend(event["registrations"]))
    client.send("ServiceWorker.enable")
    app.pause(500)
    registration = next(r["registrationId"] for r in found if r["scopeURL"].startswith(app.url))

    def push(message):
        known = {n["title"] for n in app.js(SHOWN)}
        data = message if isinstance(message, str) else json.dumps(message)
        client.send("ServiceWorker.deliverPushMessage", {"origin": app.url, "registrationId": registration, "data": data})
        app.pause(700)
        # Unter Last braucht der Browser länger. Beim Ersetzen ist die Mitteilung kurz ganz weg, und
        # laufen mehrere Browser zugleich, räumt macOS ältere Mitteilungen ab
        for _ in range(20):
            shown = {n["tag"] or n["title"]: n for n in app.js(SHOWN)}
            tag = None if isinstance(message, str) else message.get("tag")
            if tag in shown if tag else {n["title"] for n in shown.values()} - known:
                break
            app.pause(250)
        return shown

    t.section("Push-Mitteilungen")
    briefing = {"type": "briefing", "title": "Dein Tag in Kempten", "body": "3 bis 8 °C, trocken", "tag": "briefing-2026-11-24", "data": {"tab": "tab-overview"}}
    shown = push(briefing).get("briefing-2026-11-24", {})
    t.equal([shown.get(k) for k in ("title", "body", "icon", "silent", "stays")], ["Dein Tag in Kempten", "3 bis 8 °C, trocken", "icon-192.png", False, False], "Bericht mit Titel, Text und Symbol")
    shown = push(briefing).get("briefing-2026-11-24", {})
    t.equal([shown.get("silent"), shown.get("renotify")], [True, False], "dieselbe Mitteilung noch einmal bleibt stumm")
    shown = push({"type": "storm", "title": "Gewitter ab 14 Uhr", "body": "Kempten", "tag": "storm-1", "requireInteraction": True, "data": {"tab": "tab-map"}}).get("storm-1", {})
    t.equal([shown.get("stays"), shown.get("tab")], [True, "tab-map"], "eine Sturmwarnung bleibt stehen, bis sie jemand schließt")
    shown = push("kein JSON")
    t.check(any((n["title"], n["body"]) == ("Best Weather", "Es gibt neue Wetterdaten.") for n in shown.values()), "auch eine beschädigte Nachricht wird angezeigt", shown)

    t.section("In der App")
    app.js("() => window.openNotificationModal()")
    app.pause(400)
    feed = app.text("#notif-modal-overlay")
    t.check("Dein Tag in Kempten" in feed and "Gewitter ab 14 Uhr" in feed, "die Mitteilungen stehen in der Liste", feed[:300])
    app.press("Escape")
    app.pause(200)
    worker = app.context.service_workers[0]
    worker.evaluate("""async () => {
      for (const client of await self.clients.matchAll()) client.postMessage({ type: 'NOTIFICATION_OPENED', tab: 'tab-map', notifId: 'storm-1' });
    }""")
    t.check(app.until("() => document.getElementById('notif-modal-overlay').checkVisibility() && document.querySelector('.notif-feed-card[data-notif-id=\"storm-1\"]')?.classList.contains('is-highlighted')"), "Antippen öffnet zuerst die Mitteilungszentrale")
    t.check(app.js("() => document.getElementById('tab-overview').classList.contains('active')"), "Hintergrund-Tab bleibt unverändert")
    app.click('.notif-feed-card[data-notif-id="storm-1"]')
    t.check(app.until("() => document.getElementById('tab-map').classList.contains('active')"), "Tipp auf die Karte öffnet den passenden Bereich")
    t.close(app)


def run(t):
    if not (BUILD / "sw.js").exists():
        return t.check(False, f"{BUILD.name} fehlt. Bitte zuerst „npm run build:web“ ausführen.")
    with tempfile.TemporaryDirectory() as folder:
        test_install_and_offline(t, copy_build(folder, "offline"))
        test_updates(t, copy_build(folder, "update"))
        if IS_CHROMIUM:
            test_push(t, copy_build(folder, "push"))
    return None


if __name__ == "__main__":
    if sys.version_info < (3, 9):
        sys.exit("Benötigt Python 3.9 oder neuer")
    main("Ohne Netz und neue Versionen", run, channel="chromium")
