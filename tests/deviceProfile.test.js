import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDeviceProfile, classifyHingePosture, computeHingeLayout } from '../core/layout/deviceProfile.js';

test('der Winkel des Scharniers bestimmt die Haltung', () => {
  assert.equal(classifyHingePosture({ hingeAngle: 20, isLandscape: true }), 'closed');
  assert.equal(classifyHingePosture({ hingeAngle: 55, isLandscape: true }), 'tent');
  assert.equal(classifyHingePosture({ hingeAngle: 105, isLandscape: true }), 'tabletop');
  assert.equal(classifyHingePosture({ hingeAngle: 105, isLandscape: false }), 'book');
  assert.equal(classifyHingePosture({ hingeAngle: 150, isLandscape: true }), 'book');
  assert.equal(classifyHingePosture({ hingeAngle: 178, isLandscape: true }), 'flat');
  assert.equal(classifyHingePosture({ hingeAngle: null, isLandscape: true }), 'flat');
});

test('iPhones, iPhone Duo, iPad und Mac werden an der Fenstergröße erkannt', () => {
  // iPhones hochkant
  for (const [w, h] of [
    [375, 667], // iPhone SE
    [375, 812], // iPhone mini
    [390, 844], // iPhone 12/13/14
    [393, 852], // iPhone 14 Pro / 15 / 16
    [402, 874], // iPhone 16 Pro / 17
    [428, 926], // iPhone 12–14 Pro Max / Plus
    [430, 932], // iPhone 14–16 Plus / 15 Pro Max
    [440, 956], // iPhone 16/17 Pro Max
  ]) {
    assert.equal(classifyDeviceProfile({ width: w, height: h }), 'phone-compact', `${w}x${h}`);
  }

  // iPhones quer, nicht zu verwechseln mit dem aufgeklappten Duo
  for (const [w, h] of [
    [667, 375], // iPhone SE
    [812, 375], // iPhone mini
    [844, 390], // iPhone 12/13/14
    [852, 393], // iPhone 14 Pro / 15 / 16
    [874, 402], // iPhone 16 Pro / 17
    [926, 428], // iPhone 12–14 Pro Max / Plus
    [932, 430], // iPhone 14–16 Plus / 15 Pro Max
    [956, 440], // iPhone 16/17 Pro Max
  ]) {
    assert.equal(classifyDeviceProfile({ width: w, height: h }), 'phone-landscape', `land ${w}x${h}`);
  }

  // iPhone Duo außen, innen und in den Haltungen Buch, Tisch und Zelt
  assert.equal(classifyDeviceProfile({ width: 466, height: 678 }), 'duo-outer');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626 }), 'duo-inner');
  assert.equal(classifyDeviceProfile({ width: 626, height: 890 }), 'duo-inner');
  assert.equal(
    classifyDeviceProfile({ width: 626, height: 890, hasDivision: true, divisionRect: { x: 300, y: 0, width: 26, height: 890 } }),
    'duo-inner'
  );
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, hingeAngle: 150 }), 'duo-book');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, posture: 'book' }), 'duo-book');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, hingeAngle: 105 }), 'duo-tabletop');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, posture: 'tabletop' }), 'duo-tabletop');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, hingeAngle: 55 }), 'duo-tent');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, posture: 'tent' }), 'duo-tent');

  // iPad und Mac
  assert.equal(classifyDeviceProfile({ width: 1032, height: 1376 }), 'ipad-regular');
  assert.equal(classifyDeviceProfile({ width: 1440, height: 900 }), 'mac-desktop');
  assert.equal(classifyDeviceProfile({ width: 1440, height: 900, overrideProfile: 'duo-tabletop' }), 'duo-tabletop');
});

test('auf dem Mac werden kleine Fenster nie als iPhone Duo oder Telefon quer eingestuft', () => {
  // Typische kleine oder geteilte Mac-Fenster, deren Maße sonst Duo oder Phone-Landscape treffen
  assert.equal(classifyDeviceProfile({ width: 900, height: 620, isMac: true }), 'ipad-regular');
  assert.equal(classifyDeviceProfile({ width: 890, height: 626, isMac: true }), 'ipad-regular');
  assert.equal(classifyDeviceProfile({ width: 626, height: 890, isMac: true }), 'phone-compact');
  assert.equal(classifyDeviceProfile({ width: 844, height: 390, isMac: true }), 'ipad-regular');
  assert.equal(classifyDeviceProfile({ width: 466, height: 678, isMac: true }), 'phone-compact');
  // Laptop- und große Retina-Fenster auf dem Mac
  assert.equal(classifyDeviceProfile({ width: 1180, height: 800, isMac: true }), 'ipad-regular');
  assert.equal(classifyDeviceProfile({ width: 1440, height: 900, isMac: true }), 'mac-desktop');
  assert.equal(classifyDeviceProfile({ width: 1512, height: 982, isMac: true }), 'mac-desktop');
  assert.equal(classifyDeviceProfile({ width: 1728, height: 1117, isMac: true }), 'mac-desktop');
  assert.equal(classifyDeviceProfile({ width: 2560, height: 1440, isMac: true }), 'mac-desktop');
  // Bewusste Vorschau bleibt trotzdem möglich
  assert.equal(classifyDeviceProfile({ width: 1440, height: 900, isMac: true, overrideProfile: 'duo-inner' }), 'duo-inner');
});

test('links und rechts bleiben frei von der Faltkante', () => {
  const custom = computeHingeLayout({ width: 890, divisionRect: { x: 432, y: 0, width: 26, height: 626 } });
  assert.equal(custom.hingeX, 432);
  assert.equal(custom.hingeW, 26);
  assert.equal(custom.leftPaneW, 432);
  assert.equal(custom.rightPaneW, 432);
  assert.equal(custom.leftPaneW + custom.hingeW + custom.rightPaneW, 890);

  const fallback = computeHingeLayout({ width: 890, defaultGap: 24 });
  assert.equal(fallback.hingeW, 24);
  assert.equal(fallback.leftPaneW + fallback.hingeW + fallback.rightPaneW, 890);
});
