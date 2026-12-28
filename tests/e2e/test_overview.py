"""Übersicht: Werte für jetzt, Stunden, zehn Tage, Fenster und Warnungen vor dem festen Wettertag aus services.py"""

from datetime import timedelta

from app import DESKTOP, NOW, PHONE, Services, main
from services import alert

EMOJI = r"/[\u{1F300}-\u{1FAFF}\u2600-\u27BF\u2B50\uFE0F]/u"
# Diese Zeichen sind Schrift, keine bunten Symbole
PLAIN_SIGNS = "✕✓✗★☆→←↑↓↗↘▾▸›"


def tile(app, label):
    """Text der Stundenkachel mit dieser Beschriftung."""
    return app.js("(label) => [...document.querySelectorAll('.hourly-item')].find((e) => e.querySelector('.ht-label').textContent.replace(/\\s/g, ' ') === label)"
                  "?.innerText.replace(/\\s+/g, ' ').trim() || ''", label)


def painted_emoji(app):
    """Bunte Symbole, die trotz eigener Zeichnungen sichtbar wären."""
    return app.js(f"""(plain) => {{
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const found = [];
      while (walker.nextNode()) {{
        const el = walker.currentNode.parentElement;
        const text = walker.currentNode.textContent;
        if ({EMOJI}.test(text) && [...text].some((c) => {EMOJI}.test(c) && !plain.includes(c)) && !['SCRIPT', 'STYLE'].includes(el.tagName) && el.checkVisibility()) found.push(text.trim().slice(0, 40));
      }}
      return found;
    }}""", PLAIN_SIGNS)


def cut_texts(app, selectors):
    """Elemente, deren Text breiter ist als ihr Platz."""
    return app.js("""(selectors) => selectors.flatMap((s) => [...document.querySelectorAll(s)])
      .filter((e) => e.checkVisibility() && e.scrollWidth > e.clientWidth + 1).map((e) => e.className + ': ' + e.innerText)""", selectors)


def test_now(t, app):
    t.section("Werte für jetzt")
    t.equal(app.text("#hero-location-name"), "Kempten (Allgäu)", "Ortsname")
    t.equal(app.text("#hero-elevation-pill"), "674 m", "Höhe")
    t.equal(app.text("#hero-current-temp"), "9", "Temperatur")
    t.equal([app.text(f"#hero-temp-{k}") for k in ("min", "max", "apparent")], ["2°", "9°", "6°"], "Tiefst-, Höchst- und gefühlte Temperatur")
    t.equal(app.text("#hero-measurement"), "Gemessen 8,1 °C · Kempten (705 m), 1,4 km · 13:10 Uhr", "Messwert mit Station, Höhe, Entfernung und Uhrzeit")
    t.equal([app.text("#hero-source-badge"), app.text("#hero-update-time")], ["Open-Meteo", "Stand 13:20 Uhr"], "Quelle und Stand der Vorhersage")
    t.equal(app.text("#official-warnings-row"), "Keine amtliche Warnung · Deutscher Wetterdienst, 13:20 Uhr", "geprüft und keine Warnung")
    now = app.js("() => { const e = document.querySelector('.hourly-item.current-now'); return [e.querySelector('.hourly-icon').getAttribute('aria-label'), e.querySelector('.hourly-temp').textContent]; }")
    t.equal(now, [app.text("#hero-condition-text"), app.text("#hero-current-temp") + "°"], "Kachel „Jetzt“ nennt dasselbe wie der Kopf")
    t.check(not app.visible("#hero-hazard-alert"), "kein Gefahrenhinweis ohne Gefahr")


