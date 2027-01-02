"""Mitteilungen: Regeln, Ort, Anmeldung beim Push-Dienst, Pollen-Alarm mit Einwilligung, Liste der letzten 24 Stunden, iOS-App"""

import json
import re
from urllib.parse import urlsplit

from app import KEMPTEN, PHONE, Services, main
from services import ZUGSPITZE

RELAY = re.compile(r"^https://bestweather-push-relay[^/]*/")
CORS = {"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"}

# Erlaubnis und Anmeldung für Web-Push, wie sie ein Browser nach dem Einschalten liefert
BROWSER_PUSH = """
  const saved = { endpoint: 'https://push.example/abc', keys: { p256dh: 'p', auth: 'a' } };
  const subscription = { endpoint: saved.endpoint, options: {}, toJSON: () => saved, unsubscribe: async () => true };
  const registration = { pushManager: { getSubscription: async () => subscription, subscribe: async () => subscription }, update: async () => {}, addEventListener() {} };
  Object.defineProperty(navigator.serviceWorker, 'ready', { get: () => Promise.resolve(registration) });
  Object.defineProperty(Notification, 'permission', { get: () => 'granted' });
  Notification.requestPermission = async () => 'granted';
"""
DENIED = "Object.defineProperty(Notification, 'permission', { get: () => 'denied' }); Notification.requestPermission = async () => 'denied';"

# Die App für iOS mit einer Brücke, die alle Aufrufe mitschreibt
IOS_APP = """
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const entry = (id, ms) => ({ id, dateKey: day(1), level: 2, fireAtMs: ms, title: 'Birke: mäßige Pollenbelastung', body: 'Kempten' });
  window.__calls = [];
  window.__plan = { ok: true, checkedUntil: day(2), delivered: [entry('bw_pollen_past', Date.now() - 3600000)], upcoming: [entry('bw_pollen_next', Date.now() + 86400000)] };
  const answer = (name, value) => async (content) => { window.__calls.push([name, content ?? null]); return value; };
  window.BestWeatherNative = {
    isNativeIosApp: true, isOnline: true,
    getNetworkStatus: async () => true, getLocationPermission: async () => 'prompt',
    getPushPermission: async () => 'granted', requestPushPermission: async () => true,
    sendLocalNotification: answer('message', { ok: true }), scheduleDailyBriefing: answer('briefing', { ok: true }),
    cancelLocalNotifications: answer('cancel', { ok: true }), fetchWarningFeed: async () => ({ body: '<feed></feed>' }),
    syncPollenAlarm: async (content) => { window.__calls.push(['pollen', content ?? null]); return content ? window.__plan : { ok: true }; },
    syncNavState: async () => null, shareText: async () => ({ ok: true })
  };
"""


class Relay:
    """Steht für den Push-Dienst und merkt sich, was die App ihm schickt."""

    def __init__(self):
        self.calls, self.tests, self.secrets = [], [], set()
        self.is_up = True

    def install(self, app):
        app.context.route(RELAY, self.handle)
        return self

    def handle(self, route):
        request = route.request
        path = urlsplit(request.url).path
        if request.method == "OPTIONS":
            return route.fulfill(status=204, headers=CORS)
        if not self.is_up:
            return route.abort("connectionrefused")
        if path == "/v1/config":
            return route.fulfill(headers=CORS, json={"webPushEnabled": True, "vapidPublicKey": "B" + "A" * 86, "features": ["pollen"]})
        self.secrets.add(request.headers.get("authorization", ""))
        if path == "/v1/devices/me/test":
            self.tests.append(request.post_data_json["kind"])
        else:
            self.calls.append((request.method, request.post_data_json if request.post_data else None))
        return route.fulfill(headers=CORS, json={"ok": True})

    @property
    def last(self):
        return self.calls[-1][1]


def open_settings(app, section="notifications"):
    app.tab("tab-settings")
    app.click(f"[data-settings-target='settings-sec-{section}']")
    app.pause(500)


