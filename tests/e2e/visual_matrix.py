#!/usr/bin/env python3
"""
5-Viewport + iPhone Duo Tabletop Visual Matrix Runner
Verifies zero page errors, zero horizontal overflow, and correct `data-device-profile`
across all v1.0 Apple target form factors:
  1. iPhone 6.3"        (402x874)   -> phone-compact
  2. iPhone Duo Outer   (466x678)   -> duo-outer
  3. iPhone Duo Inner   (890x626)   -> duo-inner
  4. iPhone Duo Tabletop (890x626)  -> duo-tabletop
  5. iPad 13"           (1032x1376) -> ipad-regular
  6. Mac 16:10          (1440x900)  -> mac-desktop
"""

import http.server
import os
import sys
import threading
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
from tests.mock_weather_routes import install_weather_mocks

DIST = os.path.join(ROOT, "dist-web")
OUT_DIR = os.environ.get("MATRIX_OUT_DIR", "/Users/jona/.gemini/antigravity/brain/651643d1-e15d-4786-a068-5a561de2bd2f/scratch/matrix")

VIEWPORTS = [
    ("iphone_se_375x667", 375, 667, 2, None, "phone-compact"),
    ("iphone_16_393x852", 393, 852, 3, None, "phone-compact"),
    ("iphone_16_pro_402x874", 402, 874, 3, None, "phone-compact"),
    ("iphone_16_pro_max_440x956", 440, 956, 3, None, "phone-compact"),
    ("duo_outer_466x678", 466, 678, 3, None, "duo-outer"),
    ("duo_inner_portrait_626x890", 626, 890, 3, None, "duo-inner"),
    ("duo_inner_890x626", 890, 626, 3, None, "duo-inner"),
    ("duo_book_890x626", 890, 626, 3, "duo-book", "duo-book"),
    ("duo_tabletop_890x626", 890, 626, 3, "duo-tabletop", "duo-tabletop"),
    ("duo_tent_890x626", 890, 626, 3, "duo-tent", "duo-tent"),
    ("ipad_1032x1376", 1032, 1376, 2, None, "ipad-regular"),
    ("mac_1440x900", 1440, 900, 2, None, "mac-desktop"),
]


def main() -> int:
    os.makedirs(OUT_DIR, exist_ok=True)
    if not os.path.isdir(DIST):
        print("❌ dist-web/ fehlt — bitte zuerst 'npm run build:web' ausführen.")
        return 1

    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=DIST, **kwargs)

    class Server(http.server.ThreadingHTTPServer):
        request_queue_size = 128
        allow_reuse_address = True
        daemon_threads = True

        def handle_error(self, req, addr):
            pass

    failed = []
    with Server(("127.0.0.1", 0), QuietHandler) as httpd:
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as p:
                browser = p.chromium.launch()
                for name, vw, vh, dpr, posture_override, expected in VIEWPORTS:
                    page = browser.new_page(viewport={"width": vw, "height": vh}, device_scale_factor=dpr)
                    install_weather_mocks(page)
                    errors = []
                    page.on("pageerror", lambda e: errors.append(str(e)))
                    url = f"http://127.0.0.1:{port}/index.html"
                    if posture_override:
                        url += f"?posture={posture_override}"
                    page.goto(url, wait_until="domcontentloaded", timeout=15000)
                    page.wait_for_function("() => !!document.documentElement.dataset.deviceProfile", timeout=15000)
                    page.wait_for_function(
                        "() => (document.getElementById('hero-current-temp')?.textContent || '').trim().length > 0",
                        timeout=15000,
                    )
                    page.wait_for_timeout(500)

                    info = page.evaluate("""() => {
                        const vw = document.documentElement.clientWidth;
                        const header = document.querySelector('.desktop-header-dock');
                        const headerClipped = [];
                        if (header && getComputedStyle(header).display !== 'none') {
                            const hStyle = getComputedStyle(header);
                            const hRight = hStyle.display === 'contents' ? vw : header.getBoundingClientRect().right;
                            if (hRight > vw + 2) headerClipped.push('dock');
                            for (const el of header.querySelectorAll('.search-container, .nav-icon-btn, .main-tab-bar')) {
                                const r = el.getBoundingClientRect();
                                if (r.width > 0 && r.right > hRight + 2) headerClipped.push(el.className);
                            }
                        }
                        const dailyCard = document.querySelector('.daily-card');
                        const dailyClipped = [];
                        if (dailyCard && getComputedStyle(dailyCard).display !== 'none') {
                            const cRect = dailyCard.getBoundingClientRect();
                            for (const row of dailyCard.querySelectorAll('.daily-interactive-row')) {
                                const rr = row.getBoundingClientRect();
                                if (rr.width > 0 && row.scrollWidth > row.clientWidth + 2) {
                                    dailyClipped.push(`row:${Math.round(row.scrollWidth)}/${Math.round(row.clientWidth)}`);
                                    break;
                                }
                                if (rr.width > 0 && rr.right > cRect.right + 2) {
                                    dailyClipped.push(`edge:${Math.round(rr.right)}>${Math.round(cRect.right)}`);
                                    break;
                                }
                            }
                        }
                        const ttTemp = document.getElementById('bwt-temp-val')?.textContent?.trim() || '';
                        return {
                            profile: document.documentElement.dataset.deviceProfile,
                            scrollW: document.documentElement.scrollWidth,
                            clientW: vw,
                            headerClipped,
                            dailyClipped,
                            ttTemp,
                        };
                    }""")
                    overflow = info["scrollW"] > info["clientW"] + 2
                    tabletop_bad = (expected in ("duo-tabletop", "duo-tent")) and (info["ttTemp"] in ("", "--°"))
                    ok = (
                        (info["profile"] == expected)
                        and (not overflow)
                        and (len(info["headerClipped"]) == 0)
                        and (len(info["dailyClipped"]) == 0)
                        and (not tabletop_bad)
                        and (len(errors) == 0)
                    )
                    status = "✓" if ok else "✗"
                    extra = f", tt={info['ttTemp']}" if expected in ("duo-tabletop", "duo-tent") else ""
                    if info["headerClipped"]:
                        extra += f", headerClip={info['headerClipped']}"
                    if info["dailyClipped"]:
                        extra += f", dailyClip={info['dailyClipped']}"
                    print(f"  {status} {name}: profile={info['profile']} (exp {expected}), overflow={info['scrollW']}/{info['clientW']}, errors={len(errors)}{extra}")
                    page.screenshot(path=os.path.join(OUT_DIR, f"{name}.png"))
                    if not ok:
                        failed.append((name, info, errors))
                    page.close()
                browser.close()
        finally:
            httpd.shutdown()

    if failed:
        print(f"\n❌ Matrix fehlgeschlagen: {len(failed)} Fehler")
        return 1
    print(f"\n✅ Alle {len(VIEWPORTS)}/{len(VIEWPORTS)} Multi-Device-Viewports bestanden (Screenshots: {OUT_DIR})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
