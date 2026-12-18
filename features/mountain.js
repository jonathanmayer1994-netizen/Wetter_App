/**
 * BEST WEATHER — Mountain & 3D Alpine Terrain Domain Feature Module (Task 1a)
 * Dynamic Mountain vs. City views, Alpine 3D WebGL Canvas, Massif & Wind views,
 * Altimetric wind roses, 24h altitude slider, and avalanche reports.
 */

import { state } from '../core/state.js';
import { WMO_CODES } from '../core/constants.js';
import { MicroEngine } from '../microEngine.js';
import { ActualEngine } from '../core/actualEngine.js';
import { escapeHtml, getLocalDateKey } from '../httpClient.js';
import { formatTemp, formatTempDelta, validateHttpsUrl } from '../core/domUtils.js';
import { updateNavigationWarningBadges } from './search.js';
import { getTodayDailyIndex, getClosestHourlyIndex } from './overview.js';

export function convertTemp(celsius) {
  if (state.unit === 'fahrenheit') {
    return (celsius * 9/5) + 32;
  }
  return celsius;
}

function loadLocation(loc) {
  if (window.loadLocation) window.loadLocation(loc);
}

function switchTab(tabId) {
  if (window.switchTab) window.switchTab(tabId);
}

export function renderAdaptiveTab2() {
  const isMountain = state.currentLocation.isMountain;
  const mPanel = document.getElementById('mountain-view-panel');
  const cPanel = document.getElementById('city-view-panel');

  const desktopTab = document.getElementById('tab-btn-mountain');
  const mobileTab = document.querySelector('.mbn-btn[data-tab="tab-mountain"]');

  if (isMountain) {
    if (mPanel) mPanel.style.display = 'flex';
    if (cPanel) cPanel.style.display = 'none';
    if (desktopTab) {
      const icon = desktopTab.querySelector('.tab-icon');
      const label = desktopTab.querySelector('.tab-label');
      if (icon) icon.innerText = '🏔️';
      if (label) label.innerText = 'Berg & Höhe';
    }
    if (mobileTab) {
      const icon = mobileTab.querySelector('.mbn-icon');
      const label = mobileTab.querySelector('.mbn-label');
      if (icon) icon.innerText = '🏔️';
      if (label) label.innerText = 'Berg & Höhe';
    }
    renderMountainPanel();
    renderAltitudeHoursScroller();
    selectAltitudeHour(state.selectedAltitudeHour || 0, false);
  } else {
    if (mPanel) mPanel.style.display = 'none';
    if (cPanel) cPanel.style.display = 'flex';
    if (desktopTab) {
      const icon = desktopTab.querySelector('.tab-icon');
      const label = desktopTab.querySelector('.tab-label');
      if (icon) icon.innerText = '🏙️';
      if (label) label.innerText = 'Stadtklima & Umwelt';
    }
    if (mobileTab) {
      const icon = mobileTab.querySelector('.mbn-icon');
      const label = mobileTab.querySelector('.mbn-label');
      if (icon) icon.innerText = '🏙️';
      if (label) label.innerText = 'Stadtklima';
    }
    renderCityPanel();
  }
}

// Mountain Panel Render
export function renderMountainPanel() {
  const m = state.microData;
  if (!m) return;

  const loc = state.currentLocation;
  const w = m.microWeather;
  const t = m.terrain10m;

  const titleEl = document.getElementById('mountain-title');
  if (titleEl) titleEl.innerText = `${loc.name} (${loc.elevation.toLocaleString('de-DE')} m)`;
  const peakElevEl = document.getElementById('m-peak-elev');
  if (peakElevEl) peakElevEl.innerText = `${loc.elevation.toLocaleString('de-DE')} m`;
  const landformEl = document.getElementById('m-landform');
  if (landformEl) landformEl.innerText = t.landform;

  const snowLevel = m.atmosphere.snowLevelMeters || m.atmosphere.freezingLevelMeters;
  const fl = m.atmosphere.freezingLevelMeters;
  const flEl = document.getElementById('m-freezing-level');
  if (flEl) {
    if (snowLevel && fl && Math.abs(snowLevel - fl) >= 50) {
      flEl.innerText = `~${Math.round(snowLevel)} m (0°C: ${Math.round(fl)} m)`;
    } else {
      flEl.innerText = `${Math.round(snowLevel || fl)} m`;
    }
  }

  const invElem = document.getElementById('m-inversion-status');
  if (invElem) {
    if (m.atmosphere.inversionActive) {
      const invTop = m.atmosphere.inversionTopMeters ? ` (Nebelmeer bis ~${m.atmosphere.inversionTopMeters.toLocaleString('de-DE')} m)` : '';
      invElem.innerText = `⚠️ Inversion aktiv${invTop} • Oben wärmer`;
      invElem.style.color = '#ffd166';
    } else {
      invElem.innerText = '🟢 Normaler Berg-Gradient';
      invElem.style.color = '#30d158';
    }
  }

  // NEU: Live Gipfel-Wetter Hero Kacheln
  const summitTempEl = document.getElementById('m-summit-temp');
  const summitFeltEl = document.getElementById('m-summit-felt');
  const summitWindEl = document.getElementById('m-summit-wind');
  const summitGustsEl = document.getElementById('m-summit-gusts');
  const summitCondEl = document.getElementById('m-summit-cond');
  const summitBadgeEl = document.getElementById('mountain-badge');

  if (summitTempEl && w) {
    summitTempEl.innerText = formatTemp(w.temperature10m, { unit: state.unit, withUnit: true });
  }
  if (summitFeltEl && w) {
    summitFeltEl.innerText = `Gefühlt ${formatTemp(w.feltTemp, { unit: state.unit, withUnit: true })}`;
  }
  if (summitWindEl && w) {
    summitWindEl.innerText = `${w.windSpeedKmH} km/h`;
  }
  if (summitGustsEl && w) {
    summitGustsEl.innerText = `Böen ${w.windGustsKmH} km/h`;
  }
  if (summitCondEl && w) {
    summitCondEl.innerText = w.snowCondition || 'Normal';
  }
  if (summitBadgeEl) {
    if (m.microWeather && m.microWeather.foehnDiagnostic && m.microWeather.foehnDiagnostic.alertLevel >= 1) {
      summitBadgeEl.innerText = m.microWeather.foehnDiagnostic.alertLevel === 2 ? '🔴 Föhnsturm' : '🟡 Föhn';
      summitBadgeEl.style.color = m.microWeather.foehnDiagnostic.badgeColor;
    } else if (m.microWeather && m.microWeather.snow && m.microWeather.snow.isSnow && m.microWeather.snow.freshSnowCm24h > 0) {
      summitBadgeEl.innerText = `❄️ +${m.microWeather.snow.freshSnowCm24h} cm`;
      summitBadgeEl.style.color = '#64d2ff';
    } else if (m.atmosphere.inversionActive) {
      summitBadgeEl.innerText = '⚠️ Inversion';
      summitBadgeEl.style.color = '#ffd166';
    } else if (snowLevel && snowLevel < loc.elevation) {
      summitBadgeEl.innerText = `❄️ Schnee ab ${Math.round(snowLevel)} m`;
      summitBadgeEl.style.color = '#64d2ff';
    } else {
      summitBadgeEl.innerText = '10m DEM';
      summitBadgeEl.style.color = '';
    }
  }

  // Update Wall Aspect Details (mit Null-Checks)
  const wallName = state.activeAspect.isAuto ? `${t.aspectName} (${t.tilt}° Neigung)` : getSelectedWallLabel();
  const actNameEl = document.getElementById('active-wall-name');
  if (actNameEl) actNameEl.innerText = wallName;
  const actRadEl = document.getElementById('active-wall-radiation');
  if (actRadEl) actRadEl.innerText = `Sonneneinstrahlung: ${w.slopeSolarIrradianceW_m2} W/m² (GTI)`;
  const actTempEl = document.getElementById('active-wall-temp');
  if (actTempEl) actTempEl.innerText = formatTemp(w.temperature10m, { unit: state.unit, withUnit: true });
  const actTempSubEl = document.getElementById('active-wall-temp-sub');
  if (actTempSubEl) actTempSubEl.innerText = `Gefühlt: ${formatTemp(w.feltTemp, { unit: state.unit, withUnit: true })}`;
  const actSnowEl = document.getElementById('active-wall-snow');
  if (actSnowEl) {
    const avRef = state.microData ? state.microData.avalancheReport : null;
    actSnowEl.innerText = avRef
      ? `${w.snowCondition} • Neuschnee: ${avRef.freshSnow24hCm} cm (24h) • ${avRef.qualityClass} (${avRef.densityKgM3} kg/m³)`
      : w.snowCondition;
  }
  const actWindEl = document.getElementById('active-wall-wind');
  if (actWindEl) actWindEl.innerText = w.slopeWindExposure;
  const actWindSubEl = document.getElementById('active-wall-wind-sub');
  if (actWindSubEl) actWindSubEl.innerText = `Gratwind: ${w.windSpeedKmH} km/h (Böen: ${w.windGustsKmH} km/h)`;

  // Rendere Lawinenlagebericht & Live-Webcams
  renderAvalancheReport();
  renderMountainWebcams();
}