def set_switch(app, selector, is_on):
    app.page.locator(selector).set_checked(is_on)


def message_ids(app):
    """Kennungen aller gespeicherten Mitteilungen"""
    return app.js("""() => new Promise((resolve) => {
      const request = indexedDB.open('best-weather-db', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('notifications', { keyPath: 'id' }).createIndex('timestamp', 'timestamp');
      request.onsuccess = () => { request.result.transaction('notifications').objectStore('notifications').getAll().onsuccess = (e) => { request.result.close(); resolve(e.target.result.map((n) => n.id).sort()); }; };
    })""")


def store_messages(app, messages):
    """Legt Mitteilungen so ab, wie es der Service Worker bei geschlossener App tut. `ago` in Minuten."""
    app.js("""(messages) => new Promise((resolve) => {
      const request = indexedDB.open('best-weather-db', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('notifications', { keyPath: 'id' }).createIndex('timestamp', 'timestamp');
      request.onsuccess = () => {
        const tx = request.result.transaction('notifications', 'readwrite');
        for (const { ago, ...message } of messages) tx.objectStore('notifications').put({ tag: message.id, read: false, data: {}, body: '', ...message, timestamp: Date.now() - ago * 60000 });
        tx.oncomplete = () => { request.result.close(); resolve(); };
      };
    })""", messages)


def open_with_relay(t, **options):
    relay = Relay()
    app = t.open(PHONE, init=BROWSER_PUSH, start=False, **options)
    relay.install(app)
    app.start()
    return app, relay


def saved_everything(app):
    """Wartet, bis die letzte Änderung gespeichert und beim Push-Dienst angekommen ist."""
    return app.until("() => document.getElementById('notif-sync-status-msg').textContent === 'Automatisch gespeichert'")


def test_rules(t):
    app, _ = open_with_relay(t)
    open_settings(app)
    t.section("Regeln")
    t.check(not app.page.locator("#notif-master-toggle").is_checked() and not app.visible("#notif-settings-btn"), "Mitteilungen sind am Anfang aus")
    t.check(not app.visible("#notif-section-rules"), "ausgeschaltet stehen da keine Regeln")
    t.check("sofort" in app.text("#notif-sync-status-msg"), "die App sagt, dass sie jede Änderung sofort speichert", app.text("#notif-sync-status-msg"))
    set_switch(app, "#notif-master-toggle", True)
    t.check(app.visible("#notif-section-rules"), "nach dem Einschalten sind sie da")
    set_switch(app, "#notif-rule-wind", False)
    set_switch(app, "#notif-rule-frost", False)
    app.page.select_option("#notif-rule-wind-val", "90")
    app.page.fill("#notif-rule-briefing-time", "05:45")
    app.page.locator("#notif-rule-briefing-time").dispatch_event("change")
    t.check(app.js("() => JSON.parse(localStorage.getItem('bw_push_config')).briefingTime") == "05:45", "jede Änderung ist sofort auf dem Gerät gespeichert")
    t.check(saved_everything(app), "und wird bestätigt")
    t.check("is-disabled" in app.page.locator("#notif-rule-item-wind").get_attribute("class"), "eine ausgeschaltete Regel ist blass")
    app.reload()
    open_settings(app)
    state = [app.page.locator(f"#notif-rule-{key}").is_checked() for key in ("wind", "frost", "severe", "hail", "nowcast-rain", "briefing")]
    t.equal(state, [False, False, True, True, True, True], "alle Regeln überstehen den Neustart")
    t.equal([app.page.input_value("#notif-rule-wind-val"), app.page.input_value("#notif-rule-briefing-time")], ["90", "05:45"], "auch Schwelle und Uhrzeit")

    t.section("Ort der Mitteilungen")
    t.equal(app.text("#notif-push-loc-name"), "Kempten (Allgäu)", "ohne eigenen Standort gilt der geöffnete Ort")
    t.check("noch nicht bekannt" in app.text("#notif-push-loc-meta"), "und die App sagt das", app.text("#notif-push-loc-meta"))
    app.click("#notif-loc-mode-fixed")
    t.check(app.visible("#notif-use-current-as-fixed-btn") and not app.visible("#notif-refresh-gps-sync-btn"), "fester Ort: Knopf zum Übernehmen des geöffneten Orts")
    app.load(ZUGSPITZE)
    open_settings(app)
    t.equal(app.text("#notif-push-loc-name"), "Kempten (Allgäu)", "ein gesuchter Ort ändert den festen Ort nicht")
    app.click("#notif-use-current-as-fixed-btn")
    t.equal(app.text("#notif-push-loc-name"), "Zugspitze", "erst der Knopf übernimmt ihn")
    app.click("#notif-loc-mode-gps")
    t.check(app.visible("#notif-refresh-gps-sync-btn") and not app.visible("#notif-use-current-as-fixed-btn"), "eigener Standort: Knopf zum Aktualisieren")
    t.close(app)

    t.section("Ohne Erlaubnis")
    app = t.open(PHONE, init=DENIED)
    open_settings(app)
    app.page.locator("#notif-master-toggle").click()
    app.pause(200)
    t.check(not app.page.locator("#notif-master-toggle").is_checked() and "nicht erlaubt" in app.text("#notif-sync-status-msg"), "der Schalter bleibt aus, und die App nennt den Grund", app.text("#notif-sync-status-msg"))
    t.close(app)