def test_hours(t, app):
    t.section("Stunden")
    t.equal(app.text(".rain-course-text"), "Regen beginnt gegen 14:55 Uhr", "Regenbeginn aus dem Radar")
    t.equal(app.text(".rain-course-source"), "DWD-Radar, Stand 13:15 Uhr · bis 1,2 mm/h", "Quelle und Stand des Radars")
    t.equal(app.text("#hourly-best-window"), "Beste Zeit draußen: heute 13 bis 15 Uhr, trocken · 9° · wenig Wind", "beste Zeit draußen")
    t.equal(tile(app, "+1 h 30"), "+1 h 30 14:50 9° 12 km/h", "14:50 Uhr laut Radar noch trocken")
    t.equal(tile(app, "+1 h 45"), "+1 h 45 15:05 1,2 mm/h 9° 12 km/h", "15:05 Uhr Regen laut Radar")
    t.check("%" not in app.js("() => [...document.querySelectorAll('.next5m, .current-now')].map((e) => e.innerText).join()"), "keine Modell-Wahrscheinlichkeit, wo das Radar misst")
    steps = app.js("() => [...document.querySelectorAll('.next5m .ht-label')].map((e) => e.textContent.replace(/\\s/g, ' '))")
    t.equal(steps, [f"+{m} min" for m in range(5, 65, 5)], "Fünf-Minuten-Schritte der nächsten Stunde")

    app.click("#hgt-btn-hourly")
    t.equal(app.all("#hgt-btn-hourly").get_attribute("aria-pressed"), "true", "Wechsel auf ganze Stunden")
    t.equal(tile(app, "14:00"), "14:00 36 min 9° 12 km/h", "14 Uhr ist trocken: Der Regen beginnt erst um 15 Uhr")
    t.equal([tile(app, "15:00"), tile(app, "16:00")], ["15:00 1,2 mm/h 9° 12 km/h", "16:00 0,8 mm/h 8° 12 km/h"], "Mengen stehen an der Stunde, in der es regnet")
    t.equal(tile(app, "17:00"), "17:00 8° 12 km/h", "17 Uhr ist wieder trocken")
    centered = app.js("() => { const n = document.querySelector('.current-now').getBoundingClientRect(); return n.left >= 0 && n.right <= innerWidth; }")
    t.check(centered, "„Jetzt“ ist im Bild")
    app.click("#hgt-btn-highres")


def test_rain_chart(t, app):
    t.section("Regenverlauf im Diagramm")
    plot = app.all(".rain-chart-plot")
    tip = "() => { const e = document.querySelector('.rain-chart-tip'); return e.hidden ? '' : e.innerText.replace(/\\s+/g, ' ').trim(); }"
    # In der Mitte des Bildschirms liegt nichts über dem Diagramm, unten wäre es die Leiste
    app.js("() => document.querySelector('.rain-chart').scrollIntoView({ block: 'center' })")
    app.pause(200)
    height = app.js("() => document.querySelector('.rain-chart').getBoundingClientRect().height")
    t.check(height <= 24, "Diagramm und Beschriftung stehen in einer flachen Zeile", f"{height:.0f} px")
    t.equal(app.js(tip), "", "ohne Zeiger kein Feld")

    def hover(index):
        box = plot.bounding_box()
        app.page.mouse.move(box["x"] + box["width"] * (index + 0.5) / 24, box["y"] + box["height"] / 2)

    # 24 Schritte von 13:20 bis 15:15 Uhr, Regen ab 14:55 Uhr
    hover(19)
    t.equal(app.js(tip), "14:55 Uhr · in 1 h 35 min Sonne und Schauer 1,2 mm/h Radar-Vorhersage", "Feld nennt Uhrzeit, Wetter, Menge und Herkunft")
    hover(18)
    t.equal(app.js(tip), "14:50 Uhr · in 1 h 30 min Kein Niederschlag 0,0 mm/h Radar-Vorhersage", "der Abschnitt davor ist trocken")
    inside = """() => { const [a, b] = ['.rain-chart-tip', '.rain-chart'].map((s) => document.querySelector(s).getBoundingClientRect());
      return a.left >= b.left - 1 && a.right <= b.right + 1 && a.bottom <= b.top; }"""
    for index in (0, 23):
        hover(index)
        t.check(app.js(inside), "Feld bleibt am Rand in der Karte und verdeckt die Balken nicht", f"Schritt {index}")
    app.js("() => window.renderOverviewTab(window.state.weatherData)")
    t.check(app.js(tip).startswith("15:15 Uhr"), "Feld bleibt beim Auffrischen offen", app.js(tip))
    app.page.mouse.move(2, 2)
    t.equal(app.js(tip), "", "Feld schließt, wenn der Zeiger geht")

    plot.focus()
    app.press("End")
    app.press("ArrowLeft")
    t.check(app.js(tip).startswith("15:10 Uhr"), "Pfeiltasten wählen den Abschnitt", app.js(tip))
    t.check(plot.get_attribute("aria-valuetext").startswith("15:10 Uhr"), "Vorlesehilfen hören dasselbe")
    app.js("() => window.renderOverviewTab(window.state.weatherData)")
    t.check(app.js("() => document.activeElement.matches('.rain-chart-plot')") and app.js(tip).startswith("15:10 Uhr"), "Fokus und Auswahl überstehen das Auffrischen")
    app.press("Escape")
    t.equal(app.js(tip), "", "Escape schließt das Feld")
    plot.tap()
    t.check(app.js(tip) != "", "Antippen öffnet das Feld, und es bleibt stehen")
    app.all(".hourly-card .card-title").first.tap()
    t.equal(app.js(tip), "", "Antippen daneben schließt es")


