"""
Gemeinsame Bausteine der Browser-Tests: Testserver, App mit festen Antworten öffnen, Prüfungen zählen

Jede Suite ist ein eigenes Programm mit `main("Name", run)`. Nach den eigenen Prüfungen folgen immer dieselben: keine Fehler im
Protokoll, keine gesperrten Adressen, keine unbekannten Abfragen und kein Standort, der genauer als nötig weitergegeben wurde.

BW_ROOT=dist-web  prüft den fertigen Bau statt der Quelldateien
BW_ENGINE=webkit  prüft mit der Technik von Safari, wenn sie für Playwright installiert ist
BW_FONT=Verdana   prüft mit breiterer Schrift und ohne Silbentrennung, wie auf Geräten ohne die von Apple und in der CI
"""

import functools
import http.server
import os
import re
import sys
import threading
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(Path(__file__).resolve().parent))
from services import KEMPTEN, NOW, Services  # noqa: E402

PHONE = (402, 874)
DESKTOP = (1440, 900)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def parse_request(self):
        # Chromium hält Verbindungen auf Vorrat, die es noch vor dem Ausfall geöffnet hat
        if self.server.is_down:
            self.close_connection = True
            return False
        return super().parse_request()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass


class Server(http.server.ThreadingHTTPServer):
    request_queue_size = 128  # sonst brechen gleichzeitige Ladevorgänge ab
    daemon_threads = True
    is_down = False  # gibt den Port nicht frei, sonst bekäme ihn eine andere Suite

    def verify_request(self, request, client_address):
        return not self.is_down

    def handle_error(self, request, client_address):
        pass


