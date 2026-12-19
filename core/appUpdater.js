/**
 * BEST WEATHER — Autonomous iOS Standalone PWA & GitHub Pages Auto-Updater
 * Solves GitHub Pages Varnish `max-age=600` caching & iOS Home-Screen WebKit suspend/resume locks.
 */

import { isNativeIosApp } from './nativeBridge.js';

const STORAGE_SIG_KEY = 'bw_deploy_sig';
const RELOAD_TS_KEY = 'bw_last_update_reload_ts';
const RELOAD_COOLDOWN_MS = 15000;
const MIN_CHECK_GAP_MS = 800;

let updaterInitialized = false;
let activeCheckPromise = null;
let lastCheckAt = 0;
let reloadScheduled = false;
let userRequestedReload = false;

function isDeepLinkOpen() {
  try {
    return typeof window !== 'undefined' &&
      (window.location.search.includes('openNotif=1') || window.location.search.includes('settingsSection='));
  } catch (_) {
    return false;
  }
}

function showUpdateAvailableBanner(token = '') {
  if (typeof document === 'undefined' || !document.body) return;
  let toast = document.getElementById('app-update-toast');
  if (toast) return;

  toast = document.createElement('div');
  toast.id = 'app-update-toast';
  toast.setAttribute('role', 'status');
  toast.style.cssText = [
    'position:fixed',
    'left:50%',
    'bottom:calc(86px + env(safe-area-inset-bottom, 0px))',
    'transform:translate3d(-50%, 0, 0)',
    'z-index:9990',
    'display:inline-flex',
    'align-items:center',
    'gap:10px',
    'padding:8px 14px',
    'border-radius:999px',
    'background:rgba(15, 23, 42, 0.92)',
    'border:1px solid rgba(56, 189, 248, 0.45)',
    'box-shadow:0 8px 24px rgba(0,0,0,0.4)',
    'color:#f8fafc',
    'font-size:12px',
    'font-weight:700',
    'cursor:pointer',
    'white-space:nowrap'
  ].join(';');

  const label = document.createElement('span');
  label.textContent = '🔄 Neue Version · Tippen zum Aktualisieren';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '✕';
  closeBtn.setAttribute('aria-label', 'Hinweis schließen');
  closeBtn.style.cssText = 'background:none;border:none;color:rgba(255,255,255,0.65);font-size:13px;cursor:pointer;padding:0 2px;';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toast.remove();
  });

  toast.appendChild(label);
  toast.appendChild(closeBtn);
  toast.addEventListener('click', async () => {
    userRequestedReload = true;
    label.textContent = '⏳ Aktualisiere...';
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration('./').catch(() => null);
      if (reg?.waiting) {
        try { reg.waiting.postMessage({ type: 'SKIP_WAITING', token }); } catch (_) {}
        setTimeout(() => triggerHardReload('user-banner-fallback'), 400);
        return;
      }
    }
    triggerHardReload('user-banner');
  });

  document.body.appendChild(toast);
}

function hashShort(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function canTriggerReloadNow() {
  if (reloadScheduled) return false;
  try {
    const lastTs = parseInt(sessionStorage.getItem(RELOAD_TS_KEY) || '0', 10);
    if (lastTs && (Date.now() - lastTs) < RELOAD_COOLDOWN_MS) {
      return false;
    }
  } catch (_) {}
  return true;
}

function triggerHardReload(reason = 'update') {
  if (!canTriggerReloadNow()) return false;
  reloadScheduled = true;
  try {
    sessionStorage.setItem(RELOAD_TS_KEY, String(Date.now()));
  } catch (_) {}
  console.info(`[AppUpdater] Lade App für neue Version neu (${reason})...`);
  window.location.reload();
  return true;
}

async function clearNonTileCaches(preserveToken = '') {
  if (typeof caches === 'undefined') return;
  try {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => {
          if (
            k.startsWith('best-weather-tiles-') ||
            k.startsWith('best-weather-static-tiles-') ||
            k.startsWith('best-weather-terrarium-tiles-') ||
            k.startsWith('best-weather-radar-tiles-') ||
            k.startsWith('best-weather-api-')
          ) {
            return false;
          }
          if (preserveToken && k.startsWith('best-weather-v') && k.endsWith(`-${preserveToken}`)) {
            return false;
          }
          return true;
        })
        .map((k) => caches.delete(k))
    );
  } catch (_) {}
}

