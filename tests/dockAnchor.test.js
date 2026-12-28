import assert from 'node:assert/strict';
import test from 'node:test';
import { computeDockDrift } from '../core/dockAnchor.js';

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