def test_days(t, app):
    t.section("Zehn Tage auf dem iPhone")
    shown = "() => [...document.querySelectorAll('.daily-interactive-row')].filter((e) => e.checkVisibility()).length"
    t.equal(app.js(shown), 3, "zuerst drei Tage")
    t.equal([app.text(f"#daily-item-{i} .daily-interactive-row") for i in range(3)], [
        "Heute 24. Nov. Sonne und Schauer 2° / 9° › 4,4 h 2,0 mm · 80 %",
        "Mittwoch 25. Nov. Gewitter 3° / 10° › 4,8 h 4,0 mm · 60 %",
        "Donnerstag 26. Nov. Sonnig 4° / 11° › 8,5 h 5 %",
    ], "Wetter, Temperaturen, Sonnenstunden und Regen je Tag")
    app.click("#daily-expand-toggle-btn")
    t.equal([app.js(shown), app.all("#daily-expand-toggle-btn").get_attribute("aria-expanded")], [10, "true"], "alle zehn Tage aufgeklappt")
    friday = app.text("#daily-item-3 .daily-interactive-row")
    t.check("Schneefall" in friday and "4,2 cm" in friday, "Freitag mit Schneefall", friday)
    t.equal(cut_texts(app, [".daily-cond-text", ".daily-precip-chip", ".dsm-hours", ".daily-date-cell"]), [], "nichts abgeschnitten")
    app.js("() => window.renderOverviewTab(window.state.weatherData)")
    t.equal(app.js(shown), 10, "bleibt beim Auffrischen aufgeklappt")
    app.click("#daily-expand-toggle-btn")
    app.pause(100)
    top = app.js("() => document.querySelector('.daily-card').getBoundingClientRect().top")
    t.check(app.js(shown) == 3 and 0 <= top <= 60, "Einklappen führt an den Anfang der Vorhersage zurück", f"Karte beginnt bei {top:.0f}")