async function registerAndActivateSw(token, { activateImmediately = false } = {}) {
  if (isNativeIosApp() || !('serviceWorker' in navigator)) return null;
  const swUrl = token ? `./sw.js?v=${encodeURIComponent(token)}` : './sw.js';
  try {
    const reg = await navigator.serviceWorker.register(swUrl, {
      scope: './',
      updateViaCache: 'none'
    });

    if (activateImmediately && reg.waiting) {
      try { reg.waiting.postMessage({ type: 'SKIP_WAITING', token }); } catch (_) {}
    }

    await reg.update().catch(() => {});

    if (activateImmediately && reg.installing) {
      await new Promise((resolve) => {
        const sw = reg.installing;
        const done = setTimeout(resolve, 1800);
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed' && reg.waiting) {
            try { reg.waiting.postMessage({ type: 'SKIP_WAITING', token }); } catch (_) {}
          }
          if (sw.state === 'activated' || sw.state === 'redundant') {
            clearTimeout(done);
            resolve();
          }
        });
      });
    }
    return reg;
  } catch (err) {
    console.warn('[AppUpdater] SW Registrierung Hinweis:', err);
    return null;
  }
}

async function fetchOriginSignature() {
  const cb = `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

  const fetchJson = fetch(`./version.json?_bw_cb=${cb}`, {
    cache: 'no-store',
    headers: { 'Cache-Control': 'no-cache' }
  }).then(async (res) => {
    if (!res.ok) return null;
    try { return await res.json(); } catch (_) { return null; }
  }).catch(() => null);

  const fetchHead = fetch(`./index.html?_bw_cb=${cb}`, {
    method: 'HEAD',
    cache: 'no-store',
    headers: { 'Cache-Control': 'no-cache' }
  }).then((res) => {
    if (!res.ok) return null;
    const lm = res.headers.get('last-modified') || '';
    const etag = res.headers.get('etag') || '';
    return (lm || etag) ? `${lm}|${etag}` : null;
  }).catch(() => null);

  const [vData, headSig] = await Promise.all([
    Promise.race([fetchJson, new Promise((r) => setTimeout(() => r(null), 4500))]),
    Promise.race([fetchHead, new Promise((r) => setTimeout(() => r(null), 4500))])
  ]);

  if (!vData && !headSig) return null;
  // Nur deterministische version.json verwenden; HEAD-ETag nur wenn version.json noch nie gesehen wurde
  // (verhindert Flapping zwischen v:- und h:-Signaturen bei Funkloch/Proxy-Caching).
  if (vData) {
    const sig = `v:${vData.version || ''}|b:${vData.build || ''}`;
    return { sig, hasVersionFile: true, token: hashShort(sig) };
  }
  let prevSig = null;
  try { prevSig = localStorage.getItem(STORAGE_SIG_KEY); } catch (_) {}
  if (prevSig && prevSig.startsWith('v:')) {
    return null;
  }
  const sig = `h:${headSig || ''}`;
  return { sig, hasVersionFile: false, token: hashShort(sig) };
}

export async function checkForAppUpdate({ reason = 'auto' } = {}) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { updated: false, offline: true };
  }
  const now = Date.now();
  const bypassThrottle = reason === 'boot' || reason === 'visibility' || reason === 'pageshow' || reason === 'online' || reason === 'ptr';
  if (activeCheckPromise) return activeCheckPromise;
  if (isNativeIosApp()) return { updated: false, nativeBundle: true };
  if (!bypassThrottle && (now - lastCheckAt) < MIN_CHECK_GAP_MS) {
    return { updated: false, throttled: true };
  }

  lastCheckAt = now;
  activeCheckPromise = (async () => {
    try {
      const originInfo = await fetchOriginSignature();
      if (!originInfo) return { updated: false, unreachable: true };

      let prevSig = null;
      try {
        prevSig = localStorage.getItem(STORAGE_SIG_KEY);
      } catch (_) {}

      if (!prevSig) {
        try { localStorage.setItem(STORAGE_SIG_KEY, originInfo.sig); } catch (_) {}
        await registerAndActivateSw(originInfo.token);
        return { updated: false, initial: true, token: originInfo.token };
      }

      if (originInfo.sig !== prevSig) {
        try { localStorage.setItem(STORAGE_SIG_KEY, originInfo.sig); } catch (_) {}
        const isExplicitPtr = reason === 'ptr' && !isDeepLinkOpen();
        const reg = await registerAndActivateSw(originInfo.token, { activateImmediately: isExplicitPtr });
        if (originInfo.hasVersionFile && isExplicitPtr && reg?.active) {
          await clearNonTileCaches(originInfo.token);
        }
        if (isExplicitPtr) {
          userRequestedReload = true;
          const reloaded = triggerHardReload(reason);
          return { updated: true, reloaded, token: originInfo.token };
        }
        if (!isDeepLinkOpen()) {
          if (!('serviceWorker' in navigator) || !reg) {
            showUpdateAvailableBanner(originInfo.token);
          } else if (reg.waiting) {
            showUpdateAvailableBanner(originInfo.token);
          } else if (reg.installing) {
            const installingSw = reg.installing;
            installingSw.addEventListener('statechange', () => {
              if (installingSw.state === 'installed' && reg.waiting && !isDeepLinkOpen()) {
                showUpdateAvailableBanner(originInfo.token);
              }
            });
          }
        }
        return { updated: true, reloaded: false, deferred: true, token: originInfo.token };
      }

      // Signatur unverändert -> normalen SW trotzdem im Hintergrund aktuell halten (ohne aktiven Tab zu kapern)
      if ('serviceWorker' in navigator) {
        const reg = await navigator.serviceWorker.getRegistration('./').catch(() => null);
        if (reg) {
          reg.update().catch(() => {});
        }
      }
      return { updated: false, upToDate: true, token: originInfo.token };
    } finally {
      activeCheckPromise = null;
    }
  })();

  return activeCheckPromise;
}

export function initAppUpdater() {
  if (isNativeIosApp()) return;
  if (updaterInitialized) return;
  updaterInitialized = true;

  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || !userRequestedReload) return;
      triggerHardReload('sw-controllerchange');
    });

    window.addEventListener('load', () => {
      setTimeout(() => {
        let storedToken = '';
        try {
          const sig = localStorage.getItem(STORAGE_SIG_KEY);
          if (sig) storedToken = hashShort(sig);
        } catch (_) {}

        registerAndActivateSw(storedToken).then(() => {
          checkForAppUpdate({ reason: 'boot' });
        });
      }, 250);
    });
  } else {
    window.addEventListener('load', () => {
      setTimeout(() => checkForAppUpdate({ reason: 'boot' }), 250);
    });
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      checkForAppUpdate({ reason: 'visibility' });
    }
  });

  window.addEventListener('pageshow', (e) => {
    if (e.persisted) {
      checkForAppUpdate({ reason: 'pageshow' });
    }
  });

  window.addEventListener('focus', () => {
    checkForAppUpdate({ reason: 'focus' });
  });

  window.addEventListener('online', () => {
    checkForAppUpdate({ reason: 'online' });
  });

  setInterval(() => {
    if (!document.hidden) {
      checkForAppUpdate({ reason: 'interval' });
    }
  }, 180000);
}
