/** BEST WEATHER — Meldet neue Wetterdaten an Teile der App, die das Laden nicht kennen muss */

/** @type {Set<(update: { weatherData: any, location: any }) => void>} */
const listeners = new Set();

export const onWeatherUpdated = (listener) => { listeners.add(listener); };

export function announceWeatherUpdate(update) {
  for (const listener of listeners) {
    try {
      listener(update);
    } catch (err) {
      console.error('Fehler nach dem Laden der Wetterdaten:', err);
    }
  }
}
