#!/usr/bin/env python3
"""
Captures deterministic desktop (1440x900) and mobile (390x844) baseline screenshots
for visual regression checks before CSS @layer refactoring (Phase P5).
Usage:
  PYTHONPATH=. python3 tests/e2e/visual_baseline.py
"""

import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tests.mock_weather_routes import install_weather_mocks, start_test_http_server  # noqa: E402

BASELINE_DIR = Path(__file__).resolve().parent / "baselines"
VIEWPORTS = [
    ("desktop_1440x900", {"width": 1440, "height": 900}, False, False),
    ("mobile_390x844", {"width": 390, "height": 844}, True, True),
]


def main() -> int:
    BASELINE_DIR.mkdir(parents=True, exist_ok=True)
    server, port = start_test_http_server()
    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(headless=True)
            for label, vp, is_mobile, has_touch in VIEWPORTS:
                ctx = browser.new_context(viewport=vp, is_mobile=is_mobile, has_touch=has_touch)
                page = ctx.new_page()
                install_weather_mocks(page)
                page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")
                page.wait_for_timeout(1200)
                out = BASELINE_DIR / f"{label}.png"
                page.screenshot(path=str(out), full_page=False)
                print(f"✓ Baseline gespeichert: {out.relative_to(ROOT)} ({out.stat().st_size} bytes)")
                ctx.close()
            browser.close()
    finally:
        server.shutdown()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
