import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDockDrift, isKeyboardOpen } from '../core/dockAnchor.js';

test('returns 0 when dock already sits at bottom within tolerance', () => {
  assert.equal(computeDockDrift({ dockBottom: 830, viewportBottom: 874, expectedGap: 44 }), 0);
  assert.equal(computeDockDrift({ dockBottom: 829, viewportBottom: 874, expectedGap: 44 }), 0);
});

test('detects positive drift when dock floats in the middle of the screen', () => {
  // Screenshot-Fall: iPhone 874 px hoch, Leiste hängt bei 480 px statt 830 px
  assert.equal(computeDockDrift({ dockBottom: 480, viewportBottom: 874, expectedGap: 44 }), 350);
});

test('returns 0 after existing offset already compensated the drift', () => {
  assert.equal(
    computeDockDrift({ dockBottom: 830, viewportBottom: 874, expectedGap: 44, currentOffsetY: 350 }),
    350
  );
});

test('resets offset to 0 once WebKit snaps the fixed bar back down', () => {
  // Wenn WebKit selbst auf 830 px korrigiert, verschiebt currentOffsetY = 350 die Leiste vorübergehend auf 1180 px
  assert.equal(
    computeDockDrift({ dockBottom: 1180, viewportBottom: 874, expectedGap: 44, currentOffsetY: 350 }),
    0
  );
});

test('ignores drift while editing or pinch-zooming', () => {
  assert.equal(computeDockDrift({ dockBottom: 480, viewportBottom: 874, expectedGap: 44, isEditing: true }), 0);
  assert.equal(computeDockDrift({ dockBottom: 480, viewportBottom: 874, expectedGap: 44, scale: 1.5 }), 0);
});

test('keyboard: open, opening and closing hide the dock, a hardware keyboard does not', () => {
  const open = (values) => isKeyboardOpen({ isCovered: false, isTyping: false, msSinceFocusChange: 5000, isTouch: true, ...values });
  assert.equal(open({}), false);
  assert.equal(open({ isTyping: true, isCovered: true }), true);
  assert.equal(open({ isTyping: true, msSinceFocusChange: 100 }), true, 'fährt gerade auf');
  assert.equal(open({ isTyping: true }), false, 'angeschlossene Tastatur oder mit „Zurück“ geschlossen');
  assert.equal(open({ isTyping: true, msSinceFocusChange: 100, isTouch: false }), false, 'schmales Fenster am Computer');
  assert.equal(open({ isCovered: true, msSinceFocusChange: 300 }), true, 'fährt gerade zu');
  assert.equal(open({ isCovered: true, msSinceFocusChange: 1000 }), false, 'iOS meldet das Ende nicht immer');
});