// =============================================================================
// LAWINENLAGEBERICHT & SCHNEEDECKEN-STABILITÄT (EAWS STUFEN 1–5)
// =============================================================================
export function renderAvalancheReport() {
  const avCard = document.getElementById('avalanche-danger-card');
  if (!avCard) return;

  const loc = state.currentLocation;
  const terrain = state.microData ? state.microData.terrain10m : null;
  const av = (state.microData && state.microData.avalancheReport)
    ? state.microData.avalancheReport
    : MicroEngine.computeAvalancheReport(loc.lat, loc.lon, loc.elevation, state.weatherData, {
        ...(terrain || {}),
        officialBulletin: state.microData ? state.microData.officialBulletin : null,
        snowStationData: state.microData ? state.microData.snowStationData : null
      });
  if (!av) return;

  // 1. EAWS Stufen-Badge + Provenienz
  const badge = document.getElementById('eaws-level-badge');
  const numElem = document.getElementById('eaws-level-num');
  const textElem = document.getElementById('eaws-level-text');
  const provBadge = document.getElementById('av-eaws-prov-badge');
  const diurnalSub = document.getElementById('av-diurnal-sub');
  const srcBanner = document.getElementById('av-source-banner');
  const srcIcon = document.getElementById('av-source-icon');
  const srcLabel = document.getElementById('av-source-label');
  const officialTextEl = document.getElementById('av-official-text');

  if (badge) {
    badge.style.background = av.dangerColor;
    badge.style.color = av.dangerLevel >= 4 ? '#ffffff' : '#000000';
  }
  if (numElem) numElem.innerText = av.dangerLevel;
  if (textElem) textElem.innerText = av.dangerTitle.replace(/^[0-9]\s*-\s*/, '');
  if (provBadge && av.avalancheProvenance) {
    provBadge.className = `st-prov-badge prov-${av.avalancheProvenance.kind}`;
    provBadge.innerText = av.avalancheProvenance.badge;
  }
  if (diurnalSub) {
    diurnalSub.innerText = `Vormittag ${av.morningDangerLevel}/5 • Nachmittag ${av.afternoonDangerLevel}/5`;
  }
  if (srcBanner && srcLabel) {
    srcBanner.classList.toggle('is-official', !!av.isOfficialBulletin);
    if (srcIcon) srcIcon.innerText = av.isOfficialBulletin ? '✅' : '📡';
    srcLabel.innerText = av.sourceLabel || 'Open-Meteo ECMWF/ICON + EAWS-Physik';
    if (officialTextEl) {
      if (av.officialText) {
        officialTextEl.style.display = 'block';
        officialTextEl.innerText = av.officialText;
      } else {
        officialTextEl.style.display = 'none';
      }
    }
  }

  // 2. Kritische Höhenlage
  const critElevElem = document.getElementById('rose-crit-elev');
  if (critElevElem) {
    critElevElem.innerHTML = `Gefahr vor allem über <strong>${av.criticalElevation.toLocaleString('de-DE')} m</strong>`;
  }

  // 3. Gefahrenrose (SVG 8 Hangexpositionen)
  const aspectMapping = {
    'rose-sec-n': 'N',
    'rose-sec-no': 'NO',
    'rose-sec-o': 'O',
    'rose-sec-so': 'SO',
    'rose-sec-s': 'S',
    'rose-sec-sw': 'SW',
    'rose-sec-w': 'W',
    'rose-sec-nw': 'NW'
  };

  const aspectDetails = {
    'N': { name: 'Nordhang', icon: '❄️', steep: '> 30°', text: 'Kritisch im Triebschnee. Geringe Zusatzbelastung reicht oft zur Schneebrettauslösung.' },
    'NO': { name: 'Nordosthang', icon: '❄️', steep: '> 32°', text: 'Kammnahe Rinnen und Mulden stark mit Einwehungen verfüllt.' },
    'O': { name: 'Osthang', icon: '💨', steep: '> 30°', text: 'Leehang mit frischen Triebschneepaketen. Geländekanten meiden.' },
    'SO': { name: 'Südosthang', icon: '☀️', steep: '> 35°', text: 'Tageserwärmung schwächt die Schneedecke ab dem Vormittag.' },
    'S': { name: 'Südhang', icon: '☀️', steep: '> 35°', text: 'Nassschnee- und Gleitschneerutsche an steilen Sonnenhängen.' },
    'SW': { name: 'Südwesthang', icon: '🌤️', steep: '> 34°', text: 'Windverblasene Rücken oft hart gefroren, Rinnen triebschneebelastet.' },
    'W': { name: 'Westhang', icon: '💨', steep: '> 30°', text: 'Windseitige Grate abgeblasen (Harsch/Eis), Rinnen heikel.' },
    'NW': { name: 'Nordwesthang', icon: '❄️', steep: '> 30°', text: 'Schattig und kalt. Ungünstiger Altschneeaufbau in Hochlagen.' }
  };

  Object.entries(aspectMapping).forEach(([secId, asp]) => {
    const path = document.getElementById(secId);
    if (path) {
      const isCritical = av.criticalAspects.includes(asp);
      path.classList.remove('danger-high', 'danger-med', 'danger-low');
      if (isCritical) {
        path.classList.add(av.dangerLevel >= 3 ? 'danger-high' : 'danger-med');
      } else {
        path.classList.add('danger-low');
      }

      // Feature 6A: Interaktiver Klick auf Gefahrenrose-Sektor
      path.onclick = () => {
        document.querySelectorAll('.rose-sec').forEach(p => p.classList.remove('selected-sector'));
        path.classList.add('selected-sector');
        const det = aspectDetails[asp];
        const infoBox = document.getElementById('rose-sector-info');
        const infoText = document.getElementById('rsi-text');
        if (infoBox && infoText && det) {
          infoBox.classList.add('highlight');
          const dangerBadge = isCritical ? `⚠️ Kritisch (Stufe ${av.dangerLevel})` : `✅ Günstiger (Stufe 1–2)`;
          infoText.innerHTML = `<strong>${escapeHtml(det.icon)} ${escapeHtml(det.name)} (${escapeHtml(asp)}):</strong> ${dangerBadge} • Kritische Steilheit: <strong>${escapeHtml(det.steep)}</strong><br>${escapeHtml(det.text)}`;
        }
      };
    }
  });

  // 4. Hauptprobleme
  const probList = document.getElementById('av-problems-list');
  if (probList) {
    probList.innerHTML = av.problems.map(p => `
      <div class="av-problem-item">
        <span class="av-p-icon">${escapeHtml(p.icon)}</span>
        <div class="av-p-content">
          <strong>${escapeHtml(p.name)}</strong>
          <p>${escapeHtml(p.desc)}</p>
        </div>
      </div>
    `).join('');
  }

  // 5. Kennzahlen, Schneehöhen, Neuschnee, Qualität, Firn & Alpinempfehlung
  const freshSnowVal = document.getElementById('av-freshsnow-val');
  const freshSnowProg = document.getElementById('av-freshsnow-prog');
  const freshSnowProv = document.getElementById('av-freshsnow-prov');
  const windVal = document.getElementById('av-wind-val');
  const safetyText = document.getElementById('av-safety-text');
  const peakSnow = document.getElementById('av-totalsnow-peak');
  const valleySnow = document.getElementById('av-totalsnow-valley');
  const snowProv = document.getElementById('av-snow-prov');
  const qualityVal = document.getElementById('av-snow-quality-val');
  const sweSub = document.getElementById('av-swe-sub');
  const firnLayerVal = document.getElementById('av-firn-layer-val');
  const stationName = document.getElementById('av-station-name');
  const stationTime = document.getElementById('av-station-time');
  const dayStrip = document.getElementById('av-10day-strip');

  if (freshSnowVal) freshSnowVal.innerText = `${av.freshSnow24hCm} cm / ${av.freshSnow72hCm || 0} cm`;
  if (freshSnowProg) freshSnowProg.innerText = `🔵 Prognose (+24h): +${av.prognosis24hCm || 0} cm`;
  if (freshSnowProv && av.freshSnowProvenance) {
    freshSnowProv.className = `st-prov-badge prov-${av.freshSnowProvenance.kind}`;
    freshSnowProv.innerText = av.freshSnowProvenance.badge;
  }
  if (windVal) windVal.innerText = `${av.maxRidgeWindKmH} km/h (${av.windFromSector || 'W'} → Lee ${av.primarySector || 'O'})`;
  if (safetyText) safetyText.innerText = av.safetyRule;
  if (peakSnow) {
    const valTxt = (av.snowDepthValleyCm !== null && av.snowDepthValleyCm !== undefined) ? `${av.snowDepthValleyCm} cm` : 'k.A.';
    const pkTxt = (av.snowDepthPeakCm !== null && av.snowDepthPeakCm !== undefined) ? `${av.snowDepthPeakCm} cm` : 'kein Pegel';
    peakSnow.innerText = (av.snowDepthProvenance && av.snowDepthProvenance.kind === 'estimate')
      ? `Keine Messdaten (≈ ~${valTxt}/${pkTxt})`
      : `${pkTxt} / Tal ${valTxt}`;
  }
  if (valleySnow) {
    const slM = av.skiableSnowlineM || Math.round(loc.elevation * 0.65);
    valleySnow.innerText = `${av.snowDepthStationLabel || 'Modell'} • Schneegrenze: ab ~${slM.toLocaleString('de-DE')} m`;
  }
  if (snowProv && av.snowDepthProvenance) {
    snowProv.className = `st-prov-badge prov-${av.snowDepthProvenance.kind}`;
    snowProv.innerText = av.snowDepthProvenance.badge;
  }
  if (qualityVal) qualityVal.innerText = `${av.densityKgM3} kg/m³ (${av.qualityClass})`;
  if (sweSub) sweSub.innerText = `Schneewasseräquivalent: ${av.sweMm} mm • Kritischer Neuschnee: ${av.criticalFreshSnowThresholdCm} cm`;
  if (firnLayerVal) {
    const firnStr = av.firnAnalysis ? av.firnAnalysis.firnBadgeText : '';
    firnLayerVal.innerText = `${firnStr} • ${av.thermalLayerSeverity === 'danger' ? '⚠️ Schichtung kritisch' : 'Bindung stabil'}`;
  }
  if (stationName) stationName.innerText = `${av.stationAgency} (${av.stationName})`;
  if (stationTime) stationTime.innerText = av.stationTime;

  if (dayStrip && Array.isArray(av.forecast10Days)) {
    dayStrip.innerHTML = av.forecast10Days.map(d => `
      <div class="av-10d-pill ${d.isSelected ? 'is-active' : ''}" title="${escapeHtml(d.hazardSummary)} • Vormittag Stufe ${d.morning.level}/5 / Nachmittag Stufe ${d.afternoon.level}/5">
        <span class="av10-day">${escapeHtml(d.dayLabel)}</span>
        <span class="av10-snow">${d.snowQualityIcon} +${d.freshSnowDayCm}cm</span>
        <span class="av10-lvl" style="background:${d.afternoon.color};color:${d.afternoon.textColor};">${d.isOfficialDay ? '✓' : '~'} ${d.morning.level}/${d.afternoon.level}</span>
      </div>
    `).join('');
  }

  // Feature 9A: Badges aktualisieren (Lawinen-/Bergwarnung)
  updateNavigationWarningBadges();
}

