"""Gemeinsame Handgriffe der Kartensuiten"""

TIME = "radar-time-display"


def open_map(app, hours=48):
    """Öffnet die Karte; die meisten Prüfungen brauchen den längsten Zeitraum, voreingestellt sind 3 Stunden."""
    app.tab("tab-map")
    app.wait("() => window.state.map.unifiedRadarFrames.length > 10 && document.querySelector('#interactive-map canvas')")
    if hours != 3:
        choose_range(app, hours)
    app.settle(200, 3000)


def choose_range(app, hours):
    app.click(f"#map-ranges [data-range-hours='{hours}']")
    app.pause(150)


def go_to(app, clock):
    """Stellt die Zeitleiste auf eine Uhrzeit, z. B. 2026-11-24T15:00."""
    app.js("""(clock) => {
      const at = Date.parse(clock + ':00+01:00');
      const times = window.state.map.unifiedRadarFrames.map((f) => f.timestampMs);
      const slider = document.getElementById('radar-time-slider');
      slider.value = (at - times[0]) / 60000;
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    }""", clock)
    app.pause(250)


def choose(app, kind, name):
    """Wählt eine Ebene oder Grundkarte im Fenster „Karte wählen“."""
    app.click("#map-layer-pill")
    app.click(f".map-{kind}-btn[data-{kind}='{name}']")
    app.pause(350)
    if app.visible("#map-layer-drawer"):
        app.click("#map-layer-close-btn")
    app.pause(250)


def box(app, selector):
    return app.js("(s) => { const r = document.querySelector(s).getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; }", selector)


def overlap(a, b):
    return min(a["right"], b["right"]) - max(a["left"], b["left"]) > 1 and min(a["bottom"], b["bottom"]) - max(a["top"], b["top"]) > 1


def small_buttons(app, area):
    return app.js("(area) => [...document.querySelectorAll(area + ' button')].filter((e) => e.checkVisibility()).map((e) => [e.id || e.className, e.getBoundingClientRect()])"
                  ".filter(([, r]) => r.width < 43.5 || r.height < 43.5).map(([name, r]) => `${name} ${Math.round(r.width)}×${Math.round(r.height)}`)", area)


def picture(app):
    """Prüfzahl des gezeichneten Wetters, um Änderungen zu erkennen."""
    return app.js("""() => [...document.querySelectorAll('#interactive-map canvas, #wind-flow-canvas')].map((c) => {
      const small = document.createElement('canvas');
      small.width = small.height = 24;
      small.getContext('2d').drawImage(c, 0, 0, 24, 24);
      return small.getContext('2d').getImageData(0, 0, 24, 24).data.reduce((a, v, i) => (a * 31 + v * (i % 7 + 1)) % 1000003, 7);
    }).join()""")


def rain_picture(app):
    """Prüfzahl aller Bildpunkte des Niederschlagsbilds."""
    return app.js("""() => {
      const c = document.getElementById('wind-flow-canvas');
      const { data } = c.getContext('2d').getImageData(0, 0, c.width, c.height);
      let [hash, wet] = [7, 0];
      for (let i = 0; i < data.length; i++) { hash = (hash * 31 + data[i]) % 1000003; if (i % 4 === 3 && data[i]) wet++; }
      return [hash, wet];
    }""")


def places(app):
    """Lage aller Teile über der Karte außer der Legende."""
    return app.js("""() => Object.fromEntries([...document.querySelectorAll('.map-ui :is(.map-pick, .map-btn, .map-card, .map-dock)')]
      .filter((e) => e.checkVisibility() && !e.closest('#map-legend-card')).map((e) => { const r = e.getBoundingClientRect(); return [e.id || e.className, [r.left, r.top, r.width, r.height].map(Math.round)]; }))""")


def tap(app):
    app.page.mouse.click(120, 300)
    app.wait("() => window.state.map.inspectedPoint")


def asked_open_meteo(app):
    """Abrufe des Punktgitters: viele Orte auf einmal. Die Abfrage der Modelle für den gewählten Ort und seine Station zählt nicht."""
    return [url for url in app.services.requests if "api.open-meteo.com/v1/forecast" in url and "models=" not in url and url.split("latitude=")[1].split("&")[0].count(",") > 1]