def test_relay(t):
    app, relay = open_with_relay(t)
    t.section("Anmeldung beim Push-Dienst")
    app.pause(300)
    t.equal(relay.calls, [], "ohne Zustimmung geht nichts an den Dienst")
    open_settings(app)
    set_switch(app, "#notif-master-toggle", True)
    saved_everything(app)
    t.equal([method for method, _ in relay.calls], ["PUT"], "Einschalten meldet das Gerät genau einmal an")
    sent = relay.last
    t.equal([sent["platform"], sent["lat"], sent["lon"], sent["tz"], sent["rules"]["locName"]], ["webpush", 47.73, 10.32, "Europe/Berlin", "Kempten (Allgäu)"], "Ort auf rund einen Kilometer gerundet")
    t.check(sent["rules"]["pollenAlert"] is False and "pollenProfile" not in sent, "keine Allergene ohne Einwilligung")
    t.check(app.visible("#notif-settings-btn") and "Verbunden" in app.text("#notif-delivery-text"), "Glocke und Verbindung sind zu sehen", app.text("#notif-delivery-text"))
    t.check(re.fullmatch(r"[0-9a-f]{8}", app.js("() => document.getElementById('notif-device-uuid-label').textContent")), "Kurzform der Gerätekennung")

    count = len(relay.calls)
    for value in ("45", "75", "90"):
        app.page.select_option("#notif-rule-wind-val", value)
    t.equal(app.text("#notif-sync-status-msg"), "Wird gespeichert …", "Änderungen werden gesammelt")
    saved_everything(app)
    t.equal([len(relay.calls) - count, relay.last["rules"]["windThreshold"]], [1, 90], "drei schnelle Änderungen gehen zusammen hinaus")

    t.section("Push-Dienst nicht erreichbar")
    app.allowed_logs.append(r"ERR_CONNECTION_REFUSED|Could not connect|due to access control")
    relay.is_up = False
    app.page.select_option("#notif-rule-wind-val", "45")
    app.until("() => document.getElementById('notif-sync-status-msg').textContent.includes('erneut versucht')")
    t.check("Auf dem Gerät gespeichert" in app.text("#notif-sync-status-msg"), "die App sagt, dass sie es weiter versucht", app.text("#notif-sync-status-msg"))
    t.check("nicht erreichbar" in app.text("#notif-delivery-text") and app.visible("#notif-banner-connect-btn"), "und dass bis dahin nichts kommt", app.text("#notif-delivery-text"))
    relay.is_up = True
    app.js("() => window.dispatchEvent(new Event('online'))")
    app.until("() => document.getElementById('notif-delivery-text').textContent.startsWith('Verbunden')")
    t.equal(relay.last["rules"]["windThreshold"], 45, "wieder erreichbar: Die Änderung kommt an")

    t.section("Testmitteilungen")
    app.js("() => { document.getElementById('notif-tech-accordion').open = true; }")
    app.page.locator("#notif-test-btn").scroll_into_view_if_needed()
    app.click("#notif-test-btn")
    app.until("() => document.getElementById('notif-sync-status-msg').textContent.includes('gesendet.')")
    t.check(relay.tests == ["test"] and app.visible("#app-notice"), "Test über den Push-Dienst, mit sichtbarer Antwort", [relay.tests, app.text("#app-notice")])
    app.click("#notif-test-briefing-btn")
    app.pause(300)
    t.equal(relay.tests, ["test", "briefing"], "täglicher Bericht als Test")

    t.section("Einrichten im Hintergrund")
    t.check(app.js("() => document.getElementById('notif-shortcut-url').textContent").endswith("/v1/devices/me/location"), "Adresse für den Kurzbefehl")
    app.js("() => { navigator.clipboard.writeText = async (text) => { window.__copied = text; }; }")
    app.js("() => document.getElementById('notif-copy-shortcut-auth-btn').click()")
    app.pause(100)
    t.check(app.js("() => window.__copied") in relay.secrets, "der kopierte Schlüssel ist der des Geräts")
    count = len(relay.calls)
    app.reload()
    app.pause(600)
    t.equal(relay.calls[count:], [], "ein Neustart meldet ein angemeldetes Gerät nicht noch einmal an")

    t.section("Abmelden")
    open_settings(app)
    count = len(relay.calls)
    app.page.select_option("#notif-rule-wind-val", "60")
    set_switch(app, "#notif-master-toggle", False)
    app.pause(1800)
    t.equal([method for method, _ in relay.calls[count:]], ["DELETE"], "Ausschalten gleich nach einer Änderung löscht nur")
    t.check("gelöscht" in app.text("#notif-sync-status-msg") and not app.visible("#notif-settings-btn"), "die App bestätigt die Löschung", app.text("#notif-sync-status-msg"))
    set_switch(app, "#notif-master-toggle", True)
    saved_everything(app)
    relay.is_up = False
    set_switch(app, "#notif-master-toggle", False)
    app.until("() => document.getElementById('notif-sync-status-msg').textContent.includes('nicht erreichbar')")
    t.check("holt die App automatisch nach" in app.text("#notif-sync-status-msg"), "ohne Verbindung verspricht sie keine Löschung", app.text("#notif-sync-status-msg"))
    relay.is_up = True
    count = len(relay.calls)
    app.reload()
    app.pause(600)
    t.equal([method for method, _ in relay.calls[count:]], ["DELETE"], "und holt sie beim nächsten Start nach")
    t.close(app)


