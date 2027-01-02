"""
Alle Zielgeräte: jeder Bereich und die wichtigsten Fenster in Dunkel mit normaler und in Hell mit größter Schrift

Geprüft wird, ob das Gerät richtig erkannt ist, nichts breiter ist als der Bildschirm, nichts abgeschnitten ist oder übereinanderliegt,
Knöpfe groß genug sind und die Leiste unten nichts verdeckt. Vor jedem „push ios“ Pflicht (AGENTS.md).

python3 tests/e2e/visual_matrix.py             alle Geräte, mehrere zugleich
python3 tests/e2e/visual_matrix.py "iPad"      nur dieses Gerät
Die Bilder liegen danach im Ordner BW_SHOTS oder in einem neuen Ordner, der am Ende genannt wird.
"""

import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from app import KEMPTEN, Services, main
from services import alert

CHECK = (Path(__file__).resolve().parent / "layout.js").read_text()
# Name: Breite, Höhe, erwartetes Profil, Zusatz der Adresse. Apple-Geräte laufen in der Technik von Safari, denn auch jede App zeigt dort
# ihre Seiten damit an; die übrigen in der von Chrome.
APPLE = {
    "iPhone SE vergrößert": (320, 568, "phone-compact", ""),
    "iPhone SE": (375, 667, "phone-compact", ""),
    "iPhone": (393, 852, "phone-compact", ""),
    "iPhone Pro": (402, 874, "phone-compact", ""),
    "iPhone Pro Max": (440, 956, "phone-compact", ""),
    "iPhone SE quer": (667, 375, "phone-landscape", ""),
    "iPhone Pro quer": (874, 402, "phone-landscape", ""),
    "iPhone Pro Max quer": (956, 440, "phone-landscape", ""),
    "iPhone Duo außen": (466, 678, "duo-outer", ""),
    "iPhone Duo innen": (890, 626, "duo-inner", ""),
    "iPhone Duo innen hoch": (626, 890, "duo-inner", ""),
    "iPhone Duo Buch": (890, 626, "duo-book", "?posture=duo-book"),
    "iPhone Duo Tisch": (626, 890, "duo-tabletop", "?posture=duo-tabletop"),
    "iPhone Duo Zelt": (626, 890, "duo-tent", "?posture=duo-tent"),
    "iPad mini": (744, 1133, "phone-compact", ""),
    "iPad": (1032, 1376, "ipad-regular", ""),
    "iPad quer": (1376, 1032, "mac-desktop", ""),
    "Mac klein": (1180, 800, "ipad-regular", ""),
    "Mac": (1440, 900, "mac-desktop", ""),
}
OTHERS = {
    "Android klein": (360, 740, "phone-compact", ""),
    "Android": (412, 915, "phone-compact", ""),
    "Android quer": (800, 360, "phone-landscape", ""),
    "Windows": (1920, 1080, "mac-desktop", ""),
}
DEVICES = {**APPLE, **OTHERS}
SUMMIT = {"name": "Zugspitze", "lat": 47.4211, "lon": 10.9853, "elevation": 2962, "country": "Deutschland", "isMountain": True}
TABS = {"tab-overview": "Übersicht", "tab-mountain": "Wetter Details", "tab-sports": "Sport", "tab-settings": "Einstellungen", "tab-networks": "Quellen"}
TAP = 44


# In der Buchhaltung darf auch kein Text im Falz liegen
FOLD = """() => {
  if (document.documentElement.dataset.deviceProfile !== 'duo-book') return null;
  const [left, width] = ['--bw-hinge-x', '--bw-hinge-w'].map((key) => parseFloat(getComputedStyle(document.documentElement).getPropertyValue(key)));
  return [left, left + width];
}"""


def problems(app, root, min_tap=0):
    return app.js(CHECK, {"root": root, "minTap": min_tap, "fold": app.js(FOLD) if root == ".tab-pane.active" else None})


def report(t, app, label, root, shot, min_tap=0):
    found = problems(app, root, min_tap)
    app.shot(shot)
    t.check(not found, label, "\n      " + "\n      ".join(found) if found else "")


def open_everything(app):
    """Klappt auf, was im Alltag jemand öffnet."""
    app.js("""() => {
      document.querySelectorAll('.tab-pane.active details:not([open])').forEach((d) => { d.open = true; });
      if (document.querySelector('.tab-pane.active')?.id !== 'tab-overview') return;
      document.querySelector('.daily-interactive-row')?.click();
      const more = document.getElementById('expert-mode-toggle-btn');
      if (more?.getAttribute('aria-expanded') === 'false') more.click();
    }""")
    app.settle(50)


