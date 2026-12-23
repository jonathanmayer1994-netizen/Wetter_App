/**
 * BEST WEATHER — Official EAWS Avalanche Danger Scale Metadata
 * Extracted from microEngine.js (Strangler-Fig P3) as single source of truth.
 */

const EAWS_TABLE = Object.freeze({
  1: Object.freeze({ level: 1, label: 'Gering', color: '#50b848', textColor: '#000000' }),
  2: Object.freeze({ level: 2, label: 'Mäßig', color: '#fff200', textColor: '#000000' }),
  3: Object.freeze({ level: 3, label: 'Erheblich', color: '#f7931e', textColor: '#000000' }),
  4: Object.freeze({ level: 4, label: 'Groß', color: '#ed1c24', textColor: '#ffffff' }),
  5: Object.freeze({ level: 5, label: 'Sehr groß', color: '#991b1b', textColor: '#ffffff' })
});

const NO_RATING = Object.freeze({ level: null, label: 'Kein Bericht', color: '#475569', textColor: '#ffffff' });

/**
 * Official EAWS metadata for levels 1–5. Everything else means "no official rating".
 * @param {number|null|undefined} level
 * @returns {{ level: number|null, label: string, color: string, textColor: string }}
 */
export function getEawsScaleMeta(level) {
  return EAWS_TABLE[/** @type {1|2|3|4|5} */ (level)] || NO_RATING;
}