def test_day_details(t, app):
    t.section("Einzelner Tag")
    app.js("() => document.querySelector('#daily-item-0').scrollIntoView({ block: 'center' })")
    before = app.js("() => scrollY")
    app.click("#daily-item-0 .daily-interactive-row")
    app.pause(300)
    t.equal(app.js("() => scrollY"), before, "Seite springt beim Öffnen nicht")
    chart = "#inline-accordion-0 .day-chart-svg-wrap"
    t.equal(app.js("() => [...document.querySelectorAll('#inline-accordion-0 .dc-axis span')].map((e) => e.textContent)"), ["0", "3", "6", "9", "12", "15", "18", "21", "24"], "Zeitachse")
    zones = app.js("""() => { const plot = document.querySelector('#inline-accordion-0 .day-chart-svg-wrap').getBoundingClientRect();
      return [...document.querySelectorAll('#inline-accordion-0 .dc-zone')].map((e) => { const b = e.getBoundingClientRect();
        return [e.textContent.replace(/[^A-Za-z]/g, ''), ...[b.left, b.right].map((x) => Math.round((x - plot.left) / plot.width * 24 * 10) / 10)]; }); }""")
    rise, sunset = [int(h) + int(m) / 60 for h, m in (x.split(":") for x in app.js("() => [...document.querySelectorAll('#inline-accordion-0 .dc-suntimes span')].map((e) => e.textContent.match(/\\d+:\\d+/)?.[0]).filter(Boolean)"))]
    t.equal([z[0] for z in zones], ["Nacht", "Tag", "Nacht"], "Tag und Nacht sind benannt")
    edges = [0, rise, rise, sunset, sunset, 24]
    t.check(len(zones) == 3 and all(abs(a - b) <= 0.1 for a, b in zip([x for z in zones for x in z[1:]], edges)), "Tag und Nacht wechseln bei Aufgang und Untergang", f"{zones} {rise:.2f} {sunset:.2f}")
    box = app.all(chart).bounding_box()
    app.page.mouse.move(box["x"] + box["width"] * 15.5 / 24, box["y"] + box["height"] / 2)
    app.pause(100)
    t.equal(app.text("#inline-accordion-0 .dch-val-time"), "15 bis 16 Uhr", "Diagramm folgt dem Zeiger")
    t.equal(app.text("#inline-accordion-0 .dch-val-precip"), "1,2 mm (80 %)", "Regen dieser Stunde")
    app.all(chart).focus()
    app.press("Home")
    app.press("ArrowRight")
    t.equal(app.all(chart).get_attribute("aria-valuetext"), "1 bis 2 Uhr: 2°, 0 min Sonne, 0,0 mm (5 %) Niederschlag", "Pfeiltasten lesen den Tag Stunde für Stunde")
    facts = app.text("#inline-accordion-0 .inline-stats-grid")
    t.equal(facts, "Wind 12 km/h Böen 58 km/h Niederschlag 2,0 mm Risiko 80 % Höchster UV-Index 1 niedrig Gefühlt -1° bis 6°", "Tageswerte")
    t.check(app.until("() => !document.querySelector('#inline-accordion-0 .ish-agreement').hidden"), "Einigkeit der Modelle")

    app.click("#inline-accordion-0 .inline-modal-launch-btn")
    t.check(app.visible("#day-detail-modal"), "Tagesfenster geht auf")
    t.equal(app.text("#modal-day-name"), "Heute, Dienstag, 24. November", "Tag im Titel")
    body = app.text("#day-modal-body")
    t.check("58" in body and "2,0" in body, "Böen und Regenmenge stehen im Fenster", body[:200])
    t.equal(cut_texts(app, ["#day-modal-body .bento-sub-title", "#day-modal-body dd", "#day-modal-body .fact-sub"]), [], "nichts abgeschnitten")
    app.press("Escape")
    t.check(not app.visible("#day-detail-modal"), "Escape schließt es")
    t.check(app.js("() => document.activeElement.classList.contains('inline-modal-launch-btn')"), "danach liegt der Fokus wieder am Knopf")
    app.click("#inline-accordion-0 .inline-modal-launch-btn")
    app.click("#close-modal-btn")
    t.check(not app.visible("#day-detail-modal"), "✕ schließt es")


def test_sheets(t, app):
    t.section("Kacheln und ihre Fenster")
    expected = {
        "#uv-index-val": ("1", "UV-Index", "von jetzt an höchstens 1 um 13 Uhr"),
        "#wind-speed-val": ("12 km/h", "Wind und Böen", "Stärkste Böen: 58 km/h ab 16 Uhr."),
        "#sunset-time-val": ("16:33", "Sonne und Mond", "Hell genug ohne Licht 07:05 bis 17:07 Uhr"),
        "#precip-total-val": ("2,0 mm", "Niederschlag", "nächste 24 Stunden 2,0 mm letzte 24 Stunden 0,0 mm"),
        "#humidity-val": ("78 %", "Feuchte und Taupunkt", "Taupunkt 5 °C"),
        "#pressure-val": ("1013 hPa", "Luftdruck", "-3,6 hPa in den letzten 3 Stunden"),
    }
    for selector, (value, title, detail) in expected.items():
        shown = app.text(selector)
        app.js("(s) => document.querySelector(s).closest('.bento-grid > *').scrollIntoView({ block: 'center' })", selector)
        app.all(selector).first.click()
        app.pause(150)
        text = app.text("#bento-detail-modal .modal-card")
        t.check(shown == value and app.text("#bdm-title") == title and detail in text, f"{title}: {value}", f"{shown} | {text[:260]}")
        app.press("Escape")
        t.check(not app.visible("#bento-detail-modal"), "  schließt mit Escape")


