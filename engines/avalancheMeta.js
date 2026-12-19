/**
 * BEST WEATHER — Official EAWS Avalanche Danger Scale Metadata
 * Extracted from microEngine.js (Strangler-Fig P3) as single source of truth.
 */

const EAWS_TABLE = Object.freeze({
  1: Object.freeze({ level: 1, label: 'Gering', color: '#50b848', textColor: '#000000' }),
  2: Object.freeze({ level: 2, label: 'Mäßig', color: '#fff200', textColor: '#000000' }),
  3: Object.freeze({ level: 3, label: 'Erheblich', color: '#f7931e', textColor: '#000000' }),
  4: Object.freeze({ level: 4, label: 'Groß', color: '#ed1c24', textColor: '#ffffff' }),
  5: Object.freeze({ level: 5, label: 'Sehr Groß', color: '#991b1b', textColor: '#ffffff' })
});

/**
 * Returns official EAWS danger scale metadata for levels 1–5.
 * @param {number} level
 * @returns {{ level: number, label: string, color: string, textColor: string }}
 */
export function getEawsScaleMeta(level) {
  const clamped = Math.max(1, Math.min(5, Math.round(level || 1)));
  return EAWS_TABLE[clamped] || EAWS_TABLE[1];
}
