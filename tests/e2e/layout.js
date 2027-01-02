/**
 * Sucht in einem Bereich der App, was nicht richtig dargestellt ist, und liefert eine Liste von Sätzen.
 * Läuft in der Seite selbst; visual_matrix.py ruft das Skript mit `{ root, minTap, fold }` auf.
 */
({ root: rootSelector, minTap = 0, fold = null }) => {
  const root = document.querySelector(rootSelector);
  if (!root) return [`${rootSelector} fehlt`];
  const CARDS = '.glass-card, .map-card, .bento-tile, .hourly-item, .hour-pill, .modal-card, .emergency-card';
  const problems = new Set();
  const isVisible = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const name = (el) => `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].slice(0, 2).join('.')}` : ''}`;
  const short = (text) => `„${text.replace(/\s+/g, ' ').trim().slice(0, 40)}“`;
  function* parents(el) {
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) yield p;
  }
  const layerOf = (el) => [...parents(el)].find((p) => ['fixed', 'sticky'].includes(getComputedStyle(p).position)) || null;
  /** Nächste umgebende Fläche mit sichtbarem Rand oder Hintergrund; der Seitenhintergrund zählt nicht. */
  const frameOf = (el) => {
    for (const p of parents(el.parentElement)) {
      if (p === root || p === document.body) return null;
      const { backgroundColor, borderLeftWidth, borderRightWidth, borderLeftColor, display, overflowX } = getComputedStyle(p);
      // Innerhalb der Fläche darf sich etwas seitlich schieben lassen; eine Fläche, die erst durch das Herausragende schiebbar wird, zählt
      const isFilled = (color) => !/^transparent$|[,/] ?0\)$/.test(color);
      const hasBorder = parseFloat(borderLeftWidth) > 0 && parseFloat(borderRightWidth) > 0 && isFilled(borderLeftColor);
      if (display !== 'inline' && (hasBorder || isFilled(backgroundColor))) return p;
      if (/auto|scroll/.test(overflowX) && p.scrollWidth > p.clientWidth + 1) return null;
    }
    return null;
  };
  /** Ragt etwas seitlich aus seiner Fläche, auch ganz und bis über den Bildschirmrand hinaus? */
  const sticksOut = (el, rects) => {
    const frame = frameOf(el);
    if (!frame) return null;
    const box = frame.getBoundingClientRect();
    return rects.map((r) => visiblePart(el, r, frame)).some((r) => hasArea(r) && (r.left < box.left - 1 || r.right > box.right + 1)) ? frame : null;
  };
  const scrollsSideways = (el) => [...parents(el)].some((p) => /auto|scroll/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth + 1);

  /** Was von einem Rechteck übrig bleibt, wenn alle umgebenden Bereiche bis `end` abschneiden */
  const visiblePart = (el, { left, top, right, bottom }, end = null) => {
    for (const p of parents(el)) {
      if (p === end) break;
      const { overflowX, overflowY } = getComputedStyle(p);
      if (overflowX === 'visible' && overflowY === 'visible') continue;
      const box = p.getBoundingClientRect();
      if (overflowX !== 'visible') [left, right] = [Math.max(left, box.left), Math.min(right, box.right)];
      if (overflowY !== 'visible') [top, bottom] = [Math.max(top, box.top), Math.min(bottom, box.bottom)];
    }
    return { left, top, right, bottom };
  };
  const hasArea = (r) => r.right - r.left > 1 && r.bottom - r.top > 1;
  const overlap = (a, b) => [Math.min(a.right, b.right) - Math.max(a.left, b.left), Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)];

  // --- Seite -------------------------------------------------------------------------------------------------------

  const { scrollWidth, clientWidth } = document.documentElement;
  if (scrollWidth > clientWidth + 1) problems.add(`Seite breiter als der Bildschirm: ${scrollWidth} statt ${clientWidth}`);

  // --- Texte -------------------------------------------------------------------------------------------------------

  const texts = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const el = node.parentElement;
    const text = node.textContent.trim();
    if (!text || !isVisible(el) || el.closest('.visually-hidden, .leaflet-container, script, style, option, svg')) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const whole = [...range.getClientRects()].filter(hasArea);
    const frame = sticksOut(el, whole);
    if (frame) problems.add(`ragt aus dem Rahmen: ${short(text)} aus ${name(frame)}`);
    const rects = whole.map((r) => visiblePart(el, r)).filter(hasArea);
    if (!rects.length) continue;
    // Was sich seitlich schieben lässt, darf am Rand und im Falz angeschnitten sein
    if (scrollsSideways(el)) continue;
    if (fold && rects.some((r) => r.left < fold[1] - 1 && r.right > fold[0] + 1)) problems.add(`liegt im Falz: ${short(text)} in ${name(el)}`);
    texts.push({ el, text, rects, layer: layerOf(el) });

    const card = el.closest(CARDS)?.getBoundingClientRect();
    if (card?.width > 60 && rects.some((r) => r.right > card.right - 1 || r.left < card.left + 1)) problems.add(`ragt aus der Karte: ${short(text)} in ${name(el)}`);
    const { overflowX, overflowY, display } = getComputedStyle(el);
    if (display !== 'inline' && overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1) problems.add(`abgeschnitten: ${short(text)} in ${name(el)}, ${el.scrollWidth} statt ${el.clientWidth}`);
    if (display !== 'inline' && overflowY === 'hidden' && el.scrollHeight > el.clientHeight + 3) problems.add(`unten abgeschnitten: ${short(text)} in ${name(el)}`);
    for (const { index, 0: unit } of node.textContent.matchAll(/(km|mm|cm|µg|W|m|J)\/(h|m³|m²|kg|min)/g)) {
      range.setStart(node, index);
      range.setEnd(node, index + unit.length);
      if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) problems.add(`Einheit getrennt: ${short(text)}`);
    }
  }

  const lines = texts.flatMap((item) => item.rects.map((r) => ({ ...r, item }))).sort((a, b) => a.top - b.top);
  lines.forEach((a, i) => {
    for (let k = i + 1; k < lines.length && lines[k].top < a.bottom; k += 1) {
      const b = lines[k];
      const [width, height] = overlap(a, b);
      if (a.item !== b.item && a.item.layer === b.item.layer && width > 2 && height > 5) problems.add(`übereinander: ${short(a.item.text)} und ${short(b.item.text)}`);
    }
  });

  // --- Knöpfe und Eingaben -------------------------------------------------------------------------------------------

  const controls = [...root.querySelectorAll('button, a[href], input, select, textarea, summary, [role="button"], [role="switch"]')]
    // Ein Schieberegler liegt oft unsichtbar über seiner gezeichneten Leiste und fängt trotzdem jeden Tipp ab
    .filter((el) => (isVisible(el) || (el.matches('input[type="range"]') && el.checkVisibility())) && !el.closest('.leaflet-container, .visually-hidden'))
    // Ein Verweis über zwei Zeilen besteht aus zwei Rechtecken
    .flatMap((el) => [...el.getClientRects()].map((box) => ({ el, box, layer: layerOf(el) }))).filter(({ box }) => hasArea(box));
  controls.forEach((a, i) => {
    const frame = a.el.matches('input[type="range"]') ? null : sticksOut(a.el, [a.box]);
    if (frame) problems.add(`ragt aus dem Rahmen: ${name(a.el)} ${short(a.el.textContent)} aus ${name(frame)}`);
    for (const b of controls.slice(i + 1)) {
      const [width, height] = overlap(visiblePart(a.el, a.box), visiblePart(b.el, b.box));
      if (width > 2 && height > 2 && a.layer === b.layer && a.el !== b.el && !a.el.contains(b.el) && !b.el.contains(a.el)) problems.add(`Knöpfe übereinander: ${name(a.el)} ${short(a.el.textContent)} und ${name(b.el)} ${short(b.el.textContent)}`);
    }
  });
  /** Antippbare Fläche samt unsichtbarer Vergrößerung durch ::after */
  const tapArea = (el) => {
    const { width, height } = (el.closest('label') || el).getBoundingClientRect();
    const after = getComputedStyle(el, '::after');
    if (after.content === 'none' || after.position !== 'absolute') return { width, height };
    return { width: Math.max(width, parseFloat(after.width) || 0), height: Math.max(height, parseFloat(after.height) || 0) };
  };
  for (const { el } of minTap ? controls : []) {
    if (getComputedStyle(el).display === 'inline' || el.matches('input[type="range"], input[type="file"]')) continue;
    const { width, height } = tapArea(el);
    // Reine Textverweise stehen wie Text in einer Zeile
    const min = el.matches('a:not([class*="btn"], [class*="chip"], [class*="card"])') ? 24 : minTap;
    if (height < min - 0.5 || width < min - 0.5) problems.add(`schwer zu treffen: ${name(el)} ${short(el.textContent)} ${Math.round(width)}×${Math.round(height)}`);
  }
  return [...problems].slice(0, 25);
}
