/**
 * BEST WEATHER — Ortung, einmal auf Anfrage: in der iOS-App über iOS, sonst über den Browser
 */

import { getNativeCurrentPosition, getNativeGeolocationPermission, isNativeIosApp } from './nativeBridge.js';

/** „granted“: Orten ohne Nachfrage erlaubt, „denied“: abgelehnt; bei allem anderen würde das Gerät nachfragen. */
export async function locationPermission() {
  if (isNativeIosApp()) return getNativeGeolocationPermission();
  try {
    return (await navigator.permissions.query({ name: 'geolocation' })).state;
  } catch (_) {
    return 'prompt';
  }
}

/** @param {PositionOptions} options */
export function measurePosition(options) {
  if (isNativeIosApp()) return getNativeCurrentPosition(options);
  return new Promise((resolve, reject) => {
    if (navigator.geolocation) navigator.geolocation.getCurrentPosition(resolve, reject, options);
    else reject(new Error('Dieser Browser kann nicht orten'));
  });
}
