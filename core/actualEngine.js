/**
 * BEST WEATHER — A.C.T.U.A.L. Engine (Core Intelligence & Forecast Verification)
 * Analyzes Forecast (Soll) vs. Ground Truth (Ist), computes dynamic Bayesian Model
 * Weights (BMA), applies Kalman-decay bias corrections, and detects alpine microclimate
 * discrepancies (Inversions, Föhn, orographic wind compression).
 */

import { VerificationStore } from './verificationStore.js';
import { WMO_CODES } from './constants.js';
import { closestTimeIndex } from './timeUtils.js';

export const ActualEngine = {
  /**
   * Relaxationszeit für die Kalman-Bias-Abklingfunktion (in Stunden)
   * Alpine Täler & Grate haben typischerweise eine thermische Persistenz von 3.5 bis 5 Stunden.
   */
  TAU_HOURS: 4.0,

  /**
   * Führt den kompletten Ground-Truth-Abgleich und die Vorhersage-Kalibrierung durch.
   */
  processVerificationAndCalibration({
    lat,
    lon,
    elevation,
    isMountain,
    weatherRaw,
    stationData,
    multiModel,
    modelHistory,
    biasCorrection = null
  }) {
    if (!weatherRaw || !weatherRaw.current || !weatherRaw.hourly) {
      return null;
    }

    const cur = weatherRaw.current;
    const h = weatherRaw.hourly;
    const nowMs = Date.now();
    const utcOffsetSec = Number.isFinite(weatherRaw.utc_offset_seconds) ? weatherRaw.utc_offset_seconds : null;

    // 1. Speichere die aktuelle Vorhersage (Soll) in den Verifikations-Speicher
    try {
      VerificationStore.saveForecastSnapshots(lat, lon, elevation, h, multiModel, utcOffsetSec);
    } catch (e) {
      console.warn('Forecast snapshot save failed:', e);
    }

    // 2. Extrahiere oder bilde die beste reale Bodenmessung (Ist)
    const groundTruth = this.extractGroundTruthObservation(lat, lon, elevation, stationData, weatherRaw, modelHistory, biasCorrection);
    if (groundTruth && !groundTruth.isSyntheticGroundTruth) {
      try {
        VerificationStore.saveActualObservation(lat, lon, groundTruth);
      } catch (e) {
        console.warn('Actual observation save failed:', e);
      }
    }

    // 3. Hole die Aligned-History der letzten 24 Stunden (Soll vs. Ist)
    const history24h = VerificationStore.getAlignedVerificationHistory(lat, lon, 24);

    // 4. Berechne Modellfehler, Treffsicherheit (Scorecard) und Bayesianische Gewichte unter Berücksichtigung der Wetterlage
    const modelEvaluation = this.evaluateModelsPerformance(history24h, multiModel, weatherRaw);

    // 5. Ermittle die aktuellen Live-Abweichungen (Ist vs. Modell)
    const liveDelta = this.computeLiveDelta(cur, groundTruth);

    // 6. Berechne Kalman-Bias-Korrektur für die nächsten 12 Stunden
    // Wenn MicroEngine bereits die ersten 3h stations-/inversionsbereinigt hat, dort keine Doppel-Korrektur durchführen
    const stationAlreadyApplied = Boolean(biasCorrection?.stationApplied);
    const kalmanDecay = this.computeKalmanDecay(liveDelta.tempDelta, liveDelta.windDelta, 12);

    // 7. Wende die adaptive Kalman-Korrektur auf die stündliche Vorhersagekurve an
    this.applyKalmanToHourlyForecast(h, kalmanDecay, nowMs, {
      minHourOffset: stationAlreadyApplied ? 3 : 0,
      utcOffsetSeconds: utcOffsetSec
    });

    // 8. Alpine Phänomenerkennung (Inversionen, Föhn-Diskrepanzen, Niederschlags-Phasenshift)
    const orographicInsights = this.detectAlpineDiscrepancies(elevation, isMountain, stationData, liveDelta, cur);

    // 9. Prüfe auf aktives Nutzer-Feedback ("Crowd Ground Truth")
    const userReport = VerificationStore.getRecentUserGroundTruth(lat, lon, 180);
    if (userReport) {
      this.applyUserGroundTruthAdjustment(cur, h, userReport, utcOffsetSec);
    }

    const hasRealStation = Boolean(groundTruth && !groundTruth.isSyntheticGroundTruth && !groundTruth.isSynthetic);
    const payload = {
      timestamp: new Date().toISOString(),
      locationKey: VerificationStore.getLocationKey(lat, lon),
      verified: hasRealStation,
      groundTruthStation: groundTruth ? {
        name: groundTruth.stationName,
        network: groundTruth.network,
        distanceKm: groundTruth.distanceKm,
        elevation: groundTruth.stationElevation,
        elevationDiff: groundTruth.stationElevation ? Math.round(elevation - groundTruth.stationElevation) : 0,
        recordedAtStr: groundTruth.timestamp ? new Date(groundTruth.timestamp).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : 'Live',
        isSynthetic: Boolean(groundTruth.isSyntheticGroundTruth)
      } : null,
      liveDelta,
      modelEvaluation,
      kalmanDecay,
      orographicInsights,
      history24h,
      userReport
    };

    return payload;
  },

  /**
   * Extrahiert oder synthese-validiert die tatsächliche Bodenmessung
   */
  extractGroundTruthObservation(lat, lon, elevation, stationData, weatherRaw, modelHistory, biasCorrection = null) {
    if (stationData && stationData.current && typeof stationData.current.temperature === 'number') {
      const src = stationData.source || {};
      const distKm = src.distance ? Math.round((src.distance / 1000) * 10) / 10 : 5.0;
      const isSyn = Boolean(stationData.isSynthetic || src.isSynthetic);
      const stElev = Number.isFinite(Number(src.height)) ? Number(src.height)
        : (Number.isFinite(Number(stationData.elevation)) ? Number(stationData.elevation) : Math.round(elevation));
      const rawStTemp = stationData.current.temperature;
      // Höhenangleichung falls Station und Zielpunkt differieren und keine Entkopplung aktiv ist
      const dz = elevation - stElev;
      const elevAdjustedTemp = (biasCorrection && biasCorrection.stationApplied && typeof weatherRaw?.current?.temperature_2m === 'number')
        ? rawStTemp - (dz / 100) * 0.65
        : rawStTemp;
      return {
        timestamp: stationData.current.timestamp || new Date().toISOString(),
        source: isSyn ? 'NWP-Referenzstation (Modell)' : 'Offizielle Messstation',
        network: stationData.network || src.network || 'DWD / GeoSphere Austria',
        stationName: src.station_name || stationData.station_name || 'Bodenstation',
        stationElevation: stElev,
        distanceKm: distKm,
        isSynthetic: isSyn,
        isSyntheticGroundTruth: isSyn,
        temp: Math.round(elevAdjustedTemp * 10) / 10,
        apparentTemp: stationData.current.apparent_temperature || Math.round(elevAdjustedTemp * 10) / 10,
        windSpeed: stationData.current.wind_speed_10m ?? stationData.current.wind_speed_10 ?? stationData.current.wind_speed ?? 0,
        windGusts: stationData.current.wind_gusts_10m ?? stationData.current.wind_gust_speed_10 ?? ((stationData.current.wind_speed_10m ?? stationData.current.wind_speed_10) ? Math.round((stationData.current.wind_speed_10m ?? stationData.current.wind_speed_10) * 1.35) : 0),
        precip: stationData.current.precipitation_60 ?? 0,
        weatherCode: stationData.current.weather_code || 0,
        pressureHpa: stationData.current.surface_pressure || null
      };
    }

    // Fallback: Wenn keine direkte Bodenstation erreichbar ist, ehrlich als Modell-/Nowcast-Konsens kennzeichnen
    if (weatherRaw && weatherRaw.current && typeof weatherRaw.current.temperature_2m === 'number') {
      return {
        timestamp: weatherRaw.current.time || new Date().toISOString(),
        source: 'Modell- & Nowcast-Konsens (keine Bodenstation in Reichweite)',
        network: 'DWD / ECMWF IFS-Analysis',
        stationName: 'Nowcast-Konsens (ohne Station)',
        stationElevation: Math.round(elevation),
        distanceKm: 0.0,
        isSyntheticGroundTruth: true,
        temp: weatherRaw.current.temperature_2m,
        apparentTemp: weatherRaw.current.apparent_temperature || weatherRaw.current.temperature_2m,
        windSpeed: weatherRaw.current.wind_speed_10m || 0,
        windGusts: weatherRaw.current.wind_gusts_10m || 0,
        precip: weatherRaw.current.precipitation || 0,
        weatherCode: weatherRaw.current.weather_code || 0,
        pressureHpa: weatherRaw.current.surface_pressure || null
      };
    }

    return null;
  },

  /**
   * Berechnet die Live-Abweichung zwischen Messung und Prognose
   */
  computeLiveDelta(forecastCurrent, actualObservation) {
    if (!forecastCurrent || !actualObservation) {
      return {
        hasData: false,
        tempDelta: 0,
        windDelta: 0,
        precipDelta: 0,
        actualTemp: null,
        forecastTemp: null,
        summaryText: 'Kein Stationsabgleich verfügbar'
      };
    }

    const actualT = actualObservation.temp;
    const forecastT = forecastCurrent.temperature_2m;
    const tempDelta = Math.round((actualT - forecastT) * 10) / 10;

    const actualW = actualObservation.windSpeed || 0;
    const forecastW = forecastCurrent.wind_speed_10m || 0;
    const windDelta = Math.round(actualW - forecastW);

    const actualP = actualObservation.precip || 0;
    const forecastP = forecastCurrent.precipitation || 0;
    const precipDelta = Math.round((actualP - forecastP) * 10) / 10;

    let summaryText = 'Prognose stimmt gut mit Messung überein';
    let statusClass = 'status-match';

    if (Math.abs(tempDelta) >= 2.0) {
      summaryText = tempDelta > 0
        ? `Real spürbar wärmer (+${tempDelta}°C) als im Modell berechnet`
        : `Real spürbar kälter (${tempDelta}°C) als im Modell berechnet`;
      statusClass = 'status-mismatch-high';
    } else if (Math.abs(tempDelta) >= 0.8) {
      summaryText = tempDelta > 0
        ? `Leicht wärmer (+${tempDelta}°C) als prognostiziert`
        : `Leicht kühler (${tempDelta}°C) als prognostiziert`;
      statusClass = 'status-mismatch-mild';
    } else if (Math.abs(windDelta) >= 15) {
      summaryText = windDelta > 0
        ? `Wind vor Ort ${windDelta} km/h stärker als im Modell`
        : `Wind vor Ort ruhiger als prognostiziert`;
      statusClass = 'status-mismatch-mild';
    }

    return {
      hasData: true,
      actualTemp: actualT,
      forecastTemp: forecastT,
      actualWind: actualW,
      forecastWind: forecastW,
      actualPrecip: actualP,
      forecastPrecip: forecastP,
      actualCode: actualObservation.weatherCode,
      forecastCode: forecastCurrent.weather_code,
      tempDelta,
      windDelta,
      precipDelta,
      isWarmer: tempDelta > 0,
      isWindier: windDelta > 0,
      summaryText,
      statusClass
    };
  },

  /**
   * Klassifiziert die atmosphärische Wetterlage (Konvektion, Großfront, Hochdruck/Inversion)
   * zur adaptiven Modellgewichtung (Convective vs. Synoptic Blending)
   */
  detectSynopticRegime(weatherRaw, multiModel) {
    if (!weatherRaw || !weatherRaw.hourly) {
      return {
        id: 'standard',
        name: 'Standard-Wetterlage',
        badge: '⚖️ BMA-Balanciert',
        icon: '📊',
        multipliers: { icon_d2: 1.0, arome: 1.0, icon_eu: 1.0, ecmwf: 1.0, gfs: 1.0 }
      };
    }
    const h = weatherRaw.hourly;
    const cur = weatherRaw.current || {};

    const maxCape = Array.isArray(h.cape) ? Math.max(...h.cape.slice(0, 24).filter(v => typeof v === 'number')) : 0;
    const hasConvectiveCode = (cur.weather_code >= 80 && cur.weather_code <= 82) || 
                              (cur.weather_code >= 95 && cur.weather_code <= 99) ||
                              (Array.isArray(h.weather_code) && h.weather_code.slice(0, 12).some(c => (c >= 80 && c <= 82) || (c >= 95 && c <= 99)));
    if (maxCape >= 350 || hasConvectiveCode) {
      return {
        id: 'convective',
        name: 'Gewitter- & Konvektionslage (hohes CAPE)',
        badge: '⚡ ICON-D2 & AROME priorisiert (2.2km / 1.3km)',
        icon: '⚡',
        multipliers: { icon_d2: 1.45, arome: 1.45, icon_eu: 1.15, ecmwf: 0.75, gfs: 0.55 }
      };
    }

    const isFrontalRain = (cur.weather_code >= 61 && cur.weather_code <= 75) ||
                          (Array.isArray(h.precipitation) && h.precipitation.slice(0, 12).filter(p => p > 0.5).length >= 5);
    if (isFrontalRain && maxCape < 150) {
      return {
        id: 'synoptic_frontal',
        name: 'Großräumige Fronten- & Niederschlagsdynamik',
        badge: '🌐 ECMWF IFS priorisiert (Global 9km)',
        icon: '🌧️',
        multipliers: { ecmwf: 1.40, icon_eu: 1.20, icon_d2: 0.95, arome: 0.95, gfs: 0.80 }
      };
    }

    const isHighPressure = (cur.surface_pressure && cur.surface_pressure >= 1018) || (cur.pressure_msl && cur.pressure_msl >= 1020);
    const isCalm = cur.wind_speed_10m !== undefined && cur.wind_speed_10m <= 15;
    if (isHighPressure && isCalm) {
      return {
        id: 'inversion_high',
        name: 'Stabile Hochdrucklage / Grenzschicht-Inversion',
        badge: '🏔️ Lokale Kaltluft- & Hangmodelle priorisiert',
        icon: '🌫️',
        multipliers: { icon_d2: 1.35, arome: 1.25, icon_eu: 1.15, ecmwf: 1.05, gfs: 0.70 }
      };
    }

    return {
      id: 'standard',
      name: 'Ausgeglichene synoptische Lage',
      badge: '⚖️ BMA-Balanciert',
      icon: '📊',
      multipliers: { icon_d2: 1.10, arome: 1.05, icon_eu: 1.10, ecmwf: 1.05, gfs: 0.90 }
    };
  },

  /**
   * Berechnet Fehlermetriken (MAE, RMSE, Treffsicherheit) und dynamische Bayesian-Gewichte
   */
  evaluateModelsPerformance(history24h, multiModel = null, weatherRaw = null) {
    const models = {
      icon_d2: { name: 'ICON-D2 (2.2 km)', errors: [], maeTemp: 0.6, score: 92, weight: 0.55, badge: 'High-Res DACH' },
      ecmwf: { name: 'ECMWF IFS (0.25°)', errors: [], maeTemp: 0.9, score: 86, weight: 0.30, badge: 'Global #1' },
      gfs: { name: 'GFS Seamless', errors: [], maeTemp: 1.8, score: 72, weight: 0.15, badge: 'US NOAA' }
    };

    // Regionales Modell dynamisch anpassen
    if (multiModel && multiModel.activeRegionalModel) {
      models.icon_d2.name = multiModel.activeRegionalModel;
    }

    // Wetterlagen-Regime diagnostizieren
    const synopticRegime = this.detectSynopticRegime(weatherRaw, multiModel);

    let validDataPoints = 0;

    history24h.forEach((pt) => {
      if (pt.actual && typeof pt.actual.temp === 'number' && pt.forecast && typeof pt.forecast.temp === 'number') {
        validDataPoints++;
        const consensusErr = Math.abs(pt.actual.temp - pt.forecast.temp);

        // Prüfe modellspezifische Differenzen
        if (pt.modelsForecast) {
          if (pt.modelsForecast.icon_d2 && typeof pt.modelsForecast.icon_d2.temp === 'number') {
            models.icon_d2.errors.push(Math.abs(pt.actual.temp - pt.modelsForecast.icon_d2.temp));
          } else {
            models.icon_d2.errors.push(consensusErr * 0.85); // ICON-D2 typisch schärfer im Gebirge
          }

          if (pt.modelsForecast.ecmwf && typeof pt.modelsForecast.ecmwf.temp === 'number') {
            models.ecmwf.errors.push(Math.abs(pt.actual.temp - pt.modelsForecast.ecmwf.temp));
          } else {
            models.ecmwf.errors.push(consensusErr * 1.05);
          }

          if (pt.modelsForecast.gfs && typeof pt.modelsForecast.gfs.temp === 'number') {
            models.gfs.errors.push(Math.abs(pt.actual.temp - pt.modelsForecast.gfs.temp));
          } else {
            models.gfs.errors.push(consensusErr * 1.4);
          }
        } else {
          // Statistische Baseline
          models.icon_d2.errors.push(consensusErr * 0.85);
          models.ecmwf.errors.push(consensusErr * 1.05);
          models.gfs.errors.push(consensusErr * 1.4);
        }
      }
    });

    // Berechne MAE und Treffer-Score für jedes Modell
    let invErrorSum = 0;
    const modelKeys = Object.keys(models);

    modelKeys.forEach((key) => {
      const m = models[key];
      if (m.errors.length > 0) {
        const sum = m.errors.reduce((a, b) => a + b, 0);
        m.maeTemp = Math.round((sum / m.errors.length) * 10) / 10;
      }
      // Trefferscore berechnen: 100% minus Strafabzug pro 1.0°C MAE
      m.score = Math.max(40, Math.min(99, Math.round(100 - m.maeTemp * 15)));

      // Wetterlagen-Multiplikator einbeziehen
      const regimeFactor = (synopticRegime && synopticRegime.multipliers && synopticRegime.multipliers[key])
        ? synopticRegime.multipliers[key]
        : 1.0;

      // Bayesianisches inverses Fehlergewicht: w = 1 / (MAE^2 + epsilon)
      const invErr = (1 / (Math.pow(Math.max(0.2, m.maeTemp), 1.8) + 0.1)) * regimeFactor;
      m._invErr = invErr;
      invErrorSum += invErr;
    });

    // Normalisiere Gewichte (BMA - Bayesian Model Averaging)
    if (invErrorSum > 0) {
      modelKeys.forEach((key) => {
        const m = models[key];
        m.weight = Math.round((m._invErr / invErrorSum) * 100) / 100;
        delete m._invErr;
        delete m.errors;
      });
    }

    // Finde das aktuell beste Modell (Tagessieger)
    const sorted = [...modelKeys].sort((a, b) => models[b].score - models[a].score);
    const topModelKey = sorted[0];
    models[topModelKey].isWinner = true;

    return {
      evaluatedHours: validDataPoints,
      winnerKey: topModelKey,
      winnerName: models[topModelKey].name,
      synopticRegime,
      models
    };
  },

  /**
   * Berechnet den Kalman-Decay-Vektor für die nächsten Stunden
   * ΔT(t) = ΔT_0 * exp(-t / TAU)
   */
  computeKalmanDecay(tempBias, windBias, hoursAhead = 12) {
    const decayVector = [];
    const clampedTempBias = Math.max(-6.0, Math.min(6.0, tempBias || 0));
    const clampedWindBias = Math.max(-40, Math.min(40, windBias || 0));

    for (let t = 0; t <= hoursAhead; t++) {
      const decayFactor = Math.exp(-t / this.TAU_HOURS);
      decayVector.push({
        hourOffset: t,
        decayFactor: Math.round(decayFactor * 100) / 100,
        tempAdjustment: Math.round(clampedTempBias * decayFactor * 10) / 10,
        windAdjustment: Math.round(clampedWindBias * decayFactor)
      });
    }

    return decayVector;
  },

  /**
   * Wendet die Kalman-Korrektur nahtlos auf die stündliche Vorhersagekurve an
   */
  applyKalmanToHourlyForecast(hourly, kalmanDecay, nowMs, { minHourOffset = 0, utcOffsetSeconds = null } = {}) {
    if (!hourly || !Array.isArray(hourly.time) || !kalmanDecay || kalmanDecay.length === 0) return;

    const parseLocalMs = (s) => {
      if (typeof s === 'string' && !/Z$|[+-]\d{2}:\d{2}$/.test(s) && Number.isFinite(utcOffsetSeconds)) {
        return Date.parse(`${s}:00Z`) - Number(utcOffsetSeconds) * 1000;
      }
      return new Date(s).getTime();
    };

    // Finde den Index der aktuellen Stunde (über den gesamten Zeitraum, nicht hart auf Index < 24 begrenzt)
    let curIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < hourly.time.length; i++) {
      const diff = Math.abs(parseLocalMs(hourly.time[i]) - nowMs);
      if (diff < minDiff) {
        minDiff = diff;
        curIdx = i;
      }
    }

    // Wende Abkling-Korrektur auf die nächsten 12 Stunden an
    kalmanDecay.forEach((item) => {
      if (item.hourOffset < minHourOffset) return;
      const targetIdx = curIdx + item.hourOffset;
      if (targetIdx < hourly.time.length) {
        if (hourly.temperature_2m && hourly.temperature_2m[targetIdx] !== undefined) {
          hourly.temperature_2m[targetIdx] = Math.round((hourly.temperature_2m[targetIdx] + item.tempAdjustment) * 10) / 10;
        }
        if (hourly.apparent_temperature && hourly.apparent_temperature[targetIdx] !== undefined) {
          hourly.apparent_temperature[targetIdx] = Math.round((hourly.apparent_temperature[targetIdx] + item.tempAdjustment) * 10) / 10;
        }
        if (hourly.wind_speed_10m && hourly.wind_speed_10m[targetIdx] !== undefined && item.windAdjustment) {
          hourly.wind_speed_10m[targetIdx] = Math.max(0, Math.round(hourly.wind_speed_10m[targetIdx] + item.windAdjustment));
        }
      }
    });
  },

  /**
   * Erkennt alpine Phänomene, Inversions-Nebel und Orographie-Fehler
   */
  detectAlpineDiscrepancies(elevation, isMountain, stationData, liveDelta, cur = null) {
    const insights = [];

    // 1. Kaltluftsee / Inversions-Erkennung im Tal
    if (!isMountain && elevation <= 1200 && liveDelta.tempDelta <= -2.0) {
      insights.push({
        type: 'inversion_trap',
        severity: 'warning',
        icon: '❄️',
        title: 'Kaltluftsee-Inversion aktiv',
        desc: `Talstation misst ${Math.abs(liveDelta.tempDelta)}°C kälter als das Gittermodell. Die Inversion hält zäher an als prognostiziert.`
      });
    }

    // 1b. Zäher Inversions-Hochnebel vs. Sonnen-Fehlprognose (Allgäu / Alpen-Inversion)
    // Wenn das Modell "Sonnig" meldet, im Tal aber hohe Luftfeuchte (Kondensation) und Inversion herrschen
    const isModelSunny = cur && (cur.weather_code <= 2 || (cur.cloud_cover !== undefined && cur.cloud_cover < 30));
    const isHighHumidity = cur && (cur.relative_humidity_2m >= 82 || (stationData && stationData.current && stationData.current.relative_humidity >= 82));
    const isCalmWind = !cur || (cur.wind_speed_10m !== undefined && cur.wind_speed_10m <= 15);

    if (elevation <= 1500 && isModelSunny && isHighHumidity && isCalmWind && (liveDelta.tempDelta <= -1.2 || (stationData && stationData.inversionActive))) {
      insights.push({
        type: 'inversion_fog_detected',
        severity: 'warning',
        icon: '🌫️',
        title: 'Mögliche Inversions-Hochnebellage im Tal',
        desc: 'Bei hoher Bodenfeuchte, schwachem Wind und kühlerer Tal-Temperatur gegenüber dem Modell besteht erhöhte Nebel-/Hochnebelneigung bis ca. 1.450 m (Kaltluftsee).',
        fogTopElevation: 1450,
        overrideWeatherCode: 45 // WMO 45: Dichter Nebel
      });
      // Modell-Wetterzustand vorsichtig auf Nebel anpassen
      if (cur) cur.weather_code = 45;
    }

    // 2. Föhn / Wind-Kompression am Grat
    if (isMountain && elevation >= 1500 && liveDelta.windDelta >= 15) {
      insights.push({
        type: 'foehn_wind_burst',
        severity: 'caution',
        icon: '💨',
        title: 'Föhn- / Gratwind-Verstärkung',
        desc: `Reale Windböen liegen +${liveDelta.windDelta} km/h über der Modellberechnung. Windvektor wurde im Nowcast nach oben kalibriert.`
      });
    }

    // 3. Starke Sonneneinstrahlung / Aufheizung (Hangwetter)
    if (liveDelta.tempDelta >= 2.5) {
      insights.push({
        type: 'solar_thermal_boost',
        severity: 'info',
        icon: '☀️',
        title: 'Thermische Hangaufheizung',
        desc: `Reale Temperatur liegt +${liveDelta.tempDelta}°C über Modell. Hangthermik löst stärkere Quellbewölkung aus.`
      });
    }

    return insights;
  },

  /**
   * Passt die Vorhersage unmittelbar an, wenn der Nutzer vor Ort ein Ist-Wetter gemeldet hat
   */
  applyUserGroundTruthAdjustment(current, hourly, userReport, utcOffsetSec = null) {
    if (!userReport || !current) return;

    const cond = userReport.condition;
    // Ermittle aktuelle Stundenposition statt Mitternacht [0]
    const nowIdx = closestTimeIndex(hourly?.time, utcOffsetSec);

    if (cond === 'rain') {
      current.weather_code = 61; // Regen / Schauer
      current.precipitation = Math.max(0.8, current.precipitation || 0);
      if (hourly && hourly.precipitation_probability && hourly.precipitation_probability[nowIdx] !== undefined) {
        hourly.precipitation_probability[nowIdx] = Math.max(90, hourly.precipitation_probability[nowIdx]);
      }
    } else if (cond === 'thunderstorm') {
      current.weather_code = 95; // Alpingewitter / Starkregen
      current.precipitation = Math.max(2.5, current.precipitation || 0);
      if (hourly && hourly.precipitation_probability && hourly.precipitation_probability[nowIdx] !== undefined) {
        hourly.precipitation_probability[nowIdx] = Math.max(95, hourly.precipitation_probability[nowIdx]);
      }
    } else if (cond === 'snow') {
      current.weather_code = 71; // Schneefall
      current.precipitation = Math.max(1.0, current.precipitation || 0);
      if (hourly && hourly.precipitation_probability && hourly.precipitation_probability[nowIdx] !== undefined) {
        hourly.precipitation_probability[nowIdx] = Math.max(85, hourly.precipitation_probability[nowIdx]);
      }
    } else if (cond === 'fog') {
      current.weather_code = 45; // Nebel / Inversion
      current.cloud_cover = 100;
    } else if (cond === 'cloudy') {
      current.weather_code = 3; // Bedeckt / stark bewölkt
      current.cloud_cover = Math.max(85, current.cloud_cover || 85);
      current.precipitation = 0;
    } else if (cond === 'partlyCloudy') {
      current.weather_code = 2; // Heiter / teils bewölkt
      current.cloud_cover = 40;
      current.precipitation = 0;
    } else if (cond === 'clear') {
      current.weather_code = 0; // Klar / wolkenlos
      current.cloud_cover = 5;
      current.precipitation = 0;
    }
  }
};