// =============================================================================
// ALPINE LIVE-WEBCAMS
// =============================================================================
// ALPINE LIVE-WEBCAMS (BERGGIPFEL & SKIGEBIETE)
// =============================================================================
const renderedWebcamsMap = new Map();

export function renderMountainWebcams() {
  const grid = document.getElementById('mountain-webcams-grid');
  if (!grid) return;

  const loc = state.currentLocation;
  const cams = MicroEngine.getMountainWebcams(loc.name, loc.lat, loc.lon);
  if (!cams || cams.length === 0) {
    grid.innerHTML = '<p style="color:var(--text-tertiary); font-size:12px;">Keine Live-Webcams für diesen Standort hinterlegt.</p>';
    return;
  }

  renderedWebcamsMap.clear();
  cams.forEach(c => renderedWebcamsMap.set(c.id, c));

  const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const cacheBuster = Math.floor(Date.now() / 600000); // 10-Minuten-Bucket für frischeste Livecam-Bilder
  grid.innerHTML = cams.map(cam => {
    const validThumb = validateHttpsUrl(cam.thumbUrl);
    const validBackup = validateHttpsUrl(cam.backupThumbUrl);
    const liveThumb = validThumb ? `${validThumb.href}${validThumb.search ? '&' : '?'}t=${cacheBuster}` : '';
    const backupAttr = validBackup ? `data-backup="${escapeHtml(validBackup.href)}"` : '';
    const thumbMediaHtml = (isOffline || !liveThumb)
      ? `<div class="webcam-offline-placeholder">${isOffline ? '✈️ Livebild benötigt Empfang' : '📷 Vorschau nicht verfügbar'}</div>`
      : `<img src="${escapeHtml(liveThumb)}" alt="${escapeHtml(cam.title)}" class="webcam-thumb" loading="lazy" ${backupAttr}>`;
    return `
    <div class="webcam-card" data-id="${escapeHtml(cam.id)}">
      <div class="webcam-thumb-wrap">
        <span class="webcam-live-badge">${isOffline ? '✈️ Offline' : escapeHtml(cam.status || '🟢 Live')}</span>
        <span class="webcam-provider-badge">🏔️ ${escapeHtml(cam.providerName || 'bergfex')}</span>
        ${thumbMediaHtml}
      </div>
      <div class="webcam-card-info">
        <span class="webcam-title">${escapeHtml(cam.title)}</span>
        <div class="webcam-meta">
          <span>Höhe: ${escapeHtml(cam.elevation)}</span>
          <span>Blick: ${escapeHtml(cam.viewDir)}</span>
        </div>
      </div>
    </div>
  `;
  }).join('');

  grid.querySelectorAll('.webcam-thumb').forEach(imgEl => {
    imgEl.addEventListener('error', () => {
      if (imgEl.dataset.backup && imgEl.dataset.triedBackup !== '1') {
        imgEl.dataset.triedBackup = '1';
        imgEl.src = imgEl.dataset.backup;
      } else {
        imgEl.style.display = 'none';
      }
    });
  });

  grid.querySelectorAll('.webcam-card').forEach(card => {
    card.addEventListener('click', () => {
      const cam = renderedWebcamsMap.get(card.dataset.id);
      if (cam) openWebcamModal(cam);
    });

    // 📸 Clientseitige Live-Computer-Vision: Prüfe Webcam-Bild auf Nebel vs. Sonne
    try {
      const cam = renderedWebcamsMap.get(card.dataset.id);
      if (cam && cam.thumbUrl && ActualEngine && typeof ActualEngine.analyzeWebcamForFog === 'function') {
        ActualEngine.analyzeWebcamForFog(cam.thumbUrl).then(analysis => {
          if (!analysis) return;
          const infoEl = card.querySelector('.webcam-card-info');
          if (infoEl && !card.querySelector('.webcam-ai-tag')) {
            const tag = document.createElement('span');
            tag.className = `webcam-ai-tag ${analysis.isFoggy ? 'ai-tag-fog' : (analysis.isSunny ? 'ai-tag-sun' : '')}`;
            if (analysis.isFoggy) {
              tag.innerText = `🌫️ Dichter Hochnebel (Kontrast σ ${analysis.stdDev})`;
            } else if (analysis.isSunny) {
              tag.innerText = `☀️ Klar & Sonnig (Himmel ${analysis.blueSkyRatio}%)`;
            } else {
              tag.innerText = `⛅ Wolkig / Diffus (σ ${analysis.stdDev})`;
            }
            infoEl.appendChild(tag);
          }
        }).catch(() => {});
      }
    } catch (_) {}
  });
}

