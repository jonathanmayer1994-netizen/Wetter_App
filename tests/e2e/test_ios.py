"""iOS-Fassung der Seite: Leiste von Swift, Widgets, Regen auf dem Sperrbildschirm, Sicherung und Meldungen der Hülle"""

from app import ROOT, main

# Steht für die Hülle der iOS-App: schreibt mit, was die Seite schickt
SHELL = """
  window.__sent = JSON.parse(sessionStorage.getItem('sent') || '[]');
  const note = (name, content) => { window.__sent.push([name, JSON.parse(JSON.stringify(content ?? null))]); sessionStorage.setItem('sent', JSON.stringify(window.__sent)); };
  window.__answers = { deleteAppData: { ok: true } };
  const answer = (name) => async (content) => { note(name, content); return window.__answers[name] || { ok: true }; };
  Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { bestWeatherNative: { postMessage: (m) => note(m.action, m) } } } });
  window.BestWeatherNative = {
    isNativeIosApp: true, isOnline: true,
    getNetworkStatus: async () => true, getLocationPermission: async () => 'granted',
    getCurrentPosition: async (options) => { note('position', options); return { latitude: 47.55512, longitude: 10.28431, accuracy: 20, altitude: 740, timestamp: Date.now() }; },
    getPushPermission: async () => 'default', requestPushPermission: async () => true, fetchWarningFeed: async () => ({ body: '<feed></feed>' })
  };
  for (const name of ['sendLocalNotification', 'scheduleDailyBriefing', 'cancelLocalNotifications', 'syncPollenAlarm', 'shareText', 'syncAppState', 'deleteAppData']) {
    window.BestWeatherNative[name] = answer(name);
  }
"""
OPEN = {"root": "dist-ios", "init": SHELL}
PLACE = {"best_weather_last_place": '{"name":"Kempten (Allgäu)","lat":47.72671,"lon":10.31682,"elevation":674}'}


def sent(app, name):
    return app.js("(name) => window.__sent.filter(([n]) => n === name).map(([, content]) => content)", name)


def emit(app, name, detail):
    app.js("([name, detail]) => window.dispatchEvent(new CustomEvent(name, { detail }))", [name, detail])
    app.pause(200)


def hide(app):
    app.js("""() => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      document.dispatchEvent(new Event('visibilitychange'));
      delete document.hidden;
    }""")
    app.pause(100)


def test_bar_and_theme(t):
    t.section("Leiste und Design")
    app = t.open(storage=PLACE, **OPEN)
    t.check(not app.visible("#mobile-bottom-nav") and not app.visible(".main-tab-bar"), "die Leiste der Seite ist weg, Swift zeichnet sie")
    first = sent(app, "syncNavState")[-1]
    t.equal([first["activeTab"], first["theme"], first["chromeHidden"]], ["tab-overview", "dark", False], "Swift kennt Tab und Design")
    app.js("() => window.switchTab('tab-map', { fromTabTap: true })")
    app.pause(300)
    t.equal(sent(app, "syncNavState")[-1]["activeTab"], "tab-map", "ein Wechsel kommt an")
    emit(app, "bw:nativeShortcut", {"action": "tab-3"})
    t.check(app.js("() => document.getElementById('tab-sports').classList.contains('active')"), "Tastenkürzel ⌘3 öffnet Sport")
    t.close(app)


def test_widget_state(t):
    t.section("Widgets, Siri und Sicherung")
    app = t.open(storage=PLACE, **OPEN)
    app.wait("() => window.__sent.some(([n]) => n === 'syncAppState')")
    state = sent(app, "syncAppState")[-1]
    t.equal(state["place"], {"name": "Kempten (Allgäu)", "lat": 47.727, "lon": 10.317, "elevation": 674}, "Ort gerundet übergeben")
    t.equal([state["favorites"], state["unit"]], [[], "celsius"], "Favoriten und Einheit")
    t.check("best_weather_last_place" in state["settings"], "Einstellungen gesichert")
    t.check(not any("device" in k or "secret" in k or "vfy" in k for k in state["settings"]), "ohne Kennungen und Zwischenspeicher", list(state["settings"]))
    count = len(sent(app, "syncAppState"))
    hide(app)
    t.equal(len(sent(app, "syncAppState")), count, "unverändert wird nichts noch einmal geschickt")
    app.click("#fav-toggle-btn")
    hide(app)
    t.equal([f["name"] for f in sent(app, "syncAppState")[-1]["favorites"]], ["Kempten (Allgäu)"], "neuer Favorit beim Verlassen der App")
    app.js("() => window.toggleFavoriteLocation({ name: 'Mein Standort (Sonthofen)', lat: 47.51, lon: 10.28, elevation: 740, isGps: true })")
    hide(app)
    t.equal([f["name"] for f in sent(app, "syncAppState")[-1]["favorites"]][-1], "Sonthofen", "ein gemerkter Standort heißt wie sein Ort")
    emit(app, "bw:openPlace", {"name": "Sonthofen", "lat": 47.51, "lon": 10.28, "elevation": 740})
    t.check(app.until("() => document.getElementById('hero-location-name').textContent.includes('Sonthofen')"), "Tippen auf ein Widget öffnet dessen Ort")
    t.close(app)


