import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';

const scriptSource = fs.readFileSync(new URL('../core/pageStart.js', import.meta.url), 'utf8');

function createHarness({ osFontSizePx = 17, innerWidth = 402, supportsAppleBody = true } = {}) {
  const listeners = new Map();
  let currentOsPx = osFontSizePx;
  let rootStyleMutations = 0;

  const rootStyle = {
    _fontSize: '',
    _font: '',
    get fontSize() { return this._fontSize; },
    set fontSize(v) { rootStyleMutations++; this._fontSize = v; },
    get font() { return this._font; },
    set font(v) { rootStyleMutations++; this._font = v; },
    setProperty() {}
  };

  const root = { style: rootStyle, dataset: {} };
  const makeProbe = () => ({
    style: { cssText: '' },
    textContent: '',
    setAttribute() {},
    remove() {}
  });
  const host = { appendChild() {} };

  const context = {
    document: {
      documentElement: root,
      body: host,
      activeElement: null,
      hidden: false,
      querySelector: () => null,
      createElement: () => makeProbe(),
      addEventListener: (name, fn) => listeners.set(`doc:${name}`, fn)
    },
    window: {
      innerWidth,
      innerHeight: 874,
      screen: { width: 402, height: 874 },
      visualViewport: { height: 874, addEventListener() {} },
      CSS: { supports: (prop, val) => supportsAppleBody && prop === 'font' && val === '-apple-system-body' },
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      addEventListener: (name, fn) => listeners.set(`win:${name}`, fn),
      dispatchEvent() {}
    },
    localStorage: { getItem: () => '' },
    navigator: { userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5 },
    CustomEvent: class CustomEvent { constructor(name, init) { this.name = name; this.detail = init?.detail; } },
    getComputedStyle: (el) => ({ fontSize: el === root ? (rootStyle._fontSize || '16px') : `${currentOsPx}px` }),
    requestAnimationFrame: (fn) => fn(),
    setTimeout: (fn) => fn()
  };

  vm.runInNewContext(scriptSource, context);
  return {
    rootStyle,
    setOsPx(px) { currentOsPx = px; },
    getMutations() { return rootStyleMutations; },
    resetMutations() { rootStyleMutations = 0; },
    wake() { listeners.get('doc:visibilitychange')?.(); },
    pageshow() { listeners.get('win:pageshow')?.(); }
  };
}

test('keeps root font-size untouched at standard iOS 17px and macOS 13px', () => {
  const ios = createHarness({ osFontSizePx: 17 });
  assert.equal(ios.rootStyle.fontSize, '');
  ios.wake();
  ios.pageshow();
  assert.equal(ios.rootStyle.fontSize, '');

  const mac = createHarness({ osFontSizePx: 13, innerWidth: 1440 });
  assert.equal(mac.rootStyle.fontSize, '');
});

test('never mutates html font shorthand directly and never compounds across lock/wake', () => {
  const ios = createHarness({ osFontSizePx: 20 });
  assert.equal(ios.rootStyle.fontSize, '118%');
  assert.equal(ios.rootStyle.font, '');

  ios.resetMutations();
  ios.wake();
  ios.pageshow();
  ios.wake();
  assert.equal(ios.rootStyle.fontSize, '118%');
  assert.equal(ios.getMutations(), 0);
});

test('follows real user Dynamic Type changes and ignores garbage wake values', () => {
  const ios = createHarness({ osFontSizePx: 17 });
  assert.equal(ios.rootStyle.fontSize, '');

  // Ungültiger Messwert beim Aufwachen darf die Schrift nicht zerstören
  ios.setOsPx(0);
  ios.wake();
  assert.equal(ios.rootStyle.fontSize, '');

  // Echte Änderung in den iOS-Einstellungen wird übernommen
  ios.setOsPx(22);
  ios.wake();
  assert.equal(ios.rootStyle.fontSize, '129%');

  // Zurück auf Standard
  ios.setOsPx(17);
  ios.wake();
  assert.equal(ios.rootStyle.fontSize, '');
});