def test_pollen(t):
    app, relay = open_with_relay(t)
    open_settings(app)
    set_switch(app, "#notif-master-toggle", True)
    saved_everything(app)
    open_settings(app, "pollen")
    t.section("Pollen-Alarm im Web")
    count = len(relay.calls)
    app.page.locator("#notif-rule-pollen").click()
    t.check(app.visible("#pollen-alarm-consent") and not app.page.locator("#notif-rule-pollen").is_checked(), "erst fragt die App nach der Einwilligung")
    t.check("Gesundheitsdaten" in app.text("#pollen-consent-text"), "und nennt, worum es geht")
    app.pause(1500)
    t.equal(relay.calls[count:], [], "vorher geht nichts an den Dienst")
    app.click("#pollen-consent-cancel-btn")
    t.check(not app.visible("#pollen-alarm-consent") and not app.page.locator("#notif-rule-pollen").is_checked(), "Abbrechen lässt den Alarm aus")
    app.page.locator("#notif-rule-pollen").click()
    app.click("#pollen-consent-accept-btn")
    app.pause(1700)
    t.check(relay.last["rules"]["pollenAlert"] is True and len(relay.last["pollenProfile"]["allergens"]) == 5, "Einwilligen überträgt die Allergene", relay.last)
    t.check(app.text("#pollen-alarm-status").startswith("Aktiv für Erle") and app.visible("#pollen-alarm-test-btn"), "der Alarm ist aktiv und lässt sich testen", app.text("#pollen-alarm-status"))
    app.click("[data-pollen-preset='summer']")
    app.pause(1700)
    t.equal(relay.last["pollenProfile"]["allergens"], ["grass"], "geänderte Allergene kommen beim Dienst an")
    app.click("#pollen-alarm-test-btn")
    app.until("() => document.getElementById('pollen-alarm-status').textContent === 'Test gesendet.'")
    t.equal([relay.tests, app.text("#pollen-alarm-status")], [["pollen"], "Test gesendet."], "Testmitteilung")

    app.allowed_logs.append(r"ERR_CONNECTION_REFUSED|Could not connect|due to access control")
    relay.is_up = False
    app.click("[data-pollen-preset='spring']")
    app.click("#pollen-alarm-test-btn")
    app.until("() => document.getElementById('pollen-alarm-status').textContent.includes('nicht erreichbar')")
    t.check(relay.tests == ["pollen"] and "nicht geklappt" in app.text("#pollen-alarm-status"), "ohne Verbindung prüft der Dienst nicht das alte Profil", app.text("#pollen-alarm-status"))
    relay.is_up = True
    set_switch(app, "#notif-rule-pollen", False)
    app.pause(1700)
    t.check(relay.last["rules"]["pollenAlert"] is False and "pollenProfile" not in relay.last, "Ausschalten löscht die Allergene beim Dienst", relay.last)
    t.close(app)