def test_models(t, app):
    t.section("Wie sicher ist die Vorhersage?")
    asked = lambda: sum("precipitation,wind_speed_10m&models=" in url for url in app.services.requests)
    button = app.all("#expert-mode-toggle-btn")
    app.click("#expert-mode-toggle-btn")
    t.equal(button.get_attribute("aria-expanded"), "true", "ein Tipp öffnet den Vergleich")
    t.check(app.until("() => document.querySelector('#model-chart svg')"), "Diagramm der Wettermodelle")
    t.equal(asked(), 1, "Modelle nur einmal abgefragt")
    first = app.text("#multi-model-card")
    t.check(all(name in first for name in ("ICON", "ECMWF", "GFS")), "drei Modelle benannt", first[:300])
    buttons = app.all("#multi-model-card .met-btn")
    for i in range(buttons.count()):
        buttons.nth(i).click()
        t.equal([buttons.nth(k).get_attribute("aria-pressed") for k in range(buttons.count())].count("true"), 1, f"Größe „{buttons.nth(i).inner_text().strip()}“")
    app.click("#expert-mode-toggle-btn")
    t.check(not app.visible("#expert-details-container"), "wieder zugeklappt")


def test_surroundings(t, app):
    t.section("Suche mit Tastenkürzel, Favorit, Symbole")
    app.press("ControlOrMeta+k")
    t.check(app.visible("#spotlight-modal-overlay") and app.js("() => document.activeElement.id === 'spotlight-search-input'"), "⌘K öffnet die Suche")
    app.press("Escape")
    t.check(not app.visible("#spotlight-modal-overlay"), "Escape schließt sie")
    app.click("#fav-toggle-btn")
    t.check(app.all("#fav-toggle-btn.favorited").count() == 1 and "Kempten" in app.text("#overview-favorites-strip"), "Stern merkt den Ort")
    app.click("#fav-toggle-btn")
    t.check(app.all("#fav-toggle-btn.favorited").count() == 0 and "Kempten" not in app.text("#overview-favorites-strip"), "zweiter Tipp entfernt ihn")
    t.equal(painted_emoji(app), [], "eigene Symbole statt bunter Emoji")
    t.equal(app.js("() => document.documentElement.scrollWidth - innerWidth"), 0, "Seite ist nicht breiter als der Bildschirm")


def test_desktop(t):
    app = t.open(DESKTOP)
    app.pause(300)
    t.section("Breiter Bildschirm")
    t.equal(app.js("() => [...document.querySelectorAll('.daily-interactive-row')].filter((e) => e.checkVisibility()).length"), 10, "alle zehn Tage sofort sichtbar")
    t.check(not app.visible("#daily-expand-toggle-btn"), "kein Knopf zum Ausklappen")
    columns = app.js("() => [...document.querySelectorAll('#desktop-overview-grid > .tab-column')].map((e) => Math.round(e.getBoundingClientRect().left))")
    t.check(len(columns) == 2 and columns[0] < columns[1], "zwei Spalten", columns)
    t.equal(cut_texts(app, [".daily-cond-text", ".daily-astro-pill", ".daily-precip-chip"]), [], "Wetter und Sonnenzeiten vollständig")
    app.click("#daily-item-1 .daily-interactive-row")
    app.pause(200)
    parts = app.js("() => ['.inline-day-chart-card', '.inline-day-facts'].map((s) => document.querySelector('#inline-accordion-1 ' + s).getBoundingClientRect()).map((r) => [Math.round(r.left), Math.round(r.top)])")
    t.check(parts[0][0] < parts[1][0] and abs(parts[0][1] - parts[1][1]) < 40, "Diagramm und Tageswerte nebeneinander", parts)


