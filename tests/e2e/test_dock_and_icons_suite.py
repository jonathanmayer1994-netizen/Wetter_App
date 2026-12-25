"""
E2E: Navigation dock stays at the bottom, the 10-day forecast collapses back to its top,
and system emojis are never painted while the map timeline is moved.
"""

import os
import sys
from playwright.sync_api import sync_playwright
from tests.mock_weather_routes import install_weather_mocks, start_test_http_server

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
GAP = "() => Math.round(innerHeight - document.getElementById('mobile-bottom-nav').getBoundingClientRect().bottom)"


def run_tests():
    os.chdir(ROOT)
    results = []

    def check(cond, label):
        results.append(bool(cond))
        print(f"  {'✓' if cond else '✗'} {label}")

    httpd, port = start_test_http_server()
    try:
        with sync_playwright() as p:
            for engine in ("chromium", "webkit"):
                launcher = getattr(p, engine)
                if not os.path.exists(launcher.executable_path):
                    print(f"  – {engine} nicht installiert, übersprungen")
                    continue
                print(f"\n--- {engine} ---")
                browser = launcher.launch()
                ctx = browser.new_context(viewport={"width": 402, "height": 812}, has_touch=True, is_mobile=True)
                page = ctx.new_page()
                errors = []
                page.on("pageerror", lambda e: errors.append(str(e)))
                install_weather_mocks(page)
                page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded", timeout=20000)
                page.wait_for_selector("#daily-expand-toggle-btn", state="attached", timeout=20000)
                page.wait_for_timeout(800)

                check(page.evaluate("() => getComputedStyle(document.body).overflowY") == "visible", "body is not a second scroll container")
                base = page.evaluate(GAP)
                gaps = []
                for tab in ("tab-settings", "tab-mountain", "tab-overview"):
                    page.evaluate("t => window.switchTab(t)", tab)
                    page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
                    page.wait_for_timeout(450)
                    gaps.append(page.evaluate(GAP))
                check(all(g == base for g in gaps), f"Dock keeps its distance at the end of every tab ({base} px, {gaps})")

                dock_css = "() => { const s = getComputedStyle(document.getElementById('mobile-bottom-nav')); return [s.backdropFilter || s.webkitBackdropFilter, s.backgroundColor].join() }"
                resting = page.evaluate(dock_css)
                page.evaluate("() => document.body.classList.add('is-scrolling')")
                check(page.evaluate(dock_css) == resting, "Dock is not restyled while scrolling")
                page.evaluate("() => document.body.classList.remove('is-scrolling')")

                btn = page.locator("#daily-expand-toggle-btn")
                btn.scroll_into_view_if_needed()
                btn.click()
                page.wait_for_timeout(200)
                btn.scroll_into_view_if_needed()
                btn.click()
                page.wait_for_timeout(500)
                pos = page.evaluate("""() => ({
                  top: document.querySelector('.daily-card').getBoundingClientRect().top,
                  collapsed: document.getElementById('daily-expand-toggle-btn').getAttribute('aria-expanded') === 'false',
                  max: document.documentElement.scrollHeight - innerHeight - scrollY,
                })""")
                check(pos["collapsed"] and (0 <= pos["top"] <= 40 or pos["max"] <= 1), f"Collapsing returns to the top of the 10-day forecast ({pos['top']:.0f} px)")
                check(page.evaluate(GAP) == base, "Dock stays in place after the page got shorter")

                # Each write must be replaced before the next frame is painted
                raw = page.evaluate("""async () => {
                  const el = document.createElement('div'); document.body.append(el);
                  let seen = 0;
                  for (let i = 0; i < 12; i++) {
                    el.textContent = '☀️ ' + i;
                    await new Promise(r => requestAnimationFrame(r));
                    if (el.textContent.includes('☀')) seen++;
                  }
                  el.remove(); return seen;
                }""")
                check(raw == 0, f"System emoji never reaches the screen ({raw} of 12 frames)")
                check(not errors, f"No page errors ({errors})")
                browser.close()
    finally:
        httpd.shutdown()
    print(f"\nDOCK & ICON SUITE: {sum(results)}/{len(results)} PASSED")
    return 0 if results and all(results) else 1


if __name__ == "__main__":
    sys.exit(run_tests())