def test_feed(t):
    app, _ = open_with_relay(t)
    open_settings(app)
    set_switch(app, "#notif-master-toggle", True)
    saved_everything(app)
    t.section("Liste der letzten 24 Stunden")
    app.click("#notif-settings-btn")
    app.pause(200)
    t.check(app.visible("#notif-modal-overlay") and app.visible("#notif-feed-empty") and not app.visible("#notif-feed-toolbar"), "leer: Hinweis statt Knöpfen")
    app.press("Escape")
    t.check(not app.visible("#notif-modal-overlay"), "Escape schließt")
    store_messages(app, [
        {"id": "bericht-1", "type": "briefing", "title": "Tageswetter", "body": "Früh", "ago": 380, "data": {"dateString": "2026-11-24", "tab": "tab-overview"}},
        {"id": "bericht-2", "type": "briefing", "title": "Tageswetter", "body": "Neu", "ago": 370, "data": {"dateString": "2026-11-24", "tab": "tab-overview"}},
        {"id": "wind-1", "type": "wind", "title": "Böen bis 72 km/h", "body": "Kempten", "ago": 20, "data": {"tab": "tab-mountain"}},
        {"id": "wind-2", "type": "wind", "title": "Böen bis 72 km/h", "body": "Kempten", "ago": 5, "data": {"tab": "tab-mountain"}},
        {"id": "frost-alt", "type": "frost", "title": "Frost", "body": "gestern", "ago": 25 * 60},
        {"id": "regen", "type": "nowcast_rain", "title": "<b>Regen</b> ab 14 Uhr", "body": "Kempten", "ago": 90},
    ])
    app.reload()
    t.check(app.reach(lambda: app.visible("#notif-unread-dot")), "ungelesen: Punkt an der Glocke")
    app.click("#notif-settings-btn")
    app.pause(200)
    titles = [re.sub(r"\s+", " ", s).strip() for s in app.all("#notif-feed-list .notif-feed-title").all_inner_texts()]
    t.equal(titles, ["Böen bis 72 km/h", "<b>Regen</b> ab 14 Uhr", "Tageswetter"], "neueste zuerst, ohne Wiederholungen und ohne Altes, Text bleibt Text")
    times = [re.sub(r"\s+", " ", s).strip() for s in app.all("#notif-feed-list .notif-feed-time").all_inner_texts()]
    t.equal(times, ["vor 5 Min.", "Heute, 11:50 Uhr", "Heute, 07:10 Uhr"], "mit Uhrzeit")
    t.equal(message_ids(app), ["bericht-2", "regen", "wind-2"], "Wiederholungen und Altes sind auch gelöscht")
    app.shot("mitteilungen-liste")
    app.click("[data-notif-id='wind-2']")
    app.pause(200)
    # Die Karte lädt erst beim ersten Öffnen; die Ebene steht fest, sobald sie da ist
    is_open = app.until("() => document.getElementById('tab-map').classList.contains('active') && !!window.state.map.instance && window.state.map.activeOverlay === 'wind'")
    t.check(is_open and not app.visible("#notif-modal-overlay"), "Antippen öffnet die Windkarte", app.js("() => window.state.map.activeOverlay"))
    app.js("() => window.switchTab('tab-overview')")
    app.settle()
    app.click("#notif-settings-btn")
    app.pause(200)
    t.equal(app.all("#notif-feed-list .is-unread").count(), 2, "die angetippte ist gelesen")
    app.click("#notif-feed-mark-read-btn")
    app.pause(200)
    t.check(app.all("#notif-feed-list .is-unread").count() == 0 and not app.visible("#notif-unread-dot"), "alle gelesen: kein Punkt mehr")
    app.click("#notif-feed-clear-btn")
    app.pause(200)
    t.check(app.visible("#notif-feed-empty") and message_ids(app) == [], "alle löschen")
    app.click("#notif-goto-settings-btn")
    app.pause(600)
    t.check(app.js("() => document.getElementById('tab-settings').classList.contains('active')") and app.visible("#notif-master-toggle"), "weiter zu den Einstellungen")

    t.section("Start durch Antippen einer Mitteilung")
    store_messages(app, [{"id": "sturm", "type": "severe", "title": "Gewitter ab 14 Uhr", "body": "Kempten", "ago": 2, "data": {"tab": "tab-mountain"}}])
    app.start("?openNotif=1&tab=tab-mountain&notifId=sturm")
    app.pause(300)
    t.check(app.visible("#notif-modal-overlay") and app.js("() => document.getElementById('tab-overview').classList.contains('active')"), "die Liste ist offen, der Bereich dahinter bleibt")
    t.check("is-highlighted" in app.page.locator("[data-notif-id='sturm']").get_attribute("class"), "die angetippte ist hervorgehoben")
    t.equal(app.js("() => location.search"), "", "die Adresse ist aufgeräumt")
    t.close(app)