def test_warning_days(t):
    """Angekündigte Warnungen in der Zehn-Tage-Liste: Donnerstag 9:20 bis 15:20 Uhr Gelb, danach Orange bis Freitag 6:20 Uhr"""
    line = lambda day: f"#daily-item-{day} .daily-warning-line"
    services = Services()
    services.alerts = [alert("moderate", "SCHWERE STURMBÖEN", 65, 50), alert("minor", "WINDBÖEN", 50, 44)]
    for size, name in ((PHONE, "iPhone"), (DESKTOP, "Mac")):
        app = t.open(size, services=services)
        t.section(f"Angekündigte Warnungen in der Zehn-Tage-Liste, {name}")
        app.wait("() => !document.querySelector('#daily-item-2 .daily-warning-line').hidden")
        extra = ", dazu Windböen (Gelb)" if size == DESKTOP else ""
        t.equal(app.js("(s) => document.querySelector(s).innerText.replace(/\\s+/g, ' ').trim()", line(2)), f"Schwere Sturmböen · Orange · ab 15:20 Uhr{extra}", "Ereignis, Stufe und Uhrzeit in der Zeile")
        t.check("Amtliche Warnung: Schwere Sturmböen, Stufe Orange, ab 15:20 Uhr" in app.js("() => document.querySelector('#daily-item-2 .daily-interactive-row').getAttribute('aria-label')"), "auch vorgelesen")
        t.equal(app.js("() => [...document.querySelectorAll('.daily-warning-line')].map((e, i) => (e.hidden ? null : i)).filter((i) => i !== null)"), [2, 3], "nur an den Tagen, die sie berühren")
        app.click("#daily-item-2 .daily-interactive-row")
        app.pause(200)
        steps = app.js("() => [...document.querySelectorAll('#inline-accordion-2 .warning-timeline li')].map((e) => [e.querySelector('.wt-time').textContent, e.querySelector('.wt-title')?.innerText.replace(/\\s+/g, ' ').trim() ?? e.querySelector('.wt-text').textContent.trim()])")
        t.equal(steps, [["09:20", "Windböen Gelb bis 15:20 Uhr"], ["15:20", "Schwere Sturmböen Orange bis Fr, 06:20 Uhr"], ["Fr, 06:20", "Ende der Warnung: Schwere Sturmböen"]], "Ablauf mit Beginn und Ende")
        t.check("Achten Sie auf herabfallende Äste." in app.text("#inline-accordion-2 .day-warnings") and "Deutscher Wetterdienst, geprüft heute, 13:20 Uhr" in app.text("#inline-accordion-2 .dw-source"), "amtlicher Hinweis, Quelle und Uhrzeit")
        app.click("#inline-accordion-2 .dw-link")
        t.check(app.visible("#official-warnings-modal"), "„Amtlicher Text“ öffnet das Fenster")
        app.press("Escape")
        t.close(app)

    services.alerts.append(alert("severe", "ORKANBÖEN", 6))
    app = t.open(services=services)
    t.section("Warnungen beim Wechsel des Ortes")
    app.wait("() => document.querySelector('#hero-hazard-alert').checkVisibility()")
    # Der Warndienst antwortet für den neuen Ort nicht: Solange darf nichts vom vorigen Ort stehen bleiben
    app.js("() => { const real = window.fetch; window.fetch = (url, ...rest) => (String(url?.url ?? url).includes('brightsky.dev/alerts') ? new Promise(() => {}) : real(url, ...rest)); }")
    # Die Übersicht zeichnet beim Wechsel mehrmals; festgehalten wird jeder Stand unter dem neuen Namen, auch der allererste
    app.js("""() => {
      window.seen = [];
      new MutationObserver(() => {
        if (!document.getElementById('hero-location-name').textContent.includes('Sonthofen')) return;
        window.seen.push([document.querySelectorAll('.daily-warning-line:not([hidden])').length, document.querySelector('#hero-hazard-alert').checkVisibility()]);
      }).observe(document.getElementById('daily-forecast-list'), { childList: true });
    }""")
    app.load({"name": "Sonthofen", "lat": 47.5158, "lon": 10.2814, "elevation": 741, "country": "Deutschland", "isMountain": False})
    seen = app.js("() => window.seen")
    t.check(seen and all(state == [0, False] for state in seen), "weder Zeile noch Hinweis vom vorigen Ort, auch nicht kurz", seen)
    t.close(app)


