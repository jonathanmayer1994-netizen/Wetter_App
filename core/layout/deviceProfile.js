/**
 * BEST WEATHER — Geräteprofil aus Fenstergröße und Gelenk, ohne Zugriff auf die Seite
 *
 * phone-compact    iPhone hochkant (unter 768 px breit)
 * phone-landscape  iPhone quer (höchstens 520 px hoch)
 * duo-outer        iPhone Duo, äußerer Bildschirm (466×678)
 * duo-inner        iPhone Duo aufgeklappt (890×626 oder 626×890)
 * duo-book         iPhone Duo halb geklappt wie ein Buch (Falz senkrecht)
 * duo-tabletop     iPhone Duo halb geklappt wie ein Laptop (Falz waagerecht)
 * duo-tent         wie duo-tabletop, aber steil aufgestellt (unter 70°)
 * ipad-regular     iPad und geteilte Fenster (768 bis 1279 px)
 * mac-desktop      Mac und breite Fenster (ab 1280 px)
 */

/**
 * @typedef {Object} DivisionRect
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 */

/**
 * @typedef {Object} DeviceProfileInput
 * @property {number} width
 * @property {number} height
 * @property {string | null} [posture]
 * @property {boolean} [isMac]
 * @property {string | null} [overrideProfile]
 */

const VALID_PROFILES = new Set([
  'phone-compact',
  'phone-landscape',
  'duo-outer',
  'duo-inner',
  'duo-book',
  'duo-tabletop',
  'duo-tent',
  'ipad-regular',
  'mac-desktop'
]);

/** Steiler aufgestellt ist die untere Hälfte kaum noch zu bedienen */
const TENT_BELOW_DEGREES = 70;

/**
 * Haltung aus dem Falz. iOS nennt ihn nur, solange das iPhone Duo halb geklappt ist; ob er senkrecht oder waagerecht
 * liegt, zeigen seine Maße.
 * @param {{ divisionRect?: DivisionRect | null, hingeAngle?: number | null }} params  Winkel in Grad, 180 = ganz offen
 * @returns {'tent'|'tabletop'|'book'|'flat'}
 */
export function classifyPosture({ divisionRect = null, hingeAngle = null } = {}) {
  if (!divisionRect || !Number.isFinite(divisionRect.width) || !Number.isFinite(divisionRect.height)) return 'flat';
  if (divisionRect.height > divisionRect.width) return 'book';
  return typeof hingeAngle === 'number' && hingeAngle < TENT_BELOW_DEGREES ? 'tent' : 'tabletop';
}

/**
 * @param {DeviceProfileInput} input
 * @returns {'phone-compact'|'phone-landscape'|'duo-outer'|'duo-inner'|'duo-book'|'duo-tabletop'|'duo-tent'|'ipad-regular'|'mac-desktop'}
 */
export function classifyDeviceProfile(input) {
  const override = typeof input.overrideProfile === 'string' ? input.overrideProfile.trim().toLowerCase() : '';
  if (override && VALID_PROFILES.has(override)) {
    return /** @type {any} */ (override);
  }

  const w = Math.max(0, Number(input.width) || 0);
  const h = Math.max(0, Number(input.height) || 0);
  const isLandscape = w >= h;
  const { posture } = input;

  if (posture === 'tent') {
    return 'duo-tent';
  }
  if (posture === 'tabletop') {
    return 'duo-tabletop';
  }
  if (posture === 'book') {
    return 'duo-book';
  }
  // Auf Apple-Silicon-Macs ist ein kleines Fenster nie ein iPhone Duo oder ein Telefon im Querformat.
  if (!input.isMac) {
    // iPhone quer (SE 667×375 bis Pro Max 956×440), nie ein iPhone Duo
    if (isLandscape && h > 0 && h <= 520 && w <= 1024) {
      return 'phone-landscape';
    }
    // iPhone Duo innen quer (890×626), höher als jedes andere iPhone quer
    if (w >= 760 && w <= 960 && h >= 540 && h <= 700) {
      return 'duo-inner';
    }
    // iPhone Duo innen hochkant (626×890)
    if (w >= 580 && w <= 700 && h >= 760 && h <= 980) {
      return 'duo-inner';
    }
    // iPhone Duo außen (466×678), kürzer als andere iPhones
    if (w >= 420 && w <= 520 && h > 0 && h <= 730) {
      return 'duo-outer';
    }
  }
  if (w >= 1280) {
    return 'mac-desktop';
  }
  if (w >= 768) {
    return 'ipad-regular';
  }
  return 'phone-compact';
}

/**
 * Breite der Hälften links und rechts vom Gelenk, damit nichts über dem Falz liegt.
 * @param {{ width: number, divisionRect?: DivisionRect | null, defaultGap?: number }} params
 * @returns {{ hingeX: number, hingeW: number, leftPaneW: number, rightPaneW: number }}
 */
export function computeHingeLayout({ width, divisionRect = null, defaultGap = 24 }) {
  const w = Math.max(0, Number(width) || 0);
  if (divisionRect && Number.isFinite(divisionRect.x) && Number.isFinite(divisionRect.width) && divisionRect.width > 0) {
    const hingeW = Math.max(12, Math.round(divisionRect.width));
    const hingeX = Math.max(0, Math.round(divisionRect.x));
    const leftPaneW = Math.max(0, hingeX);
    const rightPaneW = Math.max(0, Math.round(w - (hingeX + hingeW)));
    return { hingeX, hingeW, leftPaneW, rightPaneW };
  }
  const hingeW = Math.max(12, Math.round(defaultGap));
  const leftPaneW = Math.max(0, Math.floor((w - hingeW) / 2));
  const rightPaneW = Math.max(0, w - leftPaneW - hingeW);
  return { hingeX: leftPaneW, hingeW, leftPaneW, rightPaneW };
}

/**
 * Höhe der oberen Hälfte und der Lücke, wenn der Falz waagerecht liegt.
 * @param {{ height: number, divisionRect?: DivisionRect | null }} params
 * @returns {{ hingeY: number, hingeH: number }}
 */
export function computeTabletopLayout({ height, divisionRect = null }) {
  const isHorizontal = divisionRect && divisionRect.width >= divisionRect.height;
  const hingeH = Math.max(20, Math.round(isHorizontal ? divisionRect.height : 0));
  const middle = isHorizontal ? divisionRect.y + divisionRect.height / 2 : height / 2;
  return { hingeY: Math.round(middle - hingeH / 2), hingeH };
}