def test_ios(t):
    services = Services()
    app = t.open(PHONE, services=services, init=IOS_APP, storage={"best_weather_last_place": json.dumps(KEMPTEN)})
    calls = lambda name: app.js("(name) => window.__calls.filter(([n]) => n === name).map(([, content]) => content)", name)  # noqa: E731
    open_settings(app)
    t.section("iOS-App: alles auf dem Gerät")
    t.check(not app.visible("#notif-relay-delete-btn") and not app.visible("#notif-tech-accordion"), "keine Angaben zum Push-Dienst")
    t.equal(calls("message"), [], "ausgeschaltet kommt nichts")
    set_switch(app, "#notif-master-toggle", True)
    app.pause(1500)
    planned = calls("briefing")[-1]
    t.equal([planned["enabled"], planned["hour"], planned["minute"], planned["title"]], [True, 7, 0, "📊 Tageswetter für Kempten (Allgäu)"], "die tägliche Erinnerung ist geplant")
    app.page.fill("#notif-rule-briefing-time", "06:30")
    app.page.locator("#notif-rule-briefing-time").dispatch_event("change")
    app.pause(1500)
    t.equal([calls("briefing")[-1]["hour"], calls("briefing")[-1]["minute"], app.text("#notif-sync-status-msg")], [6, 30, "Automatisch gespeichert"], "eine neue Uhrzeit wird übernommen")

    open_settings(app, "pollen")
    app.page.locator("#notif-rule-pollen").click()
    t.check(not app.visible("#pollen-alarm-consent") and app.page.locator("#notif-rule-pollen").is_checked(), "Pollen-Alarm ohne Einwilligung, denn nichts verlässt das Gerät")
    app.pause(1500)
    config = calls("pollen")[-1]
    t.equal([config["threshold"], len(config["profile"]["allergens"]), config["locName"], config["elevation"]], [2, 5, "Kempten (Allgäu)", 674], "das Gerät bekommt Ort, Stufe und Allergene")
    t.check("Nächste Meldung" in app.text("#pollen-alarm-status"), "die nächste Meldung steht da", app.text("#pollen-alarm-status"))
    t.equal([i for i in message_ids(app) if i.startswith("bw_pollen")], ["bw_pollen_past"], "in der Liste nur, was schon zugestellt wurde")
    app.js("() => { window.__plan = { ok: false, error: 'offline' }; }")
    app.click("[data-pollen-preset='summer']")
    app.pause(1500)
    t.check(calls("pollen")[-1]["profile"]["allergens"] == ["grass"] and "wieder online" in app.text("#pollen-alarm-status"), "ohne Netz holt die App die Planung nach", app.text("#pollen-alarm-status"))
    app.page.locator("#notif-rule-pollen").click()
    app.pause(1500)
    t.equal(calls("pollen")[-1], None, "Ausschalten löscht die geplanten Meldungen")

    t.section("iOS-App: Warnungen beim Laden des Wetters")
    before = len(calls("message"))
    app.load(KEMPTEN)
    app.pause(500)
    shown = [m["title"] for m in calls("message")[before:]]
    t.equal(shown, [], "beim zweiten Laden wiederholt sich keine Warnung")
    first = [m["title"] for m in calls("message")]
    t.check(len(first) == len(set(first)), "jede Warnung kommt einmal", first)
    services.events[(0, 14)] = {"precipitation": 6.0, "weather_code": 95, "wind_gusts_10m": 85, "precipitation_probability": 90, "cape": 1500}
    app.load(KEMPTEN)
    app.pause(500)
    t.equal(len(calls("message")), before, "kurz danach gilt noch dieselbe Vorhersage")
    app.page.clock.fast_forward("11:00")
    app.load(KEMPTEN)
    app.pause(500)
    news = calls("message")[before:]
    t.check(any("Gewitter" in m["title"] for m in news) and all(m["body"] for m in news), "nach elf Minuten meldet sie ein neues Gewitter", news)
    listed = message_ids(app)
    app.load(ZUGSPITZE)
    app.pause(500)
    t.equal(len(calls("message")), before + len(news), "ein anderer Ort löst keine Warnung für den Heimatort aus")
    t.check(all(m["id"] in listed for m in news), "jede Warnung steht auch in der Liste", listed)

    open_settings(app)
    set_switch(app, "#notif-master-toggle", False)
    app.pause(300)
    t.check(len(calls("cancel")) >= 1 and app.text("#notif-sync-status-msg") == "Mitteilungen sind aus.", "Ausschalten löscht alles Geplante", app.text("#notif-sync-status-msg"))
    t.close(app)
    t.check(not [u for u in services.requests if "workers.dev" in u], "nichts geht an den Push-Dienst")


def run(t):
    test_rules(t)
    test_relay(t)
    test_pollen(t)
    test_feed(t)
    test_ios(t)


main("Mitteilungen", run)
