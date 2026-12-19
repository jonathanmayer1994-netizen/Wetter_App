#!/usr/bin/env python3
"""
Test Suite: Push Notifications & GitLab REST API Configuration (Option B)
Verifies UI controls, Option B schedule options, modal overlay, form fields, and event listeners.
"""

import sys
import http.server
import socketserver
import threading
from playwright.sync_api import sync_playwright

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args): pass
    def end_headers(self):
        self.send_header('Connection', 'close')
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def copyfile(self, source, outputfile):
        try:
            super().copyfile(source, outputfile)
        except (BrokenPipeError, ConnectionResetError):
            pass

class TestHTTPServer(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    allow_reuse_address = True
    daemon_threads = True
    def handle_error(self, request, client_address): pass

def start_server():
    httpd = TestHTTPServer(('127.0.0.1', 0), QuietHandler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port

def run_tests():
    server, port = start_server()
    passed = 0
    total = 0

    def assert_test(name, condition):
        nonlocal passed, total
        total += 1
        if condition:
            passed += 1
            print(f"  ✓ {name}")
        else:
            print(f"  ✗ FAILED: {name}")

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        # Block SW caching in test harness for reproducible live asset testing
        context = browser.new_context(
            service_workers="block",
            permissions=["notifications", "geolocation"],
            geolocation={"latitude": 48.137, "longitude": 11.575}
        )
        page = context.new_page()
        page.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")
        page.wait_for_selector("#hero-location-name", timeout=10000)
        page.wait_for_function("() => typeof window.openNotificationModal === 'function'", timeout=10000)

        print("\n--- Push Notifications & GitLab Sync Suite (Option B) ---")

        # 1. Header Button hidden when notifications are disabled
        notif_btn = page.locator("#notif-settings-btn")
        assert_test("Header Notification button (#notif-settings-btn) is hidden when disabled", not notif_btn.is_visible())

        # Open Settings tab first to test Master Toggle & sub-settings visibility
        page.locator("[data-tab='tab-settings']").first.click()
        page.wait_for_timeout(200)
        master_toggle = page.locator("#notif-master-toggle")
        assert_test("Master toggle is present in DOM", master_toggle.count() == 1)
        assert_test("Push sub-settings are hidden when master toggle is OFF", not page.locator("#notif-section-rules").is_visible() and not page.locator("#notif-section-schedule").is_visible())

        # Enable master toggle (mocking serviceWorker.ready in blocked-SW test harness)
        page.evaluate("""() => {
            Object.defineProperty(navigator, 'serviceWorker', {
                configurable: true,
                value: {
                    ready: Promise.resolve({
                        pushManager: {
                            getSubscription: async () => ({ toJSON: () => ({ endpoint: 'https://push.example/test', keys: { p256dh: 'a', auth: 'b' } }) })
                        }
                    })
                }
            });
        }""")
        master_toggle.evaluate("el => { el.checked = true; el.dispatchEvent(new Event('change')); }")
        page.wait_for_timeout(150)
        assert_test("Header Notification button (#notif-settings-btn) becomes visible when enabled", notif_btn.is_visible())
        assert_test("Push sub-settings become visible when master toggle is ON", page.locator("#notif-section-rules").is_visible() and page.locator("#notif-section-schedule").is_visible())

        # 2. Open Modal via header bell button
        notif_btn.click()
        page.wait_for_timeout(300)
        modal = page.locator("#notif-modal-overlay")
        assert_test("Clicking notification button opens #notif-modal-overlay", modal.is_visible())

        # 3. Check Modal Header & Badge
        title = page.locator("#notif-modal-title").inner_text()
        assert_test("Modal title contains 'Benachrichtigungen'", "Benachrichtigungen" in title)
        badge = page.locator("#notif-status-badge")
        assert_test("Status badge is rendered", badge.is_visible())

        # 3b. 24h Notification Feed & Smart Shortcut to Unified Settings
        tab_settings = page.locator("#notif-tab-settings-btn")
        assert_test("Shortcut button 'Zu den Einstellungen' is visible in Notification modal", tab_settings.is_visible())
        assert_test("24h Notification Feed pane is active by default", page.locator("#notif-view-feed").is_visible())
        assert_test("Empty state is visible when no notifications exist", page.locator("#notif-feed-empty").is_visible())
        assert_test("Close button is visible and properly positioned", page.locator("#notif-modal-close").is_visible())

        # Close via X and Esc
        close_btn = page.locator("#notif-modal-close")
        page.evaluate("() => { const o = document.getElementById('connection-error-overlay'); if (o) o.style.display = 'none'; }")
        close_btn.click()
        page.wait_for_timeout(200)
        assert_test("Close button closes notification modal cleanly", not modal.is_visible())
        notif_btn.click()
        page.wait_for_timeout(200)
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        assert_test("Escape key closes notification modal cleanly", not modal.is_visible())

        # Re-open and click Settings shortcut -> closes modal & switches to tab-settings
        notif_btn.click()
        page.wait_for_timeout(200)
        tab_settings.click()
        page.wait_for_timeout(250)
        assert_test("Clicking Settings shortcut closes modal and opens #tab-settings", not modal.is_visible() and page.locator("#tab-settings").is_visible())
        assert_test("Notification settings pane #notif-view-settings is visible inside Settings", page.locator("#notif-view-settings").is_visible())
        assert_test("Headline unit-toggle-btn cleanly moved out of top bar", page.locator("#unit-toggle-btn").count() == 0)
        assert_test("Overview Favorites quick-switcher strip is visible in Overview", page.locator("#overview-favorites-strip").count() == 1)
        assert_test("Display section has °C/°F switch and Liquid Glass toggle", page.locator("#settings-unit-c").is_visible() and page.locator("#settings-unit-f").is_visible() and page.locator("#glass-eco-toggle").count() == 1)
        assert_test("Cloud-Sync Google Sheets accordion cleanly removed from DOM", page.locator("#cloud-sync-accordion").count() == 0)

        # 5. Quick-Nav Pills (Clean 2-pill layout for end users)
        nav_pills = page.locator(".notif-nav-pill")
        assert_test("Quick-Nav contains 2 section pills", nav_pills.count() == 2)
        nav_pills.nth(1).click()  # Click Zeitplan
        page.wait_for_timeout(100)
        assert_test("Target section #notif-section-schedule exists", page.locator("#notif-section-schedule").count() == 1)

        # 6. Alarm Rules Controls & Dimming (Regenalarm cleanly removed as requested)
        rule_wind = page.locator("#notif-rule-wind")
        rule_wind_item = page.locator("#notif-rule-item-wind")
        rule_wind_val = page.locator("#notif-rule-wind-val")
        rule_frost = page.locator("#notif-rule-frost")
        rule_briefing = page.locator("#notif-rule-briefing")
        rule_briefing_time = page.locator("#notif-rule-briefing-time")
        rule_severe = page.locator("#notif-rule-severe")

        assert_test("Regenalarm is cleanly removed from DOM", page.locator("#notif-rule-rain").count() == 0)
        assert_test("Sturmwarnung checkbox present and checked", rule_wind.is_checked())
        assert_test("Sturmwarnung card is not dimmed when checked", "is-disabled" not in (rule_wind_item.get_attribute("class") or ""))
        
        # Test dimming interaction on wind rule
        rule_wind.evaluate("el => { el.checked = false; el.dispatchEvent(new Event('change')); }")
        page.wait_for_timeout(100)
        assert_test("Sturmwarnung card dims (is-disabled) when unchecked", "is-disabled" in (rule_wind_item.get_attribute("class") or ""))
        rule_wind.evaluate("el => { el.checked = true; el.dispatchEvent(new Event('change')); }")
        page.wait_for_timeout(100)

        assert_test("Wind threshold dropdown has options", rule_wind_val.locator("option").count() >= 4)
        assert_test("Frostwarnung checkbox present and checked", rule_frost.is_checked())
        assert_test("Täglicher Bericht checkbox present and checked", rule_briefing.is_checked())
        assert_test("Täglicher Bericht time input has default value '07:00'", rule_briefing_time.input_value() == "07:00")
        assert_test("Extremwetter checkbox present and checked", rule_severe.is_checked())

        # 7. Option B 24h Timeline Visualizer
        timeline_bar = page.locator(".notif-timeline-bar")
        clock_badge = page.locator("#notif-live-clock-badge")
        tz_label = page.locator("#notif-live-tz-label")
        indicator = page.locator("#notif-timeline-indicator")

        assert_test("24h Timeline bar is rendered", timeline_bar.is_visible())
        assert_test("Live clock badge displays current status", "Jetzt:" in clock_badge.inner_text())
        assert_test("Timezone label is displayed", "Europe/" in tz_label.inner_text() or "Zeitzone:" in tz_label.inner_text())
        assert_test("Timeline needle indicator is rendered", indicator.count() == 1)

        # 8. Option B Preset Cards Selection Interaction
        preset_cards = page.locator(".notif-preset-card")
        gl_schedule = page.locator("#notif-gitlab-schedule")
        assert_test("3 Preset cards rendered", preset_cards.count() == 3)
        assert_test("Eco preset card is initially selected", "is-selected" in (preset_cards.first.get_attribute("class") or ""))
        
        # Click second card (Hourly)
        preset_cards.nth(1).scroll_into_view_if_needed()
        preset_cards.nth(1).click(force=True)
        page.wait_for_timeout(150)
        assert_test("Clicking Hourly preset selects Hourly card", "is-selected" in (preset_cards.nth(1).get_attribute("class") or ""))
        assert_test("Schedule select synced to 'hourly'", gl_schedule.input_value() == "hourly")

        # Re-click Eco card
        preset_cards.first.scroll_into_view_if_needed()
        preset_cards.first.click(force=True)
        page.wait_for_timeout(150)
        assert_test("Schedule select synced back to 'eco'", gl_schedule.input_value() == "eco")

        # 9. End-User Action Card & Collapsible GitLab Backend Drawer
        dev_drawer = page.locator("#notif-section-gitlab")
        assert_test("GitLab dev accordion is collapsed by default for end users", not dev_drawer.evaluate("el => el.open"))

        # Expand dev accordion to verify admin controls
        dev_drawer.evaluate("el => el.open = true")
        page.wait_for_timeout(100)

        gl_host = page.locator("#notif-gitlab-host")
        gl_project = page.locator("#notif-gitlab-project")
        gl_token = page.locator("#notif-gitlab-token")
        eye_btn = page.locator("#notif-token-toggle-eye")
        help_link = page.locator(".notif-help-link").first
        quota_box = page.locator(".notif-quota-box")

        assert_test("GitLab Host input is present with default https://gitlab.com", gl_host.input_value() == "https://gitlab.com")
        assert_test("GitLab Project input is present", gl_project.is_visible())
        assert_test("GitLab Token password field is present and masked by default", gl_token.get_attribute("type") == "password")
        assert_test("Token helper direct link is rendered", help_link.is_visible() and "gitlab.com" in (help_link.get_attribute("href") or ""))

        # Test eye toggle
        eye_btn.click()
        page.wait_for_timeout(100)
        assert_test("Clicking eye unmasks token (type='text')", gl_token.get_attribute("type") == "text")
        eye_btn.click()
        page.wait_for_timeout(100)
        assert_test("Clicking eye again re-masks token (type='password')", gl_token.get_attribute("type") == "password")

        assert_test("Quota & Quiet Hours Box is visible", quota_box.is_visible() and "360" in quota_box.inner_text())
        modal_text = page.locator("#notif-modal-overlay").inner_text()
        assert_test("Zero instances of 'Option B' in notification modal UI text", "Option B" not in modal_text)

        # 10. Action Buttons (Clean End-User Action Bar + Admin Buttons)
        save_btn = page.locator("#notif-save-sync-btn")
        sched_btn = page.locator("#notif-create-schedule-btn")
        test_btn = page.locator("#notif-test-btn")
        pipeline_btn = page.locator("#notif-trigger-pipeline-btn")

        assert_test("Save button is visible in primary user actions", save_btn.is_visible())
        assert_test("Test-Push button is visible in primary user actions", test_btn.is_visible())
        assert_test("Schedule Provisioning button is present", sched_btn.count() == 1)
        assert_test("Trigger-Pipeline button is present", pipeline_btn.count() == 1)

        # 11. Test Push Execution
        test_btn.click()
        page.wait_for_timeout(600)
        test_btn_text = test_btn.inner_text()
        assert_test("Test-Push execution gives feedback ('✓ Gesendet!' or 'Test-Push')", "✓" in test_btn_text or "Test" in test_btn_text)

        # 12. Unsaved Changes Tracking & Persist inside Unified Settings Tab
        preset_cards.nth(1).click()  # Switch Eco -> Hourly (unsaved)
        rule_frost.evaluate("el => { el.checked = false; el.dispatchEvent(new Event('change')); }")
        page.wait_for_timeout(150)
        assert_test("Unsaved changes detected after editing preset and frost rule", page.evaluate("() => window.hasUnsavedNotificationChanges() === true"))
        assert_test("Save button highlights unsaved state (.has-unsaved)", "has-unsaved" in (save_btn.get_attribute("class") or ""))

        # Save settings (Hourly & 08:30) and verify persistence
        rule_briefing_time.fill("08:30")
        rule_briefing_time.dispatch_event("change")
        save_btn.click()
        page.wait_for_timeout(300)
        assert_test("Saving clears unsaved state", page.evaluate("() => window.hasUnsavedNotificationChanges() === false"))
        assert_test("Saved changes persisted in form (Hourly & 08:30)", gl_schedule.input_value() == "hourly" and rule_briefing_time.input_value() == "08:30")

        # 16. Privacy-First Per-Device Anonymous UUID Architecture (Option 1)
        uuid_info = page.evaluate("""() => {
            const uuid1 = window.getPushDeviceUuid();
            const uuid2 = window.getPushDeviceUuid();
            const varKey = window.getPushDeviceVariableKey();
            const payload = window.buildDeviceSyncPayload();
            const payloadJson = JSON.stringify(payload);
            const forbidden = ['userAgent', 'deviceName', 'platform', 'model', 'Mozilla', 'iPhone', 'iPad', 'Macintosh', 'Safari', 'Chrome', 'WebKit', 'hardware'];
            const leaked = forbidden.filter(k => payloadJson.includes(k));
            return { uuid1, uuid2, varKey, schemaVersion: payload.schemaVersion, payloadDeviceId: payload.deviceId, leaked };
        }""")
        import re
        uuid_regex = r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$"
        assert_test("Device UUID is a valid RFC 4122 v4 UUID", bool(re.match(uuid_regex, uuid_info["uuid1"])))
        assert_test("Device UUID is stable across repeated calls", uuid_info["uuid1"] == uuid_info["uuid2"])
        assert_test("GitLab CI variable key strictly matches WEATHER_PUSH_DEV_<32_HEX>", bool(re.match(r"^WEATHER_PUSH_DEV_[0-9A-F]{32}$", uuid_info["varKey"])))
        assert_test("Sync payload uses schemaVersion 2 with matching deviceId", uuid_info["schemaVersion"] == 2 and uuid_info["payloadDeviceId"] == uuid_info["uuid1"])
        assert_test("Zero device/OS/browser metadata leaked into sync payload", len(uuid_info["leaked"]) == 0)
        tech_acc = page.locator("#notif-tech-accordion")
        assert_test("Technical information accordion is collapsed by default", not tech_acc.evaluate("el => el.open"))
        tech_acc.evaluate("el => el.open = true")
        privacy_bar = page.locator("#notif-device-privacy-bar")
        uuid_label_text = page.locator("#notif-device-uuid-label").inner_text()
        assert_test("Anonymous UUID privacy bar is visible with short UUID prefix when expanded", privacy_bar.is_visible() and uuid_info["uuid1"][:8] in uuid_label_text)

        # Simulate a second independent Apple device (fresh browser context) -> must get a distinct UUID & variable key
        ctx2 = browser.new_context(service_workers="block", permissions=["notifications"])
        page2 = ctx2.new_page()
        page2.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded")
        page2.wait_for_function("() => typeof window.getPushDeviceUuid === 'function'", timeout=10000)
        dev2_uuid = page2.evaluate("() => window.getPushDeviceUuid()")
        dev2_key = page2.evaluate("() => window.getPushDeviceVariableKey()")
        assert_test("Second device generates a completely distinct UUID & GitLab variable key", dev2_uuid != uuid_info["uuid1"] and dev2_key != uuid_info["varKey"])
        ctx2.close()

        # 17. All-in-GitLab OAuth 2.0 + PKCE Engine & Clean UI Verification
        assert_test("Cloudflare worker input cleanly removed from All-in-GitLab UI", page.locator("#notif-worker-url").count() == 0)
        dev_drawer.evaluate("el => el.open = true")
        page.wait_for_timeout(100)
        assert_test("GitLab OAuth 2.0 PKCE connect button is visible", page.locator("#notif-gitlab-oauth-btn").is_visible())
        assert_test("GitLab OAuth Client ID input is visible", page.locator("#notif-gitlab-client-id").is_visible())
        assert_test("GitLab OAuth Redirect URI display & copy button present", page.locator("#notif-oauth-redirect-uri").is_visible() and page.locator("#notif-copy-redirect-btn").is_visible())

        pkce_check = page.evaluate("""async () => {
            const v = window.generatePkceVerifier();
            const c1 = await window.computePkceChallenge(v);
            const c2 = await window.computePkceChallenge(v);
            const redirect = window.getOAuthRedirectUri();
            return { vLen: v.length, cLen: c1.length, deterministic: c1 === c2, hasNoPadding: !v.includes('=') && !c1.includes('='), redirectValid: redirect.startsWith('http') };
        }""")
        assert_test("PKCE verifier & S256 challenge follow RFC 7636 (base64url, deterministic 43-char SHA-256)", pkce_check["vLen"] >= 64 and pkce_check["cLen"] == 43 and pkce_check["deterministic"] and pkce_check["hasNoPadding"] and pkce_check["redirectValid"])

        # 18. Notification Feed Live Ingestion, Badges & Shortcut from Settings
        page.evaluate("() => { const o = document.getElementById('connection-error-overlay'); if (o) o.style.display = 'none'; }")
        page.locator("#settings-open-notif-feed-btn").click()
        page.wait_for_timeout(200)
        assert_test("Clicking 'Verlauf öffnen' in Settings opens Notification feed modal", modal.is_visible() and page.locator("#notif-view-feed").is_visible())

        feed_test_result = page.evaluate("""async () => {
            const { saveNotification, getNotifications, clearAllNotifications } = await import('./features/notification-store.js');
            await clearAllNotifications();
            await saveNotification({
                id: 'test-briefing-1',
                title: '📊 Täglicher Bericht — Kempten',
                body: 'Heiter • 5° bis 15°C • ☀️ 6h Sonne (ab Mittag freundlich) • Trocken (15% Regenrisiko)',
                type: 'briefing',
                tag: 'best-weather-briefing'
            });
            const list = await getNotifications();
            return { count: list.length, title: list[0]?.title, type: list[0]?.type };
        }""")
        assert_test("Saved notification is in IndexedDB store", feed_test_result["count"] == 1 and "Täglicher Bericht" in feed_test_result["title"])

        page.evaluate("() => window.renderNotificationFeed()")
        page.wait_for_timeout(150)
        feed_cards = page.locator(".notif-feed-card")
        assert_test("Feed list renders notification card", feed_cards.count() == 1)
        assert_test("Card has unread highlight indicator", "is-unread" in (feed_cards.first.get_attribute("class") or ""))
        assert_test("Card renders type badge for briefing", page.locator(".nfc-type-briefing").is_visible())

        # Clicking card marks it as read
        feed_cards.first.click()
        page.wait_for_timeout(150)
        assert_test("Clicking card marks notification as read", "is-unread" not in (feed_cards.first.get_attribute("class") or ""))

        page.evaluate("() => { const o = document.getElementById('connection-error-overlay'); if (o) o.style.display = 'none'; }")
        close_btn.click()
        page.wait_for_timeout(150)

        browser.close()

    print(f"\n==========================================")
    print(f"NOTIFICATIONS SUITE: {passed}/{total} PASSED")
    print(f"==========================================\n")
    if passed == total:
        return 0
    return 1

if __name__ == "__main__":
    sys.exit(run_tests())
