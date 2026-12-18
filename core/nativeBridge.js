/**
 * BEST WEATHER — Native iOS App Store Bridge Adapter
 * Erkennt ob die App im nativen WKWebView-App-Store-Container läuft (`window.BestWeatherNative`)
 * und trennt sauber zwischen Web-PWA (GitLab Pages) und App-Store-Release.
 */

export const DEFAULT_APP_STORE_LINKS = {
  privacyPolicyUrl: './privacy.html',
  supportUrl: 'mailto:support@hardcore-coiner.com?subject=Best%20Weather%20Support'
};

export function isNativeIosApp() {
  return Boolean(typeof window !== 'undefined' && window.BestWeatherNative && window.BestWeatherNative.isNativeIosApp);
}

export function getNativeConfig() {
  const native = (typeof window !== 'undefined' && window.BestWeatherNative) ? window.BestWeatherNative : {};
  return {
    isNativeIosApp: Boolean(native.isNativeIosApp),
    privacyPolicyUrl: typeof native.privacyPolicyUrl === 'string' && native.privacyPolicyUrl
      ? native.privacyPolicyUrl
      : DEFAULT_APP_STORE_LINKS.privacyPolicyUrl,
    supportUrl: typeof native.supportUrl === 'string' && native.supportUrl
      ? native.supportUrl
      : DEFAULT_APP_STORE_LINKS.supportUrl
  };
}

export function openExternalUrl(url) {
  if (!url) return;
  try {
    if (isNativeIosApp() && typeof window.BestWeatherNative.openExternalUrl === 'function') {
      window.BestWeatherNative.openExternalUrl(String(url));
      return;
    }
  } catch (_) {}
  window.open(String(url), '_blank', 'noopener,noreferrer');
}

export async function requestNativePushPermission() {
  if (!isNativeIosApp()) return null;
  try {
    if (typeof window.BestWeatherNative.requestPushPermission === 'function') {
      return await window.BestWeatherNative.requestPushPermission();
    }
  } catch (_) {}
  return null;
}

export function initNativeLegalLinks() {
  if (typeof document === 'undefined') return;
  const cfg = getNativeConfig();
  const privLink = document.getElementById('legal-privacy-link');
  const supLink = document.getElementById('legal-support-link');
  if (privLink) {
    privLink.href = cfg.privacyPolicyUrl;
    privLink.addEventListener('click', (e) => {
      if (isNativeIosApp() && /^https:\/\//i.test(cfg.privacyPolicyUrl)) {
        e.preventDefault();
        openExternalUrl(cfg.privacyPolicyUrl);
      }
    });
  }
  if (supLink) {
    supLink.href = cfg.supportUrl;
    supLink.addEventListener('click', (e) => {
      if (isNativeIosApp()) {
        e.preventDefault();
        openExternalUrl(cfg.supportUrl);
      }
    });
  }
}