export function openWebcamModal(cam) {
  const modal = document.getElementById('webcam-modal-overlay');
  const title = document.getElementById('webcam-modal-title');
  const img = document.getElementById('webcam-modal-img');
  const meta = document.getElementById('webcam-modal-meta');
  const link = document.getElementById('webcam-external-link');
  const officialLink = document.getElementById('webcam-official-link');

  if (!modal) return;
  if (title) title.innerText = cam.title;
  if (img) {
    const validLive = validateHttpsUrl(cam.highResUrl || cam.thumbUrl);
    const validBackup = validateHttpsUrl(cam.backupThumbUrl);
    if (validLive) {
      img.src = `${validLive.href}${validLive.search ? '&' : '?'}t=${Date.now()}`;
      img.alt = String(cam.title || '');
      img.onerror = () => {
        if (validBackup && img.src !== validBackup.href) {
          img.src = validBackup.href;
        }
      };
    } else {
      img.removeAttribute('src');
      img.alt = String(cam.title || '');
    }
  }
  if (meta) {
    meta.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
        <span><strong>Höhe:</strong> ${escapeHtml(cam.elevation)} • <strong>Blickrichtung:</strong> ${escapeHtml(cam.viewDir)}</span>
        <span style="font-size:11px; font-weight:700; color:#38bdf8; background:rgba(56,189,248,0.14); padding:2px 8px; border-radius:12px; border:1px solid rgba(56,189,248,0.25);">
          🏔️ ${escapeHtml(cam.providerName || 'bergfex Live')}
        </span>
      </div>
    `;
  }
  if (officialLink) {
    officialLink.style.display = 'none';
    officialLink.href = '#';
  }
  if (link) {
    const validStream = validateHttpsUrl(cam.streamUrl);
    if (validStream) {
      const hostLabel = validStream.hostname.replace(/^www\./, '');
      link.href = validStream.href;
      link.style.display = 'inline-flex';
      link.innerText = `🏔️ Auf ${hostLabel} ansehen`;
    } else {
      link.style.display = 'none';
    }
  }

  modal.style.display = 'flex';
}

export function setupWebcamModal() {
  const modal = document.getElementById('webcam-modal-overlay');
  const closeBtn = document.getElementById('webcam-modal-close');
  const closeActionBtn = document.getElementById('webcam-modal-close-action');

  const closeModal = () => {
    if (modal) modal.style.display = 'none';
  };

  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  if (closeActionBtn) closeActionBtn.addEventListener('click', closeModal);

  if (modal) {
    modal.addEventListener('click', e => {
      if (e.target === modal) closeModal();
    });
  }

  // Globaler Escape-Key Handler für alle Dialoge & Modals
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const dModal = document.getElementById('day-detail-modal');
      const gModal = document.getElementById('gpx-modal-overlay');
      const wModal = document.getElementById('webcam-modal-overlay');
      if (dModal) dModal.style.display = 'none';
      if (gModal) gModal.style.display = 'none';
      if (wModal) wModal.style.display = 'none';
    }
  });
}

// =============================================================================
// STADTKLIMA & URBANES MIKROKLIMA COCKPIT (TAB 2 FÜR STÄDTE & FLACHLAND)
// =============================================================================
export function renderCityPanel() {
  const loc = state.currentLocation;
  const cur = state.weatherData ? state.weatherData.current : null;
  const hourly = state.weatherData ? state.weatherData.hourly : null;
  const daily = state.weatherData ? state.weatherData.daily : null;
  const aqi = state.airQuality;

  const t = cur ? Math.round(cur.temperature_2m) : 15;
  const windSpd = cur ? Math.round(cur.wind_speed_10m || 10) : 10;
  const rh = cur ? Math.round(cur.relative_humidity_2m || 65) : 65;
  const isDay = cur ? cur.is_day === 1 : true;
  const cloudCover = cur && cur.cloud_cover !== undefined ? cur.cloud_cover : 30;

  // 1. Titel & Höhe
  const titleEl = document.getElementById('city-title');
  if (titleEl) titleEl.innerText = `${loc.name} — Stadtklima & Mikroklima`;

  const elevEl = document.getElementById('city-elev-val');
  if (elevEl) {
    const elevVal = Number.isFinite(Number(loc.elevation)) ? Math.round(Number(loc.elevation)) : 520;
    elevEl.innerText = `${elevVal.toLocaleString('de-DE')} m`;
  }

  // 2. Reale Berechnung des Urban Heat Island Effekts (UHI Delta)
  // Bei schwachem Wind & nachts maximal; bei starkem Wind turbulente Durchmischung
  const windDamping = Math.max(0.25, 1 - (windSpd / 38));
  let uhiDelta = 1.1 * windDamping;
  if (!isDay) {
    const nightFactor = Math.max(0.3, 1 - (cloudCover / 150));
    uhiDelta += 1.3 * nightFactor * windDamping;
  } else {
    const sunFactor = Math.max(0.2, 1 - (cloudCover / 130));
    uhiDelta += 0.7 * sunFactor * windDamping;
  }
  uhiDelta = Math.round(uhiDelta * 10) / 10;
  const urbanTemp = Math.round((t + uhiDelta) * 10) / 10;

  const uhiEl = document.getElementById('city-heat-island');
  if (uhiEl) uhiEl.innerText = formatTempDelta(uhiDelta, { decimals: 1, unit: state.unit, withUnit: true, signed: true }).replace('°', ' °');

  const uhiSub = document.getElementById('city-uhi-sub');
  if (uhiSub) {
    uhiSub.innerText = uhiDelta >= 2.0 ? 'Starker Wärmestau' : (uhiDelta >= 1.0 ? 'Mäßige Wärmeinsel' : 'Gute Durchmischung');
  }

  const urbanTempEl = document.getElementById('city-urban-temp');
  if (urbanTempEl) urbanTempEl.innerText = `${formatTemp(urbanTemp, { unit: state.unit, withUnit: true })} (Zentrum)`;

  // 3. Thermischer Komfort & Hitzestress-Ampel
  const comfortBadge = document.getElementById('city-comfort-badge');
  let comfortText = '🟢 Behaglich';
  let comfortClass = 'badge-good';

  if (urbanTemp >= 32) {
    comfortText = '🔴 Extreme Hitzebelastung';
    comfortClass = 'badge-extreme';
  } else if (urbanTemp >= 28) {
    comfortText = '🟠 Starke Wärmebelastung';
    comfortClass = 'badge-hot';
  } else if (urbanTemp >= 24) {
    comfortText = '🟡 Mäßige Wärmebelastung';
    comfortClass = 'badge-warm';
  } else if (urbanTemp < 5) {
    comfortText = '🔵 Kühle Stadtatmosphäre';
    comfortClass = 'badge-cool';
  }

  if (comfortBadge) {
    comfortBadge.innerText = comfortText;
    comfortBadge.className = `card-tag city-badge ${comfortClass}`;
  }

  // 4. Nachtkühlung & Lüftungsfenster
  const todayIdx = getTodayDailyIndex(daily).idx;
  let tMinTonight = (daily && daily.temperature_2m_min && daily.temperature_2m_min[todayIdx] !== undefined)
    ? Math.round(daily.temperature_2m_min[todayIdx])
    : (t - 4);
  
  const nightCoolingEl = document.getElementById('city-night-cooling');
  const nightSubEl = document.getElementById('city-night-sub');
  if (nightCoolingEl) {
    nightCoolingEl.innerText = `${tMinTonight} °C`;
  }
  if (nightSubEl) {
    if (tMinTonight >= 20) {
      nightSubEl.innerText = '⚠️ Tropennacht (Keine Entlastung)';
      nightSubEl.style.color = '#ff453a';
    } else if (tMinTonight >= 16) {
      nightSubEl.innerText = 'Mäßige Nachtabkühlung';
      nightSubEl.style.color = '#ffd166';
    } else {
      nightSubEl.innerText = '🟢 Sehr gute Nachtabkühlung';
      nightSubEl.style.color = '#30d158';
    }
  }

  const ventWindowEl = document.getElementById('city-vent-window');
  if (ventWindowEl) {
    ventWindowEl.innerText = tMinTonight >= 20 ? '03:00 – 06:30 Uhr (Späte Nacht)' : '22:00 – 07:30 Uhr (Effektiv)';
  }

  // 5. Park- & Oasen-Effekt
  const parkDelta = Math.round((1.5 + 0.6 * (1 - (rh / 100)) + (urbanTemp > 22 ? 0.7 : 0)) * 10) / 10;
  const parkEl = document.getElementById('city-park-delta');
  if (parkEl) parkEl.innerText = `-${parkDelta.toFixed(1)} °C`;

  // 6. Asphalttemperatur (Solar-Absorption)
  const asphaltTempEl = document.getElementById('city-asphalt-temp');
  if (asphaltTempEl) {
    if (isDay) {
      const sunRadFactor = Math.max(0, 1 - (cloudCover / 100));
      const asphaltTemp = Math.round(t + sunRadFactor * 14 + (cur?.uv_index ? cur.uv_index * 1.5 : 2));
      asphaltTempEl.innerText = `~${asphaltTemp} °C`;
    } else {
      asphaltTempEl.innerText = `${Math.round(urbanTemp - 0.5)} °C (Abkühlung)`;
    }
  }

  // 7. Wind in Straßenschluchten & Ventilation
  const streetWind = Math.round(windSpd * 0.65);
  const streetWindEl = document.getElementById('city-street-wind');
  if (streetWindEl) streetWindEl.innerText = `${streetWind} km/h (Boden)`;

  const canyonWindEl = document.getElementById('city-canyon-wind');
  if (canyonWindEl) canyonWindEl.innerText = `Freier Wind: ${windSpd} km/h`;

  const ventStatusEl = document.getElementById('city-ventilation-status');
  if (ventStatusEl) {
    ventStatusEl.innerText = windSpd < 6 ? 'Gering (Windstille im Kessel)' : (windSpd < 18 ? 'Gute Frischluftzufuhr' : 'Starke Durchlüftung');
  }

  // 8. Reale Luftqualität & Schadstoffdaten aus CAMS
  const aqiHero = document.getElementById('city-aqi-hero');
  const aqiSub = document.getElementById('city-aqi-sub');
  const pm25El = document.getElementById('city-pm25-val');
  const ozoneEl = document.getElementById('city-ozone-val');

  if (aqi && aqi.aqi) {
    if (aqiHero) aqiHero.innerText = `AQI ${aqi.aqi.index ?? '–'}`;
    if (aqiSub) aqiSub.innerText = `${aqi.aqi.category || 'Gut'} • CAMS / EEA`;
    if (pm25El) pm25El.innerText = `${Math.round(aqi.pollutants?.pm25 ?? 0)} µg/m³`;
    if (ozoneEl) ozoneEl.innerText = `${Math.round(aqi.pollutants?.ozone ?? 0)} µg/m³`;
  } else {
    if (aqiHero) aqiHero.innerText = 'AQI –';
    if (aqiSub) aqiSub.innerText = 'CAMS-Daten werden geladen…';
    if (pm25El) pm25El.innerText = '– µg/m³';
    if (ozoneEl) ozoneEl.innerText = '– µg/m³';
  }

  // 9. 24h Stadtklima- & Hitzeverlauf Timeline
  renderCityTimeline(hourly, uhiDelta);

  // 10. Urbane Biometeorologie & Sport-Empfehlung
  renderCityBiomet(urbanTemp, tMinTonight, aqi, windSpd);
}

function renderCityTimeline(hourly, uhiDelta) {
  const container = document.getElementById('city-timeline-list');
  if (!container || !hourly || !hourly.time || hourly.time.length === 0) return;

  const fragment = document.createDocumentFragment();
  const startIdx = getClosestHourlyIndex(hourly);
  const endIdx = Math.min(hourly.time.length, startIdx + 24);

  for (let i = startIdx; i < endIdx; i++) {
    const dt = new Date(hourly.time[i]);
    const hourNum = isNaN(dt.getTime()) ? (i % 24) : dt.getHours();
    const timeStr = isNaN(dt.getTime())
      ? `${String(hourNum).padStart(2, '0')}:00`
      : dt.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    const rawT = hourly.temperature_2m && hourly.temperature_2m[i] !== undefined ? hourly.temperature_2m[i] : 15;
    const isDayTime = (hourly.is_day && hourly.is_day[i] !== undefined)
      ? hourly.is_day[i] === 1
      : (hourNum >= 7 && hourNum <= 20);
    const itemUhi = isDayTime ? uhiDelta * 0.8 : uhiDelta * 1.2;
    const cityT = Math.round(rawT + itemUhi);

    let statusTag = 'Angenehm';
    let statusClass = 'text-green';
    if (cityT >= 30) {
      statusTag = 'Hitzestau';
      statusClass = 'text-accent';
    } else if (cityT >= 25) {
      statusTag = 'Warm';
      statusClass = 'text-orange';
    } else if (cityT < 15 && !isDayTime) {
      statusTag = 'Lüftungsfenster';
      statusClass = 'text-cyan';
    }

    const item = document.createElement('div');
    item.className = 'city-timeline-item';
    item.innerHTML = `
      <span class="cti-time">${timeStr}</span>
      <span class="cti-icon">${isDayTime ? (cityT >= 26 ? '☀️' : '⛅') : '🌙'}</span>
      <strong class="cti-temp">${formatTemp(rawT + itemUhi, { unit: state.unit, withUnit: false })}</strong>
      <small class="cti-uhi">${formatTempDelta(itemUhi, { decimals: 1, unit: state.unit, withUnit: false, signed: true })} UHI</small>
      <span class="cti-status ${statusClass}">${statusTag}</span>
    `;
    fragment.appendChild(item);
  }

  container.replaceChildren(fragment);
}

function renderCityBiomet(urbanTemp, tMinTonight, aqi, windSpd) {
  const tagEl = document.getElementById('city-sport-tag');
  const iconEl = document.getElementById('city-biomet-icon');
  const titleEl = document.getElementById('city-biomet-title');
  const descEl = document.getElementById('city-biomet-desc');
  const tagsRow = document.getElementById('city-biomet-tags');

  let tag = 'Optimale Bedingungen';
  let icon = '🌳';
  let title = 'Ideale Verhältnisse für Outdoor-Aktivitäten';
  let desc = 'Keine thermische Belastung im Stadtgebiet. Perfekte Bedingungen für Sport im Freien, Spaziergänge in Parks und Außengastronomie.';
  let pills = ['🌿 Reines Stadtklima', '🏃 Beliebiges Sportfenster'];

  if (urbanTemp >= 28) {
    tag = 'Hitzebelastung';
    icon = '⚠️';
    title = 'Thermischer Stress im Stadtkern';
    desc = 'Starke Aufheizung von Asphalt und Beton. Sportliche Aktivitäten in die kühlen Morgenstunden (vor 09:30 Uhr) oder schattige Parkanlagen verlegen.';
    pills = ['🧴 Sonnenschutz zwingend', '🏃 Sportempfehlung: Vor 09:30 Uhr', '💧 Erhöhte Trinkmenge'];
  } else if (tMinTonight >= 20) {
    tag = 'Tropennacht';
    icon = '🌙';
    title = 'Tropennacht: Geringe Erholung im Schlaf';
    desc = 'Die Nachttemperaturen sinken nicht unter 20°C. Nutze die frühesten Morgenstunden zum Querlüften der Wohnräume.';
    pills = ['🪟 Querlüften ab 04:00 Uhr', '🌙 Schlafkomfort beachten'];
  } else if (urbanTemp < 6) {
    tag = 'Kühles Stadtklima';
    icon = '🧤';
    title = 'Frische Stadtatmosphäre';
    desc = 'Windchill-Effekt in Straßenschluchten spürbar. Warme, winddichte Kleidung beim Radpendeln und Gehen empfohlen.';
    pills = ['🧣 Winddichte Kleidung', '🚴 Radpendeln: Handschuhe ratsam'];
  }

  if (state.pollenEnabled !== false && aqi && aqi.pollen && aqi.pollen.enabled !== false) {
    const srcItems = (aqi.pollen.selectedItems && aqi.pollen.selectedItems.length > 0)
      ? aqi.pollen.selectedItems
      : aqi.pollen.items;
    if (srcItems && srcItems.length > 0) {
      const top = srcItems[0];
      const peakStr = aqi.pollen.peakWindow ? ` (Peak ${aqi.pollen.peakWindow})` : '';
      pills.push(`🌿 ${top.name}: ${top.label}${peakStr}`);
      if (state.currentLocation?.isMountain && aqi.pollen.altitudeReliefPct >= 20) {
        pills.push(`🏔️ Pollen-Flucht: ~${aqi.pollen.altitudeReliefPct}% weniger als Tal`);
      }
    } else {
      pills.push('🌿 Kein relevanter Pollenflug');
    }
  }

  if (tagEl) tagEl.innerText = tag;
  if (iconEl) iconEl.innerText = icon;
  if (titleEl) titleEl.innerText = title;
  if (descEl) descEl.innerText = desc;
  if (tagsRow) {
    tagsRow.textContent = '';
    pills.forEach(p => {
      const span = document.createElement('span');
      span.className = 'cbb-pill';
      span.textContent = String(p ?? '');
      tagsRow.appendChild(span);
    });
  }
}

export function getSelectedWallLabel() {
  if (state.activeAspect.azimuth === 0) return 'Südwand (45°)';
  if (state.activeAspect.azimuth === 180) return 'Nordwand (75°)';
  if (state.activeAspect.azimuth === -90) return 'Ostwand (50°)';
  if (state.activeAspect.azimuth === 90) return 'Westwand (50°)';
  return 'Benutzerdefinierte Wand';
}

export function setupWallSelector() {
  const pills = document.querySelectorAll('.aspect-pill');
  pills.forEach(pill => {
    pill.addEventListener('click', () => {
      pills.forEach(p => p.classList.remove('active'));
      pill.classList.add('active');

      if (pill.dataset.auto) {
        state.activeAspect.isAuto = true;
      } else {
        state.activeAspect.isAuto = false;
        state.activeAspect.tilt = parseFloat(pill.dataset.tilt);
        state.activeAspect.azimuth = parseFloat(pill.dataset.azimuth);
      }

      loadLocation(state.currentLocation);
    });
  });
}

// =============================================================================
// VERTIKALES HÖHENPROFIL (TAL VS. BERG: 4 HÖHENSTUFEN + SMARTE ZEITSTEUERUNG)
// =============================================================================

/**
 * Stellt sicher, dass das Höhenprofil immer bei der aktuellen Stunde beginnt
 * (schützt auch bei veraltetem Cache oder ungefilterten API-Rohdaten)
 */
export function getAlignedAltitudeProfiles() {
  if (!state.microData || !state.microData.altitudeProfile || !Array.isArray(state.microData.altitudeProfile)) {
    return [];
  }
  const profiles = state.microData.altitudeProfile;
  if (profiles.length === 0) return [];

  const nowMs = Date.now();
  let bestIdx = 0;
  let minDiff = Infinity;
  for (let i = 0; i < profiles.length; i++) {
    if (profiles[i]?.time) {
      const diff = Math.abs(new Date(profiles[i].time).getTime() - nowMs);
      if (diff < minDiff) {
        minDiff = diff;
        bestIdx = i;
      }
    }
  }

  if (bestIdx > 0) {
    return profiles.slice(bestIdx);
  }

  return profiles;
}

export function renderAltitudeChart() {
  const container = document.getElementById('altitude-levels-container');
  if (!container || !state.microData) return;

  const profiles = getAlignedAltitudeProfiles();
  if (!profiles || profiles.length === 0) return;

  const currentProfile = profiles[state.selectedAltitudeHour] || profiles[0];

  container.innerHTML = '';

  currentProfile.levels.forEach(level => {
    const card = document.createElement('div');
    const isFreezing = !level.isAboveFreezing;
    card.className = `altitude-tier-card ${isFreezing ? 'tier-freezing' : 'tier-thawing'}`;

    const t = Math.round(convertTemp(level.temp));
    const tFormatted = t > 0 ? `+${t}°` : `${t}°`;

    const feltT = Math.round(convertTemp(level.feltTemp));
    const feltFormatted = feltT > 0 ? `+${feltT}°` : `${feltT}°`;

    // Harmonische Temperatur-Farben
    let tempColor = '#30d158'; // Grün (angenehm / mild)
    if (level.temp < -5) tempColor = '#5ac8fa'; // Tiefkaltes Eisblau
    else if (level.temp < 0) tempColor = '#64d2ff'; // Frostiges Cyan
    else if (level.temp > 20) tempColor = '#ff453a'; // Sehr warm
    else if (level.temp > 14) tempColor = '#ff9f0a'; // Warm / Sommerlich

    let feltColor = '#30d158';
    if (level.feltTemp < -5) feltColor = '#5ac8fa';
    else if (level.feltTemp < 0) feltColor = '#64d2ff';
    else if (level.feltTemp > 20) feltColor = '#ff453a';
    else if (level.feltTemp > 14) feltColor = '#ff9f0a';

    // 0°C-Niveau Distanz
    let freezingDiffText = '';
    let freezingDiffClass = '';
    if (level.freezingDiff > 0) {
      freezingDiffText = `+${level.freezingDiff.toLocaleString('de-DE')} m über 0°C`;
      freezingDiffClass = 'f-above-frost';
    } else if (level.freezingDiff < 0) {
      freezingDiffText = `${Math.abs(level.freezingDiff).toLocaleString('de-DE')} m unter 0°C`;
      freezingDiffClass = 'f-below-frost';
    } else {
      freezingDiffText = 'Exakt an der 0°C-Grenze';
      freezingDiffClass = 'f-exact-frost';
    }

    const precipIcon = level.precipIcon || (level.precipType === 'Schnee' ? '❄️' : level.precipType === 'Schneeregen' ? '🌨️' : level.isAboveFreezing ? '💧' : '❄️');
    const precipType = level.precipType || (level.isAboveFreezing ? 'Regen' : 'Schnee');
    const precipClass = level.precipType === 'Schnee'
      ? 'precip-snow'
      : level.precipType === 'Schneeregen'
      ? 'precip-sleet'
      : level.isAboveFreezing
      ? 'precip-rain'
      : 'precip-snow';

    card.innerHTML = `
      <!-- 1. KOMPAKTER HAUPTRIEGEL (SOFORT SICHTBAR) -->
      <div class="tier-compact-bar">
        <div class="tcb-identity">
          <span class="tier-icon-box">${level.icon}</span>
          <div class="tier-title-wrap">
            <span class="tier-name">${escapeHtml(level.name)}</span>
            <span class="tier-elevation-badge">${level.z.toLocaleString('de-DE')} m</span>
          </div>
        </div>

        <div class="tcb-metrics">
          <div class="tcb-temp-block" style="color: ${tempColor}">
            <strong class="tcb-main-t">${tFormatted}</strong>
            <span class="tcb-felt-t" style="color: ${feltColor}">(${feltFormatted})</span>
          </div>

          <div class="tcb-condition">
            <span class="p-icon">${escapeHtml(precipIcon)}</span>
            <span class="p-text">${escapeHtml(precipType)}</span>
          </div>

          <div class="tcb-wind">
            <span class="tw-icon">💨</span>
            <span class="tw-val">${level.wind} <small>km/h</small></span>
          </div>

          <span class="tcb-chevron" title="Details aufklappen">▾</span>
        </div>
      </div>

      <!-- 2. BEI BEDARF AUSKLAPPBARE HINTERGRUND-INFOS -->
      <div class="tier-drawer">
        <div class="tier-drawer-grid">
          <div class="td-item">
            <span class="td-label">Luftdruck</span>
            <strong class="td-val">${level.pressureHpa || Math.round(1013 * Math.exp(-level.z/8000))} hPa</strong>
          </div>
          <div class="td-item">
            <span class="td-label">Schicht-Zustand</span>
            <strong class="td-val tier-zone-pill ${level.isAboveFreezing ? 'zone-thaw' : 'zone-frost'}">
              ${level.isAboveFreezing ? 'Tauwetterbereich' : 'Frostgrenze'}
            </strong>
          </div>
          <div class="td-item">
            <span class="td-label">0°C-Niveau Distanz</span>
            <strong class="td-val ${freezingDiffClass}">${freezingDiffText}</strong>
          </div>
          <div class="td-item">
            <span class="td-label">Spitzenböen / Föhn</span>
            <strong class="td-val">
              ${level.gusts || Math.round(level.wind * 1.35)} km/h
              ${level.foehnActive ? '• 💨 Föhn' : ''}
              ${level.windNote ? '• ' + escapeHtml(level.windNote) : ''}
            </strong>
          </div>
        </div>
      </div>
    `;

    card.addEventListener('click', () => {
      card.classList.toggle('is-expanded');
    });

    container.appendChild(card);
  });
}

/**
 * Globaler Helfer zum sofortigen Laden bekannter Berggipfel
 */
window.loadNamedMountain = function(name) {
  const mountainPresets = {
    'zugspitze': { name: 'Zugspitze', lat: 47.4212, lon: 10.9864, elevation: 2962, country: 'Deutschland', isMountain: true },
    'matterhorn': { name: 'Matterhorn', lat: 45.9764, lon: 7.6586, elevation: 4478, country: 'Schweiz', isMountain: true },
    'mont blanc': { name: 'Mont Blanc', lat: 45.8326, lon: 6.8652, elevation: 4808, country: 'Frankreich', isMountain: true },
    'großglockner': { name: 'Großglockner', lat: 47.0742, lon: 12.6947, elevation: 3798, country: 'Österreich', isMountain: true },
    'grossglockner': { name: 'Großglockner', lat: 47.0742, lon: 12.6947, elevation: 3798, country: 'Österreich', isMountain: true },
    'nebelhorn': { name: 'Nebelhorn', lat: 47.4219, lon: 10.3444, elevation: 2224, country: 'Deutschland', isMountain: true },
    'gruenten': { name: 'Grünten', lat: 47.5458, lon: 10.3168, elevation: 1738, country: 'Deutschland', isMountain: true }
  };
  const key = (name || '').toLowerCase().trim();
  const target = mountainPresets[key] || state.favorites.find(f => f.name.toLowerCase().includes(key));
  if (target) {
    loadLocation(target);
    switchTab('tab-mountain');
  }
};

/**
 * Initialisiert Event-Listener für Berggipfel-Presets und Bergmodus-Umschaltung
 */
export function setupMountainControls() {
  // Schnellwahl-Buttons für Gipfel aus dem City-Banner
  document.querySelectorAll('.cms-btn[data-mountain]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mName = btn.dataset.mountain;
      window.loadNamedMountain(mName);
    });
  });

  const toggleBtn = document.getElementById('cms-btn-toggle-mountain');
  if (toggleBtn) {
    toggleBtn.addEventListener('click', () => {
      state.currentLocation.isMountain = true;
      loadLocation(state.currentLocation);
      switchTab('tab-mountain');
    });
  }
}

// 24h Interaktiver Mini-Stundenstreifen mit realer fortlaufender Uhrzeit und (+1h) darunter
export function renderAltitudeHoursScroller() {
  const scroller = document.getElementById('profile-hours-scroller');
  if (!scroller || !state.microData) return;

  const profiles = getAlignedAltitudeProfiles();
  if (!profiles || profiles.length === 0) return;

  const hRaw = state.weatherData ? state.weatherData.hourly : null;
  scroller.innerHTML = '';

  profiles.forEach((p, idx) => {
    const pill = document.createElement('button');
    pill.className = `profile-hour-pill ${idx === state.selectedAltitudeHour ? 'active' : ''} ${idx === 0 ? 'is-now' : ''}`;
    pill.type = 'button';
    pill.dataset.hour = idx;

    const timeDate = new Date(p.time);
    const hourNum = timeDate.getHours();
    const timeStr = `${String(hourNum).padStart(2, '0')}:00`;
    const offsetStr = idx === 0 ? '(Jetzt)' : `(+${idx}h)`;

    // Wetter-Icon für die jeweilige Stunde (präzise WMO / Day / Night Zuordnung)
    let icon = '⛅';
    const rawIdx = p.rawIndex !== undefined ? p.rawIndex : idx;
    const code = (p.weatherCode !== null && p.weatherCode !== undefined) ? p.weatherCode : (hRaw?.weather_code?.[rawIdx] ?? 0);
    const codeInfo = WMO_CODES[code];
    if (codeInfo) {
      const isDay = p.isDay !== undefined ? p.isDay : (hourNum >= 6 && hourNum <= 20);
      icon = isDay ? codeInfo.icon : (codeInfo.iconNight || codeInfo.icon);
    }

    // Gipfeltemperatur für diese Stunde
    const summitLevel = p.levels.find(l => l.name.includes('Gipfel')) || p.levels[p.levels.length - 2] || p.levels[0];
    const peakT = Math.round(convertTemp(summitLevel.temp));
    const peakFormatted = peakT > 0 ? `+${peakT}°` : `${peakT}°`;

    pill.innerHTML = `
      <span class="php-time">${timeStr}</span>
      <span class="php-offset">${offsetStr}</span>
      <span class="php-icon">${icon}</span>
      <span class="php-peak-temp">${peakFormatted}</span>
    `;

    pill.title = idx === 0 ? `Jetzt (${timeStr} Uhr)` : (idx === 24 ? `Morgen (${timeStr} Uhr)` : `+${idx} Std. (${timeStr} Uhr)`);

    pill.addEventListener('click', () => {
      selectAltitudeHour(idx, true);
    });

    scroller.appendChild(pill);
  });
}

// Zentrale Stundenauswahl-Funktion
export function selectAltitudeHour(hourIndex, shouldScroll = true) {
  if (!state.microData) return;
  const profiles = getAlignedAltitudeProfiles();
  if (!profiles || profiles.length === 0) return;

  const maxHour = Math.max(0, profiles.length - 1);

  // Clampen zwischen 0 und maxHour
  state.selectedAltitudeHour = Math.max(0, Math.min(maxHour, hourIndex));
  const h = state.selectedAltitudeHour;

  // 1. Badge & Stepper Buttons aktualisieren
  const timeLabel = document.getElementById('profile-time-label');
  const prevBtn = document.getElementById('time-step-prev');
  const nextBtn = document.getElementById('time-step-next');

  if (prevBtn) prevBtn.disabled = (h <= 0);
  if (nextBtn) nextBtn.disabled = (h >= maxHour);

  const curProfile = profiles[h] || profiles[0];
  if (curProfile && curProfile.time) {
    const t = new Date(curProfile.time);
    const timeStr = `${String(t.getHours()).padStart(2, '0')}:00 Uhr`;
    if (timeLabel) {
      if (h === 0) {
        timeLabel.innerText = `Jetzt (${timeStr})`;
      } else if (h === 24 || (h >= 23 && h === maxHour)) {
        timeLabel.innerText = `Morgen (${timeStr})`;
      } else {
        timeLabel.innerText = `+${h} Std. (${timeStr})`;
      }
    }
  } else if (timeLabel) {
    timeLabel.innerText = h === 0 ? 'Jetzt' : (h === 24 ? 'Morgen' : `+${h} Stunden`);
  }

  // 2. Schnellauswahl-Pills synchronisieren
  const quickPills = document.querySelectorAll('#profile-quick-times-bar .quick-time-pill');
  quickPills.forEach(pill => {
    const pillHour = parseInt(pill.dataset.hour);
    const isMatch = (pillHour === h) || (pillHour >= 23 && h >= 23 && (pillHour === 23 || pillHour === 24) && (h === 24 || h === maxHour));
    if (isMatch) {
      pill.classList.add('active');
    } else {
      pill.classList.remove('active');
    }
  });

  // 3. Stundenscroller synchronisieren & ins Sichtfeld scrollen
  const hourPills = document.querySelectorAll('#profile-hours-scroller .profile-hour-pill');
  hourPills.forEach(pill => {
    const pillHour = parseInt(pill.dataset.hour);
    if (pillHour === h) {
      pill.classList.add('active');
      if (shouldScroll) {
        const scroller = pill.parentElement;
        if (scroller) {
          const targetLeft = pill.offsetLeft - (scroller.clientWidth / 2) + (pill.offsetWidth / 2);
          scroller.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
        }
      }
    } else {
      pill.classList.remove('active');
    }
  });

  // 4. Höhenstufen-Karten rendern
  renderAltitudeChart();
}

// Event-Listener für Schnellauswahl & 24h-Stundenleiste
export function setupAltitudeTimeControls() {
  // Quick Preset Bar Delegierung
  const quickBar = document.getElementById('profile-quick-times-bar');
  if (quickBar) {
    quickBar.addEventListener('click', (e) => {
      const pill = e.target.closest('.quick-time-pill');
      if (!pill) return;
      let targetHour = parseInt(pill.dataset.hour);
      if (!isNaN(targetHour)) {
        if (state.microData && state.microData.altitudeProfile) {
          const maxH = state.microData.altitudeProfile.length - 1;
          if (targetHour >= 23 && targetHour > maxH) targetHour = maxH;
        }
        selectAltitudeHour(targetHour, true);
      }
    });
  }

  // Toggle button für ausklappbare 24h-Stundendetails
  const expandBtn = document.getElementById('hourly-expand-btn');
  const scrollerWrap = document.getElementById('profile-hours-scroller-wrap');
  if (expandBtn && scrollerWrap) {
    expandBtn.addEventListener('click', () => {
      const isVisible = scrollerWrap.style.display !== 'none';
      scrollerWrap.style.display = isVisible ? 'none' : 'block';
      expandBtn.classList.toggle('active', !isVisible);
      const arrow = expandBtn.querySelector('.heb-arrow');
      if (arrow) arrow.innerText = !isVisible ? '▴' : '▾';
    });
  }
}

// Alias für Abwärtskompatibilität
export function setupAltitudeSlider() {
  setupAltitudeTimeControls();
}

export function updateAltitudeSliderLabel() {
  selectAltitudeHour(state.selectedAltitudeHour, false);
}

// Dynamische automatische Anpassung an die Jetzt-Zeit (fortlaufend in die Zukunft)
if (typeof window !== 'undefined') {
  let lastCheckedHour = new Date().getHours();
  let lastCheckedDayKey = getLocalDateKey(new Date());
  const refreshTab2OnTimeChange = () => {
    if (state.activeTab !== 'tab-mountain' || (typeof document !== 'undefined' && document.hidden)) return;
    const now = new Date();
    const curH = now.getHours();
    const curDayKey = getLocalDateKey(now);
    if (curH !== lastCheckedHour || curDayKey !== lastCheckedDayKey) {
      lastCheckedHour = curH;
      lastCheckedDayKey = curDayKey;
      if (state.currentLocation?.isMountain && state.microData) {
        renderAltitudeHoursScroller();
        selectAltitudeHour(state.selectedAltitudeHour || 0, false);
      } else if (!state.currentLocation?.isMountain && state.weatherData) {
        renderCityPanel();
      }
    }
  };
  setInterval(refreshTab2OnTimeChange, 30000);
  window.addEventListener('focus', refreshTab2OnTimeChange);
}