def test_warnings(t):
    services = Services()
    services.alerts = [alert("moderate", "STURMBÖEN", 6), alert("minor", "FROST", 20)]
    app = t.open(services=services)
    t.section("Amtliche Warnungen")
    app.wait("() => document.querySelector('#hero-hazard-alert').checkVisibility()")
    t.equal(app.text("#hha-badge"), "Amtliche Warnung · Stufe Orange", "Banner mit Stufe")
    t.equal(app.text("#hha-msg"), "Sturmböen: heute, 13:20 bis 19:20 Uhr, dazu 1 weitere Warnung", "Ereignis und Zeitraum")
    t.check(not app.visible("#official-warnings-row"), "nicht doppelt in der Hauptkarte")
    app.click("#hha-action-btn")
    text = app.text("#ow-body")
    t.check(app.visible("#official-warnings-modal") and "Achten Sie auf herabfallende Äste." in text and "Stufe Gelb" in text, "Fenster nennt Hinweise und die zweite Warnung", text[:300])
    app.press("Escape")
    t.check(not app.visible("#official-warnings-modal"), "Escape schließt es")
    t.close(app)

    services = Services()
    services.alerts = [alert("minor", "FROST", 20)]
    app = t.open(services=services)
    app.wait("() => document.querySelector('#official-warnings-row').textContent.includes('Frost')")
    t.check(app.text("#official-warnings-row") == "Frost · Stufe Gelb" and not app.visible("#hero-hazard-alert"), "gelbe Warnung nur in der Hauptkarte", app.text("#official-warnings-row"))
    t.close(app)

    services = Services()
    services.down = {"api.brightsky.dev"}
    app = t.open(services=services)
    app.allowed_logs = [r"status of 503"]
    app.wait("() => document.querySelector('#official-warnings-row').dataset.tone === 'error'")
    t.equal(app.text("#official-warnings-row"), "Amtliche Warnungen konnten nicht geprüft werden", "Ausfall gilt nie als „keine Warnung“")
    t.close(app)


def test_ice(t):
    services = Services()
    services.events = {(0, h): {"precipitation": 0.8, "weather_code": 66, "precipitation_probability": 90} for h in range(13, 16)}
    services.current = {"temperature_2m": 0.0, "apparent_temperature": -3.0, "weather_code": 66, "precipitation": 0.2}
    services.radar_rain = (NOW - timedelta(minutes=30), NOW + timedelta(hours=2))
    app = t.open(services=services)
    t.section("Null Grad und Glatteis")
    t.equal(app.text("#hero-current-temp"), "0", "0,0 °C steht als 0, nicht als fehlender Wert")
    t.equal(app.text("#hha-badge"), "Glatteis laut Vorhersage", "Hinweis auf Glatteis")
    t.check("Gefrierender Regen" in app.text("#hero-condition-text"), "Text für jetzt", app.text("#hero-condition-text"))
    app.click("#hha-action-btn")
    t.check(app.visible("#day-detail-modal"), "Knopf öffnet den Tagesverlauf")
    app.press("Escape")
    t.close(app)


def test_hour_readout(t):
    """Werte einer Stunde über dem Tagesdiagramm: immer eine Zeile, auch mit langen Texten, schmalem Gerät und großer Schrift"""
    t.section("Werte einer Stunde in einer Zeile")
    read = """() => { const row = document.querySelector('#inline-accordion-1 .dch-active'); const r = row.getBoundingClientRect(); const parts = [...row.children].map((e) => e.getBoundingClientRect());
      return { tops: new Set(parts.map((b) => Math.round(b.top + b.height / 2))).size, inside: parts.at(-1).right <= r.right + 1, left: parts.map((b) => Math.round(b.left)).join(), font: parseFloat(getComputedStyle(row).fontSize), text: row.innerText.replace(/\\s+/g, ' ') }; }"""
    for size, scale in ((320, 568), 1), ((375, 667), 1), ((402, 874), 1), ((402, 874), 1.6), ((466, 678), 1):
        services = Services()
        services.events[(1, 12)] = {"precipitation": 12.5, "weather_code": 65, "precipitation_probability": 100}
        app = t.open(size, services=services, init=f"document.addEventListener('DOMContentLoaded', () => {{ document.documentElement.style.fontSize = '{scale * 100:.0f}%'; }});")
        app.click("#daily-item-1 .daily-interactive-row")
        app.pause(300)
        app.all("#inline-accordion-1 .day-chart-svg-wrap").focus()
        app.press("Home")
        app.press("Home")
        rows = []
        for _ in range(24):
            rows.append(app.js(read))
            app.press("ArrowRight")
        name = f"{size[0]} px, Schrift {scale * 100:.0f} %"
        t.check(all(r["tops"] == 1 and r["inside"] for r in rows), f"{name}: jede Stunde passt in eine Zeile", next((r for r in rows if r["tops"] > 1 or not r["inside"]), ""))
        t.equal(len({r["left"] for r in rows}), 1, f"{name}: beim Ziehen springt nichts")
        t.check(min(r["font"] for r in rows) >= 12, f"{name}: Schrift bleibt lesbar", rows[0]["font"])
        if size[0] >= 402 and scale == 1:
            t.check("12,5 mm (100 %)" in rows[12]["text"], f"{name}: mit Regenrisiko", rows[12]["text"])
        app.shot(f"Stundenwerte {name}")
        t.close(app)