def dock_at_end(app):
    """Am Ende der Seite: was die untere Leiste verdeckt und ihr Abstand zum Bildschirmrand"""
    app.js("() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })")
    app.settle(150)
    # core/dockAnchor.js schiebt die Leiste nach dem Scrollen für zwei Bilder um 1 px: erst in Ruhe messen
    hidden = app.js("""async () => {
      const dock = document.getElementById('mobile-bottom-nav');
      if (!dock?.checkVisibility()) return [null, null];
      const start = performance.now();
      const nextFrame = () => new Promise((done) => requestAnimationFrame(done));
      // Auch das Zurücksetzen läuft als Übergang: „Bewegung reduzieren“ macht ihn nur sehr kurz
      for (let calm = 0; calm < 3 && performance.now() - start < 5000;) {
        await nextFrame();
        calm = dock.style.getPropertyValue('--dock-nudge') || dock.getAnimations().length ? 0 : calm + 1;
      }
      const { top, bottom } = dock.getBoundingClientRect();
      const last = [...document.querySelectorAll('.tab-pane.active :is(.glass-card, button, p), .app-footer')].filter((el) => el.checkVisibility() && el.getBoundingClientRect().bottom > top + 1);
      return [last.length ? last[0].id || last[0].className || last[0].tagName : null, Math.round((innerHeight - bottom) * 10) / 10];
    }""")
    app.js("() => window.scrollTo({ top: 0, behavior: 'instant' })")
    return hidden


def test_tabs(t, app, device, look, min_tap):
    gaps = {}
    for tab, title in TABS.items():
        if tab == "tab-networks":
            app.js("() => window.switchTab('tab-networks')")
        else:
            app.tab(tab)
        if tab == "tab-sports":
            app.wait("() => window.state.sports.tour?.isCovered")
            app.settle(50)
        app.shot(f"{device} {look} {title} oben")
        open_everything(app)
        report(t, app, title, ".tab-pane.active", f"{device} {look} {title}", min_tap)
        covered, gaps[title] = dock_at_end(app)
        t.check(covered is None, f"{title}: unten verdeckt nichts die letzte Zeile", covered)
    # Auf Zehntel genau: Der Versatz, um den es geht, ist mindestens ein ganzer Bildpunkt
    known = [gap for gap in gaps.values() if gap is not None]
    t.check(len(known) in (0, len(gaps)) and max(known, default=0) - min(known, default=0) < 0.6, "Leiste unten steht überall gleich", gaps)


def test_header(t, app):
    found = problems(app, ".global-navbar") + (problems(app, "#mobile-bottom-nav") if app.visible("#mobile-bottom-nav") else [])
    t.check(not found, "Kopfzeile und Leiste", found)


def test_summit(t, app, device, look, min_tap):
    app.load(SUMMIT)
    app.tab("tab-mountain")
    app.settle(50)
    report(t, app, "Wetter Details am Berg", ".tab-pane.active", f"{device} {look} Berg", min_tap)
    app.load(KEMPTEN)


def test_windows(t, app, device, look):
    def window(title, root, opener):
        opener()
        app.settle(50)
        box = app.js("""(root) => { const r = [...document.querySelectorAll(`${root} .modal-card, ${root} [class*="card"]`)].find((el) => el.checkVisibility()).getBoundingClientRect();
          return [r.left >= -1, r.top >= -1, r.right <= innerWidth + 1, r.bottom <= innerHeight + 1]; }""", root)
        t.check(all(box), f"{title} passt auf den Bildschirm", box)
        report(t, app, title, root, f"{device} {look} {title}")
        app.press("Escape")
        app.settle(50)
        t.check(not app.visible(root), f"{title} schließt mit Escape")

    app.tab("tab-overview")
    app.js("() => { const row = document.querySelector('.daily-interactive-row'); if (row.getAttribute('aria-expanded') !== 'true') row.click(); }")
    app.settle(50)
    window("Fenster zum Tag", "#day-detail-modal", lambda: app.click(".inline-modal-launch-btn"))
    window("Fenster zum Wind", "#bento-detail-modal", lambda: app.click(".wind-card"))
    window("Mitteilungen", "#notif-modal-overlay", lambda: app.js("() => window.openNotificationModal()"))
    window("Meine Orte", "#places-menu", lambda: app.click("#places-menu-btn"))
    app.tab("tab-sports")
    window("Notruf", "#emergency-modal", lambda: app.click("#tab-sports [data-open-emergency]"))


def test_map_states(t, app, device, look, min_tap):
    """Beim Bedienen ändert sich, was in der Zeitleiste steht: jeder Zustand muss passen, nicht nur der erste."""
    app.click("#radar-play-btn")
    app.wait("() => window.state.map.radarPlaying")
    app.frames()
    report(t, app, "Karte beim Abspielen", "#tab-map", f"{device} {look} Karte spielt", min_tap)
    app.click("#radar-play-btn")
    if app.visible("#map-ranges"):
        app.click("#map-ranges [data-range-hours='48']")
        app.settle(150)
        report(t, app, "Karte mit 48 Stunden", "#tab-map", f"{device} {look} Karte 48 h", min_tap)
        app.click("#map-ranges [data-range-hours='3']")
    app.click("#map-layer-pill")
    app.settle(50)
    report(t, app, "Karte wählen", "#map-layer-drawer", f"{device} {look} Karte wählen", min_tap)
    app.press("Escape")
    app.settle(50)