def start_server(root=None):
    """Startet einen Server auf einem freien Port und gibt ihn zurück."""
    folder = Path(root or os.environ.get("BW_ROOT") or ROOT)
    handler = functools.partial(QuietHandler, directory=str(folder if folder.is_absolute() else ROOT / folder))
    server = Server(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


# Die Textgröße des Geräts liest core/pageStart.js aus einem Hilfselement. Nur so bleibt sie in beiden Engines stehen: Eine direkt an <html>
# gesetzte Größe überschreibt die App in der Technik von Safari wieder mit der des Rechners.
DEVICE_TEXT_SIZE = """
  window.__textScale = %s;
  const supports = CSS.supports.bind(CSS);
  CSS.supports = (...args) => args[1] === '-apple-system-body' || supports(...args);
  const readStyle = window.getComputedStyle.bind(window);
  window.getComputedStyle = (el, ...rest) => (el.style?.top === '-9999px' ? { fontSize: `${17 * window.__textScale}px` } : readStyle(el, ...rest));
"""

# Mit 404 antworten diese Dienste für Orte außerhalb ihres Landes oder ohne Station in der Nähe
NORMAL_LOGS = [r"status of 404 .*(api\.brightsky\.dev/(alerts|current_weather)|warnungen\.zamg\.at/)"]

# Sammelt Verstöße gegen die Sicherheitsregeln der Seite
WATCH_CSP = "window.__blocked = []; document.addEventListener('securitypolicyviolation', (e) => window.__blocked.push(e.effectiveDirective + ' ' + e.blockedURI));"


# Ruhe heißt: kein Umbau der Seite, keine endliche Animation und kein Scrollen mehr
SETTLE = """([quietMs, maxMs]) => new Promise((done) => {
  const start = performance.now();
  let [last, scroll] = [start, window.scrollY];
  const watcher = new MutationObserver(() => { last = performance.now(); });
  watcher.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const check = () => {
    const now = performance.now();
    const isMoving = document.getAnimations().some((a) => a.playState === 'running' && Number.isFinite(a.effect?.getComputedTiming().endTime));
    if (isMoving || window.scrollY !== scroll) [last, scroll] = [now, window.scrollY];
    if (now - last < quietMs && now - start < maxMs) { setTimeout(check, 20); return; }
    watcher.disconnect();
    done();
  };
  check();
})"""


class App:
    """Eine geöffnete App. Kurze Namen für das, was die Prüfungen ständig brauchen."""

    def __init__(self, suite, context, page, services, url):
        self.suite, self.context, self.page, self.services, self.url = suite, context, page, services, url
        self.errors, self.logs = [], []
        self.allowed_logs = []
        # Bei langen Adressen steht der Grund erst am Ende
        shorten = lambda text: text if len(text) <= 300 else f"{text[:200]} … {text[-100:]}"  # noqa: E731
        # WebKit meldet abgebrochene Abrufe auch als Seitenfehler: wie Konsolenmeldungen behandeln
        page.on("pageerror", lambda e: (self.logs if "due to access control checks" in str(e) else self.errors).append(shorten(str(e))))
        page.on("console", lambda m: self.logs.append(f"{shorten(m.text)} {m.location.get('url', '')}") if m.type == "error" else None)

    def start(self, query="", place=None):
        self.page.goto(f"{self.url}/index.html{query}", wait_until="domcontentloaded")
        self.wait("() => !!window.loadLocation && !!window.state?.weatherData")
        if place:
            self.load(place)
        return self

    def reload(self):
        self.page.reload(wait_until="domcontentloaded")
        self.wait("() => !!window.loadLocation && !!window.state?.weatherData")

    def load(self, place):
        self.js("(place) => window.loadLocation(place, { forceRefresh: true })", place)
        self.wait(f"() => document.getElementById('hero-location-name').textContent.includes({place['name']!r})")
        self.pause(150)

    def js(self, code, arg=None):
        return self.page.evaluate(code, arg)

    def wait(self, code, timeout=15000):
        return self.page.wait_for_function(code, timeout=timeout)

    def until(self, code, timeout=6000):
        """Wie wait, meldet aber False statt abzubrechen."""
        try:
            self.page.wait_for_function(code, timeout=timeout)
            return True
        except Exception:
            return False

    def pause(self, ms):
        self.page.wait_for_timeout(ms)

    def settle(self, quiet=100, most=2000):
        """Wartet, bis sich an der Seite nichts mehr ändert; viel kürzer als eine feste Pause und auf langsamen Rechnern trotzdem sicher."""
        self.js(SETTLE, [quiet, most])

    def frames(self, count=3):
        """Wartet auf fertige Bilder; für Anzeigen, die sich dauernd bewegen und deshalb nie ruhen."""
        self.js("async (count) => { for (let i = 0; i < count; i++) await new Promise((done) => requestAnimationFrame(done)); }", count)

    def reach(self, condition, most=5000):
        """Wartet, bis eine Bedingung in Python gilt, etwa eine Zahl von Abfragen. Liefert, ob sie gilt."""
        for _ in range(most // 50):
            if condition():
                return True
            self.pause(50)
        return bool(condition())

    def set_text_scale(self, scale):
        """Ändert die Textgröße des Geräts bei offener App. Vorher mit `text_scale` geöffnet."""
        self.js("(scale) => { window.__textScale = scale; window.dispatchEvent(new Event('resize')); }", scale)
        self.check_text_scale(scale)

    def check_text_scale(self, scale):
        size = self.js("() => parseFloat(getComputedStyle(document.documentElement).fontSize)")
        if abs(size - 16 * scale) > 0.2:
            self.suite.check(False, f"Textgröße {scale * 100:.0f} % gilt in der App", f"{size} px")

    def all(self, selector):
        return self.page.locator(selector)

    def text(self, selector):
        """Sichtbarer Text, Leerraum zusammengefasst; leer, wenn es das Element nicht gibt."""
        found = self.page.locator(selector).first
        return re.sub(r"\s+", " ", found.inner_text().replace("\u00ad", "")).strip() if found.count() else ""

    def visible(self, selector):
        return self.page.locator(selector).first.is_visible()

    def click(self, selector):
        self.page.locator(selector).first.click()

    def press(self, key):
        self.page.keyboard.press(key)

    def tab(self, name):
        """Reiter über die sichtbare Leiste wählen, wie es ein Mensch täte."""
        for selector in (f"#mobile-bottom-nav [data-tab='{name}']", f".main-tab-bar [data-tab='{name}']"):
            button = self.page.locator(selector).first
            if button.count() and button.is_visible():
                button.click()
                break
        else:
            raise AssertionError(f"Kein sichtbarer Knopf für {name}")
        self.wait(f"() => document.getElementById({name!r}).classList.contains('active')")
        self.settle(50)

    def shot(self, name):
        folder = os.environ.get("BW_SHOTS")
        if folder:
            Path(folder).mkdir(parents=True, exist_ok=True)
            self.page.screenshot(path=str(Path(folder) / f"{name}.png"))


def is_map_lattice(query):
    """Feste Rasterpunkte des Wettermodells (features/map/modelGrid.js): 0,125° Breite und 0,1875° Länge, gleich für alle."""
    values = [[float(n) for v in query.get(key, []) for n in v.split(",")] for key in ("latitude", "longitude")]
    return all(values) and all((n / step).is_integer() for numbers, step in zip(values, (0.125, 0.1875)) for n in numbers)


def precise_positions(urls):
    """Adressen, die einen Ort genauer als auf rund 100 m nennen, beim Pollen- und Luftdienst genauer als auf 1 km."""
    found = []
    for url in urls:
        parts = urlsplit(url)
        allowed = 2 if parts.netloc.startswith("air-quality") else 3
        query = parse_qs(parts.query)
        # Nah herangezoomt fragt die Karte oft nur einzelne Rasterpunkte nach
        if is_map_lattice(query):
            continue
        for key, values in query.items():
            if not re.fullmatch(r"lat|lon|latitude|longitude|point|bbox", key):
                continue
            numbers = [n for v in values for n in unquote(v).split(",")]
            # Das Raster der Karte liegt auf festen Sechzehntelgrad und verrät keinen Ort
            if len(numbers) > 5 and all((float(n) * 16).is_integer() for n in numbers):
                continue
            # Fünf Punkte um einen gerundeten Ort dienen der Hangneigung
            limit = 4 if parts.path.endswith("/elevation") and len(numbers) == 5 else allowed
            found += [f"{parts.netloc} {key}={n}" for n in numbers if "." in n and len(n.split(".")[1]) > limit]
    return found


def annotate(title, failures):
    """Rote Prüfungen als Meldung am CI-Lauf. Das Protokoll zeigt GitHub nur nach Anmeldung, die Meldungen jedem."""
    if os.environ.get("GITHUB_ACTIONS") != "true":
        return
    text = "\n".join(line[:600] for line in failures).replace("%", "%25").replace("\r", "%0D").replace("\n", "%0A")
    print(f"\n::error title={title.replace(',', ' ').replace(':', ' ')}::{text}", flush=True)


# Andere Schrift und keine Silbentrennung: Chromium hat auf Linux kein deutsches Wörterbuch
OTHER_FONT = """document.addEventListener('DOMContentLoaded', () => {
  document.documentElement.style.setProperty('--font-main', '%s');
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('* { hyphens: manual !important; }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
});"""


class Suite:
    def __init__(self, title, playwright, channel=None, engine="chromium"):
        self.title, self.playwright = title, playwright
        self.engine = os.environ.get("BW_ENGINE") or engine
        self.passed, self.failed, self.apps, self.servers = 0, [], [], []
        self.details = []
        self.browser = getattr(playwright, self.engine).launch(channel=channel if self.engine == "chromium" else None)

    def section(self, name):
        print(f"\n{name}", flush=True)

    def check(self, ok, label, detail=""):
        if ok:
            self.passed += 1
            print(f"  ✓ {label}", flush=True)
        else:
            line = f"{label}{f' → {detail}' if detail != '' else ''}"
            self.failed.append(label)
            self.details.append(line)
            print(f"  ✗ {line}", flush=True)
        return bool(ok)

    def equal(self, actual, expected, label):
        return self.check(actual == expected, label, f"{actual!r} statt {expected!r}")

    def open(self, viewport=PHONE, services=None, storage=None, init="", start=True, query="", place=None, root=None, text_scale=None, **options):
        """
        Öffnet die App in einem frischen Profil. `storage` sind Einträge, die schon vor dem Start gespeichert sind,
        `text_scale` ist die Textgröße aus den Einstellungen des Geräts (1 = normal).
        """
        server = start_server(root)
        self.servers.append(server)
        services = services or Services()
        is_phone = min(viewport) < 700
        context = self.browser.new_context(**{
            "viewport": {"width": viewport[0], "height": viewport[1]}, "locale": "de-DE", "timezone_id": "Europe/Berlin", "service_workers": "block",
            "has_touch": is_phone or viewport[0] < 1100, **options,
        })
        context.set_default_timeout(8000)
        context.clock.install(time=NOW)
        services.install(context)
        context.add_init_script(WATCH_CSP)
        if storage:
            items = "".join(f"if (localStorage.getItem({k!r}) === null) localStorage.setItem({k!r}, {v!r});" for k, v in storage.items())
            context.add_init_script(f"if (!sessionStorage.getItem('bw-test')) {{ sessionStorage.setItem('bw-test', '1'); {items} }}")
        if init:
            context.add_init_script(init)
        if text_scale:
            context.add_init_script(DEVICE_TEXT_SIZE % text_scale)
        if os.environ.get("BW_FONT"):
            context.add_init_script(OTHER_FONT % os.environ["BW_FONT"])
        app = App(self, context, context.new_page(), services, f"http://127.0.0.1:{server.server_port}")
        self.apps.append(app)
        if not start:
            return app
        app.start(query, place)
        if text_scale:
            app.check_text_scale(text_scale)
        return app

    def close(self, app):
        """Schließt die App und prüft, was für jede gilt."""
        if app not in self.apps:
            return
        self.apps.remove(app)
        try:
            blocked = app.js("() => window.__blocked || []")
        except Exception:
            blocked = []
        app.context.close()
        logs = [m for m in app.logs if not any(re.search(p, m) for p in NORMAL_LOGS + app.allowed_logs)]
        self.check(not app.errors and not logs, "keine Fehler im Protokoll", app.errors + logs)
        self.check(not blocked, "keine gesperrten Adressen", blocked[:5])
        self.check(not app.services.unknown, "nur bekannte Abfragen", app.services.unknown[:5])
        self.check(not precise_positions(app.services.requests), "Standorte höchstens auf 100 m genau", precise_positions(app.services.requests)[:5])

    def finish(self):
        for app in list(self.apps):
            self.close(app)
        self.browser.close()
        for server in self.servers:
            server.shutdown()
        total = self.passed + len(self.failed)
        print(f"\n{self.title}: {self.passed} von {total} Prüfungen bestanden" + (f"\nNicht bestanden: {'; '.join(self.failed)}" if self.failed else ""), flush=True)
        if self.failed:
            annotate(self.title, self.details)
        return 1 if self.failed or not total else 0


def main(title, run, channel=None, engine="chromium"):
    """`channel="chromium"` startet den vollständigen Browser, weil der sparsame keine Mitteilungen anzeigt."""
    with sync_playwright() as playwright:
        suite = Suite(title, playwright, channel, engine)
        try:
            run(suite)
        except Exception as err:  # Ein Abbruch zählt als Fehler, die übrigen Prüfungen bleiben sichtbar
            suite.check(False, "Ablauf ohne Abbruch", f"{type(err).__name__}: {str(err)[:600]}")
        code = suite.finish()
    sys.exit(code)


__all__ = ["App", "Suite", "main", "start_server", "PHONE", "DESKTOP", "KEMPTEN", "NOW", "ROOT", "Services"]
