/**
 * BEST WEATHER — Ziel des Baus (vite.config.js): Web-App oder iOS-App. Ohne Bau, etwa in Tests, gilt die Web-App.
 */

export const IS_IOS_TARGET = typeof __APP_TARGET__ !== 'undefined' && __APP_TARGET__ === 'ios';
export const ENABLE_WEB_SW = typeof __ENABLE_WEB_SW__ === 'undefined' || __ENABLE_WEB_SW__;
/**
 * Temperatur an Messungen anpassen (localTemperature.js). Widget und Siri der iOS-App laden ihre Vorhersage selbst und kennen die
 * Anpassung noch nicht. Bis dahin bleibt sie dort aus, sonst nennten Widget und App verschiedene Werte.
 */
export const LEARNS_LOCAL_TEMPERATURE = !IS_IOS_TARGET;
