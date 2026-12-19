import os
import tempfile
from playwright.sync_api import sync_playwright
from tests.mock_weather_routes import install_weather_mocks, start_test_http_server


def main():
    os.chdir(os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")))
    httpd, port = start_test_http_server()
    print(f"🚀 Starting local HTTP server on http://127.0.0.1:{port}...")

    out_dir = tempfile.gettempdir()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 393, "height": 852},
                device_scale_factor=2,
                service_workers="block"
            )
            install_weather_mocks(context)
            page = context.new_page()

            page_errors = []
            page.on("pageerror", lambda err: page_errors.append(str(err)))

            print("📱 Navigating to app on iPhone viewport...")
            page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")
            page.wait_for_function("() => typeof window.switchTab === 'function'", timeout=10000)
            page.wait_for_selector(".daily-item-wrapper", timeout=10000)

            bars = page.query_selector_all(".daily-bar-container")
            assert len(bars) == 0, "Old daily-bar-container must be 0!"

            sun_hours = page.query_selector_all(".dsm-hours")
            assert len(sun_hours) >= 3, "Sun hours elements should be rendered!"

            sparklines = page.query_selector_all(".dsm-chart")
            assert len(sparklines) >= 3, "Sparklines should be rendered!"

            bars_in_first = sparklines[0].query_selector_all(".msb-bar")
            assert len(bars_in_first) == 13, f"Expected 13 daylight micro-bars, got {len(bars_in_first)}"

            astro_pills = page.query_selector_all(".daily-astro-pill")
            assert len(astro_pills) >= 3, "Astro pills should be rendered!"

            daily_section = page.locator(".daily-card")
            daily_section.scroll_into_view_if_needed()
            page.wait_for_timeout(300)

            page.screenshot(path=os.path.join(out_dir, "overview_daily_rows_collapsed.png"))

            first_row = page.locator(".daily-interactive-row").first
            first_row.click()
            page.wait_for_timeout(350)

            first_accordion = page.locator("#inline-accordion-0")
            assert first_accordion.is_visible(), "Accordion #inline-accordion-0 must be visible after click!"

            chart_card = page.locator("#inline-accordion-0 .inline-day-chart-card")
            assert chart_card.is_visible(), "Inline 24h day chart card must be visible!"

            stats = page.query_selector_all("#inline-accordion-0 .isg-card")
            assert len(stats) == 4, f"Expected 4 meteorological metric cards, got {len(stats)}"

            page.screenshot(path=os.path.join(out_dir, "overview_daily_accordion_expanded.png"))

            first_row.click()
            page.wait_for_timeout(250)
            assert not first_accordion.is_visible(), "Accordion must be hidden after second click!"

            desktop_ctx = browser.new_context(
                viewport={"width": 1280, "height": 900},
                device_scale_factor=2,
                service_workers="block"
            )
            install_weather_mocks(desktop_ctx)
            desktop_page = desktop_ctx.new_page()
            desktop_page.on("pageerror", lambda err: page_errors.append(str(err)))
            desktop_page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")
            desktop_page.wait_for_function("() => typeof window.switchTab === 'function'", timeout=10000)
            desktop_page.wait_for_selector(".daily-item-wrapper", timeout=10000)
            desktop_daily = desktop_page.locator(".daily-card")
            desktop_daily.scroll_into_view_if_needed()
            desktop_page.wait_for_timeout(300)

            desktop_page.locator(".daily-interactive-row").nth(1).click()
            desktop_page.wait_for_timeout(300)
            desktop_page.screenshot(path=os.path.join(out_dir, "overview_daily_desktop.png"))
            desktop_ctx.close()

            assert len(page_errors) == 0, f"JS errors: {page_errors}"
            print("🎉 ALL DAILY OVERVIEW TESTS PASSED WITH 0 ERRORS!")

            context.close()
            browser.close()
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
