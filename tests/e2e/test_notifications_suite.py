"""
E2E Smoke Suite: Notifications 2.0 (Cloudflare Zero-Knowledge Push-Relay UI & Feed)
Verifies the complete settings UI, feed modal, unsaved-change indicator, location
mode switching, and total removal of legacy GitLab OAuth/PAT UI.
"""

import os
import sys
from playwright.sync_api import sync_playwright
from tests.mock_weather_routes import install_weather_mocks, start_test_http_server

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


def run_tests():
    os.chdir(ROOT)
    passed = 0
    failed = 0

    def check(cond, label):
        nonlocal passed, failed
        if cond:
            print(f"  ✓ {label}")
            passed += 1
        else:
            print(f"  ✗ {label}")
            failed += 1

    httpd, port = start_test_http_server()
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 390, "height": 844})
            page_errors = []
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            install_weather_mocks(page)
            page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded", timeout=15000)
            try:
                page.wait_for_function(
                    "() => typeof window.openSettingsSection === 'function' && typeof window.openNotificationModal === 'function'",
                    timeout=15000
                )
            except Exception:
                print("PAGE_ERRORS_DURING_BOOT:", page_errors)
                raise
            page.wait_for_timeout(300)

            print("\n--- Notifications 2.0 (Cloudflare Push-Relay Suite) ---")

            # 1. Zero legacy GitLab UI elements remain
            check(page.locator("#notif-section-gitlab").count() == 0, "Legacy GitLab OAuth section removed")
            check(page.locator("#notif-gitlab-token").count() == 0, "Legacy GitLab PAT field removed")
            check(page.locator("#notif-gitlab-schedule").count() == 0, "Legacy GitLab schedule select removed")
            check(page.locator("#notif-presets-grid").count() == 0, "Legacy compute-limit preset cards removed")
            check(page.locator("#notif-rule-storm-boost").count() == 0, "Legacy Gewitter-Turbo rule removed")

            # 2. Switch to Settings -> Notifications section
            page.evaluate("() => window.openSettingsSection('settings-sec-notifications', { instant: true })")
            page.wait_for_timeout(300)

            check(page.locator("#notif-master-toggle").count() == 1, "Master push toggle present")
            check(page.locator(".ios-switch:has(#notif-master-toggle) .ios-slider").is_visible(), "Master push switch slider visible")
            check(page.locator("#notif-view-settings").evaluate("el => el.classList.contains('is-notif-disabled')"), "Sub-settings dimmed when disabled")
            check(page.locator("#notif-section-location").count() == 1, "Location mode card present")
            check(page.locator("#notif-shortcut-url").text_content().endswith("/v1/devices/me/location"), "Shortcut URL targets Cloudflare PATCH endpoint")
            check(page.locator("#notif-shortcut-auth").count() == 1, "Shortcut Authorization header copy row present")

            # 3. Alert rules intact & dimming toggle works
            for rid in ["#notif-rule-wind", "#notif-rule-frost", "#notif-rule-briefing", "#notif-rule-severe", "#notif-rule-nowcast-rain", "#notif-rule-hail"]:
                check(page.locator(rid).count() == 1, f"Rule {rid} present")

            page.evaluate("() => { const cb = document.getElementById('notif-rule-wind'); cb.checked = false; cb.dispatchEvent(new Event('change')); }")
            check(page.locator("#notif-rule-item-wind").evaluate("el => el.classList.contains('is-disabled')"), "Wind card dims when unchecked")
            check(page.locator("#notif-save-sync-btn").evaluate("el => el.classList.contains('has-unsaved')"), "Save button highlights unsaved changes")

            # Restore & save
            page.evaluate("() => { const cb = document.getElementById('notif-rule-wind'); cb.checked = true; cb.dispatchEvent(new Event('change')); document.getElementById('notif-save-sync-btn').click(); }")
            page.wait_for_timeout(200)
            check(not page.locator("#notif-save-sync-btn").evaluate("el => el.classList.contains('has-unsaved')"), "Saving clears unsaved state")

            # 4. Location mode switching
            page.evaluate("() => document.getElementById('notif-view-settings').classList.remove('is-notif-disabled')")
            page.evaluate("() => document.getElementById('notif-loc-mode-fixed').click()")
            check(page.locator("#notif-use-current-as-fixed-btn").is_visible(), "Fixed location button shown in fixed mode")
            page.evaluate("() => document.getElementById('notif-loc-mode-gps').click()")
            check(not page.locator("#notif-use-current-as-fixed-btn").is_visible(), "Fixed location button hidden in GPS mode")

            # 5. Live 24h timeline bar & system privacy accordion
            check(page.locator("#notif-timeline-indicator").count() == 1, "24h quiet-hours timeline indicator present")
            check(page.locator("#notif-live-clock-badge").count() == 1, "Live clock badge present")
            check(page.locator("#notif-relay-env-select").count() == 1, "Relay environment selector present")
            check(page.locator("#notif-relay-delete-btn").count() == 1, "GDPR server delete button present")
            check(page.locator("#notif-test-btn").count() == 1, "Relay Test-Push button present")
            check(page.locator("#notif-test-briefing-btn").count() == 1, "Relay Briefing-Test button present")
            check(page.locator("#notif-local-test-btn").count() == 1, "Local Banner-Test button present")

            # 6. Notification feed modal
            page.evaluate("() => window.openNotificationModal('feed')")
            page.wait_for_timeout(250)
            check(page.locator("#notif-modal-overlay").is_visible(), "Feed modal opens cleanly")
            page.evaluate("() => window.closeNotificationModal()")
            page.wait_for_timeout(200)
            check(not page.locator("#notif-modal-overlay").is_visible(), "Feed modal closes cleanly")

            check(len(page_errors) == 0, f"Zero page errors (found: {page_errors})")
            browser.close()
    finally:
        httpd.shutdown()

    print(f"\n==========================================")
    print(f"NOTIFICATIONS SUITE: {passed}/{passed + failed} PASSED")
    print(f"==========================================\n")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(run_tests())