def test_local_temperature(t):
    """Die Vorhersage war an der Station zwei Wochen lang 4 °C zu warm."""
    services = Services()
    services.station_error = 4.0
    app = t.open(services=services)
    app.wait("() => window.state.weatherData?._local")
    app.pause(200)
    t.section("Temperatur an Messungen angepasst")
    raw, local = app.js("() => { const w = window.state.weatherData; const i = w.hourly.time.findIndex((x) => x.endsWith('T14:00')); return [w._local.serviceTemperature[i], w.hourly.temperature_2m[i]]; }")
    t.check(-1.7 < local - raw < -0.8, "1,4 km neben der Station gilt ein Teil der Abweichung", (raw, local))
    t.equal(app.text("#hero-current-temp"), "7", "Hauptkarte nennt den angepassten Wert")
    now = app.js("() => document.querySelector('.hourly-item.current-now .hourly-temp').textContent")
    t.equal(now, "7°", "Kachel „Jetzt“ ebenso")
    t.equal(app.text("#hero-source-badge"), "Open-Meteo, Temperatur angepasst", "Quelle nennt die Änderung")
    t.check("2,0 mm" in app.text("#daily-item-0 .daily-interactive-row"), "Regen bleibt unverändert", app.text("#daily-item-0 .daily-interactive-row"))
    card = app.js("() => document.getElementById('verification-dashboard-section').textContent.replace(/\\s+/g, ' ')")
    t.check("4,1 °C" in card and "8,5 °C" in card and "lernt die App" in card, "Karte vergleicht mit dem Wert des Dienstes und nennt den eigenen", card[:500])
    app.tab("tab-settings")
    app.click("#settings-open-networks-btn")
    app.pause(200)
    source = app.text("#sources-current-forecast")
    t.check("Messungen der Station Kempten angepasst" in source and "Am stärksten gewichtet" in source, "Quellenseite erklärt die Gewichtung", source)
    app.click("#api-usage summary")
    usage = app.text("#api-usage-list")
    t.check("Open-Meteo" in usage and "6.000" in usage, "Zähler der Abrufe mit eigener Grenze", usage)
    t.equal(cut_texts(app, ["#api-usage-list th", "#api-usage-list td"]), [], "Tabelle passt auf das iPhone")

    t.section("Neu laden von Hand")
    models = lambda: len([u for u in services.requests if "open-meteo.com/v1/forecast" in u or "air-quality" in u])  # noqa: E731
    measured = lambda: len([u for u in services.requests if "current_weather" in u])  # noqa: E731
    before, seen = models(), measured()
    refresh = "() => window.loadLocation(window.state.currentLocation, { forceRefresh: true })"
    app.js(refresh)
    app.js(refresh)
    t.equal(models(), before, "zweimal kurz nacheinander fragt Vorhersage, Modelle und Luft nicht neu ab")
    t.check(measured() > seen, "die Messung kommt trotzdem neu", (seen, measured()))
    app.page.clock.fast_forward("11:00")
    app.js(refresh)
    app.wait("() => window.state.weatherData?._local")
    t.check(models() > before, "nach elf Minuten fragt es wieder", (before, models()))
    t.close(app)


def run(t):
    app = t.open(PHONE)
    app.pause(300)
    test_now(t, app)
    test_hours(t, app)
    test_rain_chart(t, app)
    test_days(t, app)
    test_day_details(t, app)
    test_sheets(t, app)
    test_models(t, app)
    test_surroundings(t, app)
    t.close(app)
    test_desktop(t)
    test_warnings(t)
    test_warning_days(t)
    test_ice(t)
    test_hour_readout(t)
    test_local_temperature(t)


main("Übersicht", run)
