import test from 'node:test';
import assert from 'node:assert/strict';
import { installStorage } from './helpers/browser.js';

installStorage();
const { contourSteps, loadHeights, smoothHeights } = await import('../features/tour/terrainLayer.js');
const { createLineLabel, placeLetters } = await import('../features/tour/lineLabels.js');
const { wrapName } = await import('../features/tour/topoPois.js');

const near = (value, expected, tolerance, name = '') => assert.ok(Math.abs(value - expected) <= tolerance, `${name}: ${value} statt ${expected}`);

// --- Gelände ---

/** Gelände, das überall gleichmäßig nach Osten und etwas nach Süden ansteigt; die Höhe hängt nur vom Ort ab. */
const slopeTile = async (_z, x, y) => Float32Array.from({ length: 256 * 256 }, (_, i) => 2 * ((x - 100) * 256 + (i % 256) + 0.5) + ((y - 100) * 256 + Math.floor(i / 256) + 0.5));
const heightsOf = async (coords, steps, loadTile = slopeTile) => smoothHeights(await loadHeights(coords, loadTile), steps);

test('die Höhen stimmen an jeder Stelle der Kachel und in jeder Stufe', async () => {
  for (const [coords, steps] of /** @type {Array<[{ x: number, y: number, z: number }, number]>} */ ([[{ x: 100, y: 100, z: 13 }, 128], [{ x: 100 * 32 + 7, y: 100 * 32 + 31, z: 18 }, 64]])) {
    const heights = await heightsOf(coords, steps);
    const cells = 256 / 2 ** (coords.z - 13);
    const [left, top] = [(coords.x - 100 * 2 ** (coords.z - 13)) * cells, (coords.y - 100 * 2 ** (coords.z - 13)) * cells];
    const count = steps + 3;
    for (const [r, c] of [[0, 0], [1, 1], [1, steps + 1], [steps / 2, 9], [steps + 2, steps + 2]]) {
      near(heights[r * count + c], 2 * (left + ((c - 1) / steps) * cells) + top + ((r - 1) / steps) * cells, 0.02, `Stufe ${coords.z}, ${r}/${c}`);
    }
  }
});

test('an der Grenze zweier Kacheln treffen sich die Höhenlinien', async () => {
  // Hügeliges Gelände, das über die Grenze weiterläuft
  const hills = async (_z, x, y) => Float32Array.from({ length: 256 * 256 }, (_, i) => 1000 + 300 * Math.sin((x * 256 + (i % 256)) / 17) * Math.cos((y * 256 + Math.floor(i / 256)) / 23));
  for (const [z, steps] of [[13, 128], [16, 64]]) {
    const x = 100 * 2 ** (z - 13);
    const [west, east] = await Promise.all([heightsOf({ x: x - 1, y: x, z }, steps, hills), heightsOf({ x, y: x, z }, steps, hills)]);
    const count = steps + 3;
    for (let r = 0; r < count; r++) near(west[r * count + steps + 1], east[r * count + 1], 0.01, `Stufe ${z}, Zeile ${r}`);
  }
});

test('fehlt das Gelände, gibt es keine Linien; fehlt nur ein Nachbar, gilt der eigene Rand weiter', async () => {
  assert.equal(await loadHeights({ x: 1, y: 1, z: 13 }, async () => null), null);
  const alone = await loadHeights({ x: 100, y: 100, z: 13 }, async (z, x, y) => (x === 100 && y === 100 ? slopeTile(z, x, y) : null));
  assert.ok(alone.values.every((height) => height >= 1.5 && height <= 768));
});

test('je näher die Karte, desto enger die Höhenlinien; jede Zähllinie ist auch eine Linie', () => {
  const steps = [11, 12, 13, 14, 15, 18].map(contourSteps);
  assert.deepEqual(steps.map(({ step }) => step), [100, 50, 50, 20, 10, 10]);
  assert.ok(steps.every(({ step, index }) => index % step === 0));
});

// --- Beschriftung ---

const point = (x, y) => ({ x, y, clone() { return point(x, y); } });
const distancesOf = (line) => line.map((_, i) => line.slice(1, i + 1).reduce((sum, p, k) => sum + Math.hypot(p.x - line[k].x, p.y - line[k].y), 0));
const place = (line, letters, offset = 0) => placeLetters(line, distancesOf(line), Array(letters).fill(8), 10, offset);

test('Namen folgen der Linie und sind immer von links nach rechts lesbar', () => {
  const line = [point(0, 0), point(100, 0), point(200, 40)];
  for (const way of [line, [...line].reverse()]) {
    const letters = place(way, 15, 5);
    assert.ok(letters.every((letter, i) => i === 0 || letter.x > letters[i - 1].x), 'Reihenfolge');
    assert.ok(letters.every(({ angle }) => Math.abs(angle) < Math.PI / 2), 'nicht auf dem Kopf');
  }
  near(place(line, 3, 5)[0].y, -5, 1e-6, 'über der Linie');
});

test('in einer Kehre steht kein Name', () => {
  assert.equal(place([point(0, 0), point(60, 0), point(0, 8)], 12), null);
  const label = createLineLabel({ fill: '#000', halo: '#fff' });
  const scratch = { font: '', measureText: () => ({ width: 7 }) };
  const at = (line, props) => label.place({ scratch }, [line], { props });
  assert.equal(at([point(0, 0), point(300, 0)], {}), undefined, 'ohne Name');
  assert.equal(at([point(0, 0), point(20, 0)], { name: 'Jubiläumsgrat' }), undefined, 'zu kurz');
  assert.equal(at([point(0, 0), point(300, 0)], { name: 'Jubilee', 'name:de': 'Jubiläumsgrat' })[0].deduplicationKey, 'Jubiläumsgrat');
});

test('lange Namen brechen an Leerzeichen um', () => {
  assert.deepEqual(wrapName('Prinz-Luitpold-Haus'), ['Prinz-Luitpold-Haus']);
  assert.deepEqual(wrapName('Tiroler Zugspitzbahn Bergstation'), ['Tiroler', 'Zugspitzbahn', 'Bergstation']);
});
