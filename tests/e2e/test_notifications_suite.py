"""
E2E Smoke Suite: Notifications 2.0 (Cloudflare Zero-Knowledge Push-Relay UI & Feed)
Verifies the complete settings UI, feed modal, autosave, location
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
            check(page.locator("#notif-save-sync-btn").count() == 0, "No manual save button: every change saves itself")
            stored = page.evaluate("() => JSON.stringify(Object.entries(localStorage).filter(([k]) => k.includes('bw_push_config')))")
            check('windAlert' in stored and 'false' in stored.split('windAlert')[1][:12], "Changed rule is stored immediately")
            check("Automatisch gespeichert" in page.locator("#notif-sync-status-msg").text_content(), "Status line confirms autosave")

            page.evaluate("""() => {
              const set = (id, v) => { const el = document.getElementById(id); if (el.type === 'checkbox') el.checked = v; else el.value = v; el.dispatchEvent(new Event('change')); };
              set('notif-rule-wind-val', '90'); set('notif-rule-briefing-time', '05:45'); set('notif-rule-hail-val', '75'); set('notif-rule-frost', false);
            }""")
            page.reload(wait_until="domcontentloaded")
            page.wait_for_function("() => typeof window.openSettingsSection === 'function' && document.getElementById('notif-rule-wind-val').value === '90'", timeout=15000)
            restored = page.evaluate("() => ['notif-rule-wind','notif-rule-frost'].map(i => document.getElementById(i).checked).concat(['notif-rule-briefing-time','notif-rule-hail-val'].map(i => document.getElementById(i).value))")
            check(restored == [False, False, "05:45", "75"], f"All changed rules survive a reload ({restored})")
            page.evaluate("() => window.openSettingsSection('settings-sec-notifications', { instant: true })")
            page.wait_for_timeout(300)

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

            # 7. Autosave reaches the push relay: several quick changes -> one transfer with the final state
            ctx = browser.new_context(viewport={"width": 390, "height": 844})
            relay = ctx.new_page()
            relay.on("pageerror", lambda e: page_errors.append(str(e)))
            puts, tests_sent, relay_up = [], [], {"ok": True}
            relay.add_init_script("""
              const sub = { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } };
              const fake = { toJSON: () => sub, unsubscribe: async () => true, options: {}, endpoint: sub.endpoint };
              const reg = { pushManager: { getSubscription: async () => fake, subscribe: async () => fake }, update: async () => {}, addEventListener() {} };
              Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(reg) });
              Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
              Notification.requestPermission = async () => 'granted';
            """)
            install_weather_mocks(relay)

            def on_relay(route):
                req = route.request
                cors = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"}
                if req.method == "OPTIONS":
                    return route.fulfill(status=204, headers=cors)
                if req.url.endswith("/v1/config"):
                    return route.fulfill(status=200, headers=cors, json={"webPushEnabled": True, "vapidPublicKey": "B" + "A" * 86, "env": "staging", "features": ["pollen"]})
                if req.url.endswith("/test"):
                    tests_sent.append(req.post_data_json["kind"])
                    return route.fulfill(status=200, headers=cors, json={"ok": True})
                if req.method == "DELETE":
                    puts.append("DELETE")
                    return route.fulfill(status=200, headers=cors, json={"ok": True})
                if not relay_up["ok"]:
                    return route.fulfill(status=503, headers=cors, json={"error": "down"})
                puts.append(req.post_data_json)
                return route.fulfill(status=200, headers=cors, json={"ok": True})

            relay.route("**/bestweather-push-relay*/**", on_relay)
            relay.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded", timeout=15000)
            relay.wait_for_function("() => typeof window.enablePushNotifications === 'function' && typeof window.openSettingsSection === 'function'", timeout=15000)
            relay.wait_for_timeout(500)
            relay.evaluate("() => window.enablePushNotifications()")
            check(len(puts) == 1, f"Switching notifications on registers once ({len(puts)})")
            change = """(v) => { const el = document.getElementById('notif-rule-wind-val'); el.value = v; el.dispatchEvent(new Event('change')); }"""
            for v in ("45", "75", "90"):
                relay.evaluate(change, v)
            relay.wait_for_timeout(2000)
            check(len(puts) == 2 and puts[-1]["rules"]["windThreshold"] == 90, f"Three quick changes cause one transfer with the last value ({len(puts) - 1})")
            check("Automatisch gespeichert" in relay.locator("#notif-sync-status-msg").text_content(), "Status confirms the transfer")

            relay_up["ok"] = False
            relay.evaluate(change, "45")
            relay.wait_for_timeout(2000)
            check("erneut versucht" in relay.locator("#notif-sync-status-msg").text_content(), "Unreachable relay is reported, not hidden")
            relay_up["ok"] = True
            relay.evaluate("() => window.dispatchEvent(new Event('online'))")
            relay.wait_for_timeout(1000)
            check(puts[-1] != "DELETE" and puts[-1]["rules"]["windThreshold"] == 45, "Pending change is delivered once the relay is back")

            # 8. Pollen alarm: explicit consent, transfer of the current profile, removal when switched off
            pollen_toggle = "() => document.getElementById('notif-rule-pollen').click()"
            relay.evaluate("() => window.openSettingsSection('settings-sec-pollen', { instant: true })")
            count = len(puts)
            relay.evaluate(pollen_toggle)
            check(relay.locator("#pollen-alarm-consent").is_visible() and not relay.locator("#notif-rule-pollen").is_checked(), "Pollen alarm asks for consent before switching on")
            relay.wait_for_timeout(1500)
            check(len(puts) == count, "Nothing is transferred before consent")
            relay.click("#pollen-consent-cancel-btn")
            check(relay.locator("#pollen-alarm-consent").is_hidden() and not relay.locator("#notif-rule-pollen").is_checked(), "Declining consent leaves the alarm off")
            relay.evaluate(pollen_toggle)
            relay.click("#pollen-consent-accept-btn")
            relay.wait_for_timeout(1900)
            sent = puts[-1]
            check(sent["rules"]["pollenAlert"] is True and len(sent["pollenProfile"]["allergens"]) == 5, "Consent activates the alarm on the server")
            check("Aktiv für Erle" in relay.locator("#pollen-alarm-status").text_content() and relay.locator("#pollen-alarm-test-btn").is_visible(), "Row shows the active alarm and a test button")
            relay.click("[data-pollen-preset='summer']")
            relay.wait_for_timeout(1900)
            check(puts[-1]["pollenProfile"]["allergens"] == ["grass"], "Changed allergens reach the server")
            relay.click("#pollen-alarm-test-btn")
            relay.wait_for_timeout(500)
            check(tests_sent == ["pollen"] and "gesendet" in relay.locator("#pollen-alarm-status").text_content(), "Test button sends a pollen test")
            relay_up["ok"] = False
            relay.click("[data-pollen-preset='spring']")
            # Playwright scrolls the button to the top edge, where a tap means "scroll to top" by design
            relay.evaluate("() => document.getElementById('pollen-alarm-test-btn').click()")
            relay.wait_for_timeout(1500)
            check(tests_sent == ["pollen"] and "nicht erreichbar" in relay.locator("#pollen-alarm-status").text_content(), "Unreachable server is reported instead of testing the old profile")
            relay_up["ok"] = True
            relay.evaluate(pollen_toggle)
            relay.wait_for_timeout(1900)
            check(puts[-1]["rules"]["pollenAlert"] is False and "pollenProfile" not in puts[-1], "Switching off removes the allergens from the server")

            count = len(puts)
            relay.evaluate(change, "60")
            relay.evaluate("() => window.disablePushNotifications()")
            relay.wait_for_timeout(2000)
            check(puts[count:] == ["DELETE"], f"Switching off right after a change never re-registers the device ({puts[count:]})")
            ctx.close()

            # 9. iOS app: the device plans the pollen alarm itself, nothing goes to the relay
            ctx = browser.new_context(viewport={"width": 402, "height": 874})
            install_weather_mocks(ctx)
            ios = ctx.new_page()
            ios.on("pageerror", lambda e: page_errors.append(str(e)))
            relay_calls = []
            ios.on("request", lambda r: relay_calls.append(r.url) if "workers.dev/v1/devices" in r.url else None)
            ios.add_init_script("""
              const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
              const entry = (id, ms) => ({ id, dateKey: day(1), level: 2, fireAtMs: ms, title: 'Birke: mäßige Pollenbelastung', body: 'Kempten' });
              window.__pollen = []; window.__plan = { ok: true, checkedUntil: day(2), delivered: [entry('bw_pollen_past', Date.now() - 3600000)], upcoming: [entry('bw_pollen_next', Date.now() + 86400000)] };
              window.BestWeatherNative = {
                isNativeIosApp: true, isOnline: true,
                getPushPermission: async () => 'granted', requestPushPermission: async () => true,
                sendLocalNotification: async () => ({ ok: true }), scheduleDailyBriefing: async () => ({ ok: true }),
                cancelLocalNotifications: async () => { window.__pollen.push('CANCEL'); return { ok: true }; },
                syncPollenAlarm: async (c) => { window.__pollen.push(c); return c ? window.__plan : { ok: true }; }
              };
            """)
            ios.goto(f"http://127.0.0.1:{port}/index.html", wait_until="domcontentloaded", timeout=15000)
            ios.wait_for_function("() => typeof window.openSettingsSection === 'function'", timeout=15000)
            ios.wait_for_timeout(500)
            ios.evaluate("() => window.openSettingsSection('settings-sec-pollen', { instant: true })")
            ios.evaluate(pollen_toggle)
            check(ios.locator("#pollen-alarm-consent").is_hidden() and ios.locator("#notif-rule-pollen").is_checked(), "iOS: no server consent needed, alarm is on")
            ios.evaluate("() => document.getElementById('pollen-alarm-enable-push-btn').click()")
            ios.wait_for_timeout(1700)
            last = ios.evaluate("window.__pollen.at(-1)")
            check(isinstance(last, dict) and last["threshold"] == 2 and len(last["profile"]["allergens"]) == 5 and isinstance(last["lat"], (int, float)), "iOS: device receives place, threshold and allergens")
            check("Nächste Meldung" in ios.locator("#pollen-alarm-status").text_content(), "iOS: next planned alarm is shown")
            feed = """async () => { const m = await new Promise((ok) => { const r = indexedDB.databases ? indexedDB.databases() : []; ok(r); });
              for (const d of m) { const db = await new Promise((ok) => { const q = indexedDB.open(d.name); q.onsuccess = () => ok(q.result); });
                for (const n of db.objectStoreNames) { const all = await new Promise((ok) => { const q = db.transaction(n).objectStore(n).getAll(); q.onsuccess = () => ok(q.result); });
                  const hit = all.filter((e) => String(e && e.id).startsWith('bw_pollen_')).map((e) => e.id); if (hit.length) return hit; } } return []; }"""
            check(ios.evaluate(feed) == ["bw_pollen_past"], "iOS: only delivered alarms appear in the message list")
            ios.evaluate("() => { window.__plan = { ok: false, error: 'offline' }; document.querySelector(\"[data-pollen-preset='summer']\").click(); }")
            ios.wait_for_timeout(1700)
            check(ios.evaluate("window.__pollen.at(-1).profile.allergens") == ["grass"] and "wieder online" in ios.locator("#pollen-alarm-status").text_content(), "iOS: changed allergens are planned again, offline is reported")
            ios.evaluate(pollen_toggle)
            ios.wait_for_timeout(1700)
            check(ios.evaluate("window.__pollen.at(-1)") is None, "iOS: switching off cancels the planned alarms")
            check(relay_calls == [], "iOS: allergens never reach the relay")
            ctx.close()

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
