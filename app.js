/**
 * BEST WEATHER — Start der App
 *
 * Verbindet die Bereiche. Jeder kümmert sich selbst um seine Anzeige und seine Eingaben.
 */

import { BackgroundCanvasEngine } from './core/backgroundCanvas.js';
import { initDockAnchor } from './core/dockAnchor.js';
import { initNativeNavSync } from './core/layout/nativeNavSync.js';
import { initPostureBridge } from './core/layout/postureBridge.js';
import { showNotice } from './core/notice.js';
import { state } from './core/state.js';
import { startI2IconEngine } from './core/uiIcons.js';
import { initBentoSheets } from './features/bentoSheets.js';
import { setupConnectionStatus } from './features/connectionStatus.js';
import { openDayDetailModal } from './features/dayModal.js';
import { setupDetailsTab } from './features/details.js';
import { setupEmergency } from './features/emergency.js';
import { setupFavorites, toggleFavoriteLocation } from './features/favorites.js';
import { setupHourlyGranularityToggle } from './features/hourlyStrip.js';
import { setupLocation, showMyLocation } from './features/location.js';
import { forgetScrollPositions, openSettingsSection, setupNavigation, switchTab } from './features/navigation.js';
import { initNotifications, openNotificationModal } from './features/notifications.js';
import { setupNativeSync } from './features/nativeSync.js';
import { setupLiveActivities } from './features/liveActivities.js';
import { setupRainChart } from './features/rainChart.js';
import { setupOfflineUse } from './features/offlineUse.js';
import { renderOverviewTab, setupExpertModeToggle, setupOverviewLayout } from './features/overview.js';
import { initPlaceLoader, loadLocation } from './features/placeLoader.js';
import { setupPlacesMenu } from './features/placesMenu.js';
import { initPullToRefresh } from './features/pullToRefresh.js';
import { selectExactLocation, setupQuickSearch, setupSearch } from './features/search.js';
import { setupSettings } from './features/settings.js';
import { setupVerificationUI } from './features/verificationUI.js';
import { AlpineStorage } from './storage.js';

// Aufrufe zwischen den Bereichen, die sonst im Kreis importieren würden, und für die Browser-Tests
Object.assign(window, {
  state, AlpineStorage, switchTab, openSettingsSection, loadLocation, selectExactLocation, renderOverviewTab, openDayDetailModal, toggleFavoriteLocation,
  openNotificationModal
});

let hasReportedError = false;

/** Sagt einmal Bescheid, wenn etwas Unerwartetes schiefgeht, statt still stehen zu bleiben. */
function reportError(err) {
  if (err?.name === 'AbortError') return;
  console.error('Unerwarteter Fehler:', err);
  if (hasReportedError) return;
  hasReportedError = true;
  showNotice('Etwas hat nicht geklappt. Falls etwas fehlt, lade die App neu.', { actionText: 'Neu laden', onAction: () => window.location.reload(), isError: true });
}

/** Rückweg aus privacy.html in den passenden Teil der Einstellungen */
function openRequestedSection() {
  const params = new URLSearchParams(window.location.search);
  const section = params.get('settingsSection');
  if (!section || !document.getElementById(section)?.closest('#tab-settings')) return;
  params.delete('settingsSection');
  const rest = params.toString();
  window.history.replaceState({}, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  openSettingsSection(section, { instant: true });
}

function startApp() {
  window.addEventListener('error', (e) => { if (e.error) reportError(e.error); });
  window.addEventListener('unhandledrejection', (e) => reportError(e.reason));

  const steps = [
    () => AlpineStorage.removeOutdatedEntries(),
    () => { AlpineStorage.removeExpiredPlaces(); },
    () => { state.canvasEngine = new BackgroundCanvasEngine('weather-canvas'); },
    startI2IconEngine, initPostureBridge, initNativeNavSync, initDockAnchor,
    setupSettings, setupNavigation, setupHourlyGranularityToggle, setupRainChart, setupOverviewLayout, setupExpertModeToggle, initBentoSheets,
    () => initPlaceLoader({ onNewPlace: forgetScrollPositions }),
    () => { loadLocation(state.currentLocation); },
    setupSearch, setupQuickSearch,
    () => setupFavorites({
      pickPlace: selectExactLocation, showMyLocation,
      openOverview: () => switchTab('tab-overview')
    }),
    () => setupPlacesMenu({
      pickPlace: selectExactLocation, openOverview: () => switchTab('tab-overview'), openList: () => openSettingsSection('settings-sec-favorites')
    }),
    () => setupOfflineUse({ openDetails: () => openSettingsSection('settings-sec-offline') }),
    setupNativeSync, setupLiveActivities, setupDetailsTab, setupEmergency, setupVerificationUI, setupConnectionStatus, initNotifications, setupLocation, openRequestedSection,
    () => initPullToRefresh({ onRefresh: () => loadLocation(state.currentLocation, { forceRefresh: true }) })
  ];
  // Fällt ein Bereich aus, laufen die übrigen trotzdem
  for (const step of steps) {
    try {
      step();
    } catch (err) {
      reportError(err);
    }
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startApp);
else startApp();