def test_map(t, app, device, look, is_phone, min_tap):
    app.tab("tab-map")
    app.wait("() => !!window.state.map.instance")
    app.wait("() => window.state.map.unifiedRadarFrames.length > 10")
    app.settle(300, 3000)
    area = app.js("() => { const r = document.querySelector('#tab-map .leaflet-container').getBoundingClientRect(); return [r.width, r.height, innerWidth, innerHeight].map(Math.round); }")
    t.check(area[0] >= area[2] - 1 and area[1] >= area[3] - 1 if is_phone else area[1] >= min(420, 0.55 * area[3]), "Karte nutzt den Platz", area)
    parts = app.js("""() => { const box = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
      const [top, tools, dock, line] = ['.map-top', '.map-tools', '.map-dock', '.map-line'].map(box);
      const bar = document.querySelector('.main-tab-bar');
      return { dockOnScreen: dock.left >= -1 && dock.right <= innerWidth + 1 && dock.bottom <= innerHeight + 1,
        sliderUsable: line.right <= dock.right && line.right - line.left >= 120,
        toolsFree: tools.top >= top.bottom - 1 && tools.bottom <= dock.top + 1,
        cardVisible: document.querySelector('.map-left').clientHeight >= 60,
        tabsWhole: !bar.checkVisibility() || bar.scrollHeight <= bar.clientHeight + 1 }; }""")
    t.check(all(parts.values()), "Zeitleiste und Knöpfe der Karte passen ins Bild", parts)
    report(t, app, "Karte", "#tab-map", f"{device} {look} Karte", min_tap)
    test_map_states(t, app, device, look, min_tap)
    if not app.visible("#map-legend-card"):
        app.click("#map-legend-toggle-btn")
        app.settle(50)
    report(t, app, "Karte mit Legende", "#tab-map", f"{device} {look} Karte mit Legende", min_tap)


def test_clock(t, app, device, look):
    t.check(app.text("#bwt-temp-val") not in ("", "–"), "Tischuhr zeigt die Temperatur", app.text("#bwt-temp-val"))
    t.check(not app.visible(".mobile-bottom-nav"), "über der Tischuhr liegt keine Leiste")
    report(t, app, "Tischuhr", "#bw-tabletop-clock", f"{device} {look} Tischuhr")


def check_device(t, device):
    width, height, profile, query = DEVICES[device]
    is_phone = min(width, height) < 520
    largest = min(1.6, width / 300)
    for look, theme, scale in (("dunkel", "dark", 1), ("hell mit größter Schrift", "light", largest)):
        t.section(f"{device} ({width}×{height}), {look}")
        services = Services()
        # Heute Gelb, morgen Orange: Zeile und Ablauf in der Zehn-Tage-Liste, ohne den Hinweis ganz oben
        services.alerts = [alert("minor", "WINDBÖEN", 7, 2), alert("moderate", "SCHWERE STURMBÖEN", 45, 26)]
        # Hier zählt das fertige Bild; die Bewegungen prüfen die Suiten
        app = t.open((width, height), services=services, query=query, storage={"best_weather_theme": theme}, text_scale=scale, reduced_motion="reduce")
        app.settle(50)
        t.equal(app.js("() => document.documentElement.dataset.deviceProfile"), profile, "Gerät erkannt")
        if profile in ("duo-tabletop", "duo-tent"):
            test_clock(t, app, device, look)
            t.close(app)
            continue
        test_header(t, app)
        test_tabs(t, app, device, look, TAP if scale == 1 else 0)
        test_summit(t, app, device, look, TAP if scale == 1 else 0)
        test_windows(t, app, device, look)
        test_map(t, app, device, look, is_phone, TAP if scale == 1 else 0)
        t.close(app)


def run_all():
    shots = os.environ.get("BW_SHOTS") or tempfile.mkdtemp(prefix="best-weather-bilder-")
    env = {**os.environ, "BW_SHOTS": shots}

    def run_one(device):
        done = subprocess.run([sys.executable, __file__, device], env=env, capture_output=True, text=True)
        print(done.stdout + done.stderr, flush=True)
        return device if done.returncode else None

    # Die Prüfungen warten meist auf die Anzeige, deshalb genügt je Gerät ein halber Kern
    with ThreadPoolExecutor(max(2, min(6, (os.cpu_count() or 4) // 2))) as pool:
        failed = [device for device in pool.map(run_one, DEVICES) if device]
    print(f"Bilder: {shots}")
    print(f"Nicht in Ordnung: {', '.join(failed)}" if failed else f"Alle {len(DEVICES)} Geräte in Ordnung")
    return 1 if failed else 0


if __name__ == "__main__":
    if len(sys.argv) > 1:
        main(sys.argv[1], lambda t: check_device(t, sys.argv[1]), engine="webkit" if sys.argv[1] in APPLE else "chromium")
    sys.exit(run_all())
