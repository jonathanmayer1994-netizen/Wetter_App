/**
 * BEST WEATHER — Bildzeichen von Apple (SF Symbols) zu den Symbolen der App, für Widgets, Siri und CarPlay
 */

const SYMBOLS = {
  '☀️': 'sun.max.fill', '🌤️': 'cloud.sun.fill', '⛅': 'cloud.sun.fill', '☁️': 'cloud.fill', '🌙': 'moon.stars.fill', '🌙☁️': 'cloud.moon.fill',
  '🌦️': 'cloud.sun.rain.fill', '🌧️': 'cloud.rain.fill', '🌨️': 'cloud.snow.fill', '❄️': 'cloud.snow.fill', '🌫️': 'cloud.fog.fill',
  '⛈️': 'cloud.bolt.rain.fill', '🧊': 'cloud.sleet.fill'
};

/** Bildzeichen zu einem Zustand aus `describeConditions`. */
export const symbolOf = ({ icon, phase }) => (phase === 'sleet' || phase === 'freezing_rain' ? 'cloud.sleet.fill' : SYMBOLS[icon] || 'cloud.fill');
