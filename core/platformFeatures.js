/**
 * BEST WEATHER — Build-Time & Runtime Platform Feature Gates
 * Replaced statically by Vite `define` during `build:web` / `build:ios`
 * so Rollup eliminates Web-PWA / GitLab code from the iOS bundle completely.
 * Safe fallback defaults allow running directly from source (http.server / node --test).
 */

export const APP_TARGET = typeof __APP_TARGET__ !== 'undefined' ? __APP_TARGET__ : 'web';
export const IS_IOS_TARGET = APP_TARGET === 'ios';
export const ENABLE_WEB_SW = typeof __ENABLE_WEB_SW__ !== 'undefined' ? __ENABLE_WEB_SW__ : true;
export const ENABLE_GITLAB_LEGACY = typeof __ENABLE_GITLAB_LEGACY__ !== 'undefined' ? __ENABLE_GITLAB_LEGACY__ : true;
export const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '2.69.0';