def test_first_start(t):
    t.section("Erster Start")
    init = SHELL.replace("async () => 'granted'", "async () => 'prompt'")
    app = t.open(root="dist-ios", init=init)
    app.wait("() => window.__sent.some(([n]) => n === 'syncAppState')")
    t.equal(sent(app, "syncAppState")[-1]["place"], None, "der Beispielort kommt in kein Widget")
    t.equal(sent(app, "position"), [], "ohne Wunsch keine Ortung")
    app.click("#first-place-gps-btn")
    app.wait("() => window.__sent.some(([n]) => n === 'position')")
    t.equal(sent(app, "position")[0]["highAccuracy"], False, "fürs Wetter genügt die grobe Ortung")
    t.close(app)


def test_notification_and_delete(t):
    t.section("Mitteilung antippen und alles löschen")
    app = t.open(storage=PLACE, **OPEN)
    emit(app, "bw:openNotificationFeed", {"tab": "tab-mountain", "id": None})
    t.check(app.visible("#notif-modal-overlay") and app.js("() => document.getElementById('tab-overview').classList.contains('active')"), "die Liste öffnet sich, der Bereich dahinter bleibt")
    app.press("Escape")
    app.js("() => window.openSettingsSection('settings-sec-offline', { instant: true })")
    app.settle()
    app.click("#delete-all-data-btn")
    app.click(".confirm-box button:has-text('Alles löschen')")
    app.wait("() => window.__sent.some(([n]) => n === 'deleteAppData')")
    app.wait("() => !!window.state?.weatherData && !localStorage.getItem('best_weather_last_place')")
    app.pause(300)
    order = app.js("() => window.__sent.map(([n]) => n)")
    after = app.js("() => { const i = window.__sent.findIndex(([n]) => n === 'deleteAppData'); return window.__sent.slice(i + 1).filter(([n]) => n === 'syncAppState').map(([, c]) => [c.place?.name ?? null, c.favorites]); }")
    t.check("deleteAppData" in order and all(name != "Kempten (Allgäu)" and favorites == [] for name, favorites in after), "danach kommt nichts Altes zurück", after)
    t.check(app.until("() => document.getElementById('hero-location-name').textContent.includes('Mein Standort')"), "bei erlaubter Ortung öffnet sich danach der eigene Standort")
    t.close(app)


def test_hinge(t):
    """Was DevicePostureBridge.swift beim iPhone Duo schickt: den Falz, solange es halb geklappt ist."""
    t.section("iPhone Duo klappen")
    profile = "() => document.documentElement.dataset.deviceProfile"
    flat = {"sizeClass": "regular", "isMac": False}
    laptop = {**flat, "divisionRect": {"x": 0, "y": 420, "width": 626, "height": 50}, "hingeAngle": 105}
    app = t.open((626, 890), storage=PLACE, **OPEN)
    emit(app, "bw:devicePosture", flat)
    app.settle()
    t.equal(app.js(profile), "duo-inner", "aufgeklappt")
    emit(app, "bw:devicePosture", laptop)
    app.settle()
    t.equal([app.js(profile), app.visible("#bw-tabletop-clock")], ["duo-tabletop", True], "wie ein Laptop: Uhr mit Wetter")
    edges = app.js("""() => [...document.querySelectorAll('.bwt-top-pane > *, .bwt-bottom-deck button')].map((el) => el.getBoundingClientRect())
      .filter((r) => r.bottom > 420 && r.top < 470).length""")
    t.equal(edges, 0, "nichts liegt im Falz")
    hidden = "() => window.__sent.filter(([, content]) => content?.action === 'syncNavState').at(-1)[1].chromeHidden"
    t.equal(app.js(hidden), True, "die Leiste der App macht der Uhr Platz")
    app.shot("duo-laptop")
    app.click("#bwt-exit-btn")
    t.check(app.until(f"() => !({hidden})()"), "nach dem Schließen ist sie wieder da")
    emit(app, "bw:devicePosture", {**laptop, "hingeAngle": 60})
    app.settle()
    t.check(not app.visible("#bw-tabletop-clock"), "geschlossen bleibt die Uhr zu, auch wenn sich der Winkel ändert")
    emit(app, "bw:devicePosture", flat)
    app.settle()
    emit(app, "bw:devicePosture", {**laptop, "hingeAngle": 60})
    app.settle()
    t.equal([app.js(profile), app.visible("#bw-tabletop-clock"), app.visible(".bwt-bottom-deck")], ["duo-tent", True, False], "steil aufgestellt: nur die Uhr")
    t.close(app)

    app = t.open((890, 626), storage=PLACE, **OPEN)
    emit(app, "bw:devicePosture", {**flat, "divisionRect": {"x": 420, "y": 0, "width": 50, "height": 626}, "hingeAngle": 105})
    app.settle()
    t.equal(app.js(profile), "duo-book", "wie ein Buch")
    crossing = app.js("() => [...document.querySelectorAll('#tab-overview .glass-card, .search-input-box, .header-action-group')].map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.left < 469 && r.right > 421).length")
    t.equal(crossing, 0, "weder Karten noch Suche liegen im Falz")
    app.shot("duo-buch")
    t.close(app)


def run(t):
    if not (ROOT / "dist-ios" / "index.html").exists():
        raise SystemExit("Zuerst bauen: npm run build:ios")
    test_bar_and_theme(t)
    test_widget_state(t)
    test_first_start(t)
    test_notification_and_delete(t)
    test_hinge(t)


if __name__ == "__main__":
    main("iOS-Fassung", run)
