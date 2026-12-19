/**
 * BEST WEATHER — Multi-Device & iPhone Duo Profile Classifier
 * Pure module (zero DOM dependencies) for deterministic layout & unit testing.
 * Profiles:
 *   - 'phone-compact'   : Standard iPhone Portrait (< 768px: SE, mini, Pro, Pro Max)
 *   - 'phone-landscape' : Standard iPhone Landscape (h <= 520, w > h: SE–Pro Max)
 *   - 'duo-outer'       : iPhone Duo Cover Display (~466×678 pt, wider & shorter)
 *   - 'duo-inner'       : iPhone Duo Unfolded (~890×626 pt L or ~626×890 pt P)
 *   - 'duo-book'        : iPhone Duo Slightly Bent / Book Posture (~135°–170° hinge)
 *   - 'duo-tabletop'    : iPhone Duo Half-Folded Tabletop Posture (~70°–135° hinge, L)
 *   - 'duo-tent'        : iPhone Duo Tent / Stand Posture (~45°–70° hinge)
 *   - 'ipad-regular'    : iPad / Stage Manager (768px–1279px)
 *   - 'mac-desktop'     : Mac / Desktop Widescreen (>= 1280px)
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
 * @property {number | null} [hingeAngle]
 * @property {boolean} [hasDivision]
 * @property {DivisionRect | null} [divisionRect]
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

/**
 * Classifies physical hinge angle (in degrees, 0° = shut, 180° = flat) into canonical posture.
 * @param {{ hingeAngle?: number | null, isLandscape?: boolean }} params
 * @returns {'closed'|'tent'|'tabletop'|'book'|'flat'}
 */
export function classifyHingePosture({ hingeAngle = null, isLandscape = true } = {}) {
  if (hingeAngle === null || hingeAngle === undefined || !Number.isFinite(Number(hingeAngle))) {
    return 'flat';
  }
  const angle = Math.max(0, Math.min(180, Number(hingeAngle)));
  if (angle < 45) return 'closed';
  if (angle < 70) return 'tent';
  if (angle < 135) return isLandscape ? 'tabletop' : 'book';
  if (angle < 170) return 'book';
  return 'flat';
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
  const rawPosture = String(input.posture || '').trim().toLowerCase();
  const hasAngle = input.hingeAngle !== null && input.hingeAngle !== undefined && Number.isFinite(Number(input.hingeAngle));
  const posture = rawPosture && rawPosture !== 'flat'
    ? rawPosture
    : (hasAngle ? classifyHingePosture({ hingeAngle: input.hingeAngle, isLandscape }) : 'flat');
  const hasDivision = Boolean(input.hasDivision || (input.divisionRect && input.divisionRect.width > 0));

  if (posture === 'closed') {
    return 'duo-outer';
  }
  if (posture === 'tent') {
    return 'duo-tent';
  }
  if (posture === 'tabletop') {
    return 'duo-tabletop';
  }
  if (posture === 'book') {
    return 'duo-book';
  }
  if (hasDivision && w >= 580) {
    return 'duo-inner';
  }
  // Regular iPhone Landscape (SE 667×375 up to Pro Max 956×440 — NEVER a Duo foldable!)
  if (isLandscape && h > 0 && h <= 520 && w <= 1024) {
    return 'phone-landscape';
  }
  // iPhone Duo Inner Landscape geometry (~890×626 pt, 14:10 ratio, taller than regular phones)
  if (w >= 760 && w <= 960 && h >= 540 && h <= 700) {
    return 'duo-inner';
  }
  // iPhone Duo Inner Portrait geometry (~626×890 pt, 10:14 ratio)
  if (w >= 580 && w <= 700 && h >= 760 && h <= 980) {
    return 'duo-inner';
  }
  // iPhone Duo Outer Cover geometry (~466×678 pt, 14.5:10 ratio, shorter than classic Pro)
  if (w >= 420 && w <= 520 && h > 0 && h <= 730) {
    return 'duo-outer';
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
 * Computes hinge-safe left/right pane widths so text, modals & HUDs never straddle the fold.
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
