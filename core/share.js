/**
 * BEST WEATHER — Text teilen oder kopieren
 */

import { isNativeIosApp, shareNativeText } from './nativeBridge.js';

/** Kopiert auch dort, wo der Browser die Zwischenablage nicht freigibt. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (_) {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.className = 'visually-hidden';
    document.body.appendChild(area);
    area.select();
    const isCopied = document.execCommand('copy');
    area.remove();
    return isCopied;
  }
}

/**
 * Öffnet das Teilen-Menü, sonst landet der Text in der Zwischenablage.
 * @param {{ title: string, text: string }} content
 * @returns {Promise<'shared' | 'copied' | 'cancelled' | 'failed'>}
 */
export async function shareText({ title, text }) {
  if (isNativeIosApp()) {
    const answer = await shareNativeText({ title, text });
    if (answer?.ok) return answer.completed ? 'shared' : 'cancelled';
  } else if (typeof navigator.share === 'function') {
    try {
      await navigator.share({ title, text });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
    }
  }
  return (await copyText(text)) ? 'copied' : 'failed';
}
