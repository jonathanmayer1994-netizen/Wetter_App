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
    ("iphone_se_land_667x375", 667, 375, 2, None, "phone-landscape"),
    ("iphone_16_pro_land_874x402", 874, 402, 3, None, "phone-landscape"),
    ("iphone_16_pro_max_land_956x440", 956, 440, 3, None, "phone-landscape"),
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
                        const tabBar = document.querySelector('.main-tab-bar');
                        const tabBarVisible = tabBar ? getComputedStyle(tabBar).display !== 'none' : false;
                        return {
                            profile: document.documentElement.dataset.deviceProfile,
                            scrollW: document.documentElement.scrollWidth,
                            clientW: vw,
                            headerClipped,
                            dailyClipped,
                            ttTemp,
                            tabBarVisible,
                        };
                    }""")
                    overflow = info["scrollW"] > info["clientW"] + 2
                    tabletop_bad = (expected in ("duo-tabletop", "duo-tent")) and (info["ttTemp"] in ("", "--°"))
                    tab_hidden_bad = (expected == "phone-landscape") and (not info["tabBarVisible"])
                    ok = (
                        (info["profile"] == expected)
                        and (not overflow)
                        and (len(info["headerClipped"]) == 0)
                        and (len(info["dailyClipped"]) == 0)
                        and (not tabletop_bad)
                        and (not tab_hidden_bad)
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
                    elif name == "iphone_16_pro_land_874x402":
                        # Extra regression screenshots for Settings (1-col) & Notifications Modal (centered)
                        page.evaluate("() => window.switchTab && window.switchTab('tab-settings')")
                        page.wait_for_timeout(300)
                        s_info = page.evaluate("""() => {
                            const shell = document.querySelector('.settings-shell');
                            const nav = document.querySelector('.settings-quick-nav');
                            const card = document.querySelector('#tab-settings .settings-card, #tab-settings .glass-card');
                            const cs = shell ? getComputedStyle(shell) : null;
                            const navR = nav ? nav.getBoundingClientRect() : null;
                            const cardR = card ? card.getBoundingClientRect() : null;
                            return {
                                display: cs ? cs.display : '',
                                flexDir: cs ? cs.flexDirection : '',
                                stacked: Boolean(navR && cardR && cardR.top >= navR.bottom - 2),
                            };
                        }""")
                        page.screenshot(path=os.path.join(OUT_DIR, "iphone_16_pro_land_874x402_settings.png"))
                        if not s_info["stacked"]:
                            print(f"  ✗ {name} [settings]: NOT stacked vertically! {s_info}")
                            failed.append((name + "_settings", s_info, []))
                        else:
                            print(f"  ✓ {name} [settings]: 1-col stacked cleanly")

                        page.evaluate("() => { if (typeof window.openNotificationsModal === 'function') window.openNotificationsModal(); else document.getElementById('settings-open-notif-feed-btn')?.click(); }")
                        page.wait_for_timeout(350)
                        m_info = page.evaluate("""() => {
                            const m = document.querySelector('.notif-modal-card');
                            if (!m) return { open: false };
                            const r = m.getBoundingClientRect();
                            const vw = document.documentElement.clientWidth;
                            return {
                                open: r.width > 0,
                                width: Math.round(r.width),
                                leftGap: Math.round(r.left),
                                rightGap: Math.round(vw - r.right),
                                centered: Math.abs(r.left - (vw - r.right)) <= 12,
                            };
                        }""")
                        page.screenshot(path=os.path.join(OUT_DIR, "iphone_16_pro_land_874x402_modal.png"))
                        if m_info.get("open") and not m_info.get("centered"):
                            print(f"  ✗ {name} [modal]: NOT centered! {m_info}")
                            failed.append((name + "_modal", m_info, []))
                        elif m_info.get("open"):
                            print(f"  ✓ {name} [modal]: centered w={m_info['width']}px (L={m_info['leftGap']}, R={m_info['rightGap']})")

                        # Verify Live Map enters true edge-to-edge fullscreen in phone-landscape
                        page.evaluate("() => { document.querySelector('.notif-modal-overlay .modal-close-btn, #notif-close-btn, .notif-modal-close')?.click(); const ov = document.querySelector('.notif-modal-overlay'); if (ov) ov.style.display = 'none'; }")
                        page.wait_for_timeout(150)
                        page.evaluate("() => window.switchTab && window.switchTab('tab-map')")
                        page.wait_for_timeout(450)
                        map_info = page.evaluate("""() => {
                            const active = document.body.classList.contains('mobile-map-fullscreen-active');
                            const tabMap = document.getElementById('tab-map');
                            const r = tabMap ? tabMap.getBoundingClientRect() : null;
                            const closeBtn = document.getElementById('map-mobile-close-btn');
                            const closeVis = closeBtn ? getComputedStyle(closeBtn).display !== 'none' : false;
                            return {
                                active,
                                w: r ? Math.round(r.width) : 0,
                                h: r ? Math.round(r.height) : 0,
                                vw: document.documentElement.clientWidth,
                                vh: document.documentElement.clientHeight,
                                closeVis,
                            };
                        }""")
                        page.screenshot(path=os.path.join(OUT_DIR, "iphone_16_pro_land_874x402_map.png"))
                        if not (map_info["active"] and map_info["closeVis"] and map_info["w"] >= map_info["vw"] - 2 and map_info["h"] >= map_info["vh"] - 2):
                            print(f"  ✗ {name} [map]: NOT fullscreen! {map_info}")
                            failed.append((name + "_map", map_info, []))
                        else:
                            print(f"  ✓ {name} [map]: fullscreen {map_info['w']}x{map_info['h']} (close={map_info['closeVis']})")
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
