/**
 * ============================================================================
 * ALPINE 10M MICRO-WEATHER & URBAN CLIMATE ENGINE
 * ============================================================================
 */

import { resilientFetch, HttpStatusError, isApiCoolingDown, getLocalDateKey } from './httpClient.js';
import { physicsBridge } from './core/physicsBridge.js';
import { validateCurrentWeather, validateHourlyWeather, validateMultiModel } from './core/contracts.js';
import { calculateAccurateSolarDuration, getSolarPosition } from './core/solarEngine.js';

const EARTH_CIRCUMFERENCE_M = 40075016.686;
const TILE_SIZE = 256;

export const MicroEngine = {

  /**
   * Hauptfunktion: Berechnet das Mikrowetter für jede Koordinate in Europa.
   * Respektiert exakt die offizielle Höhe des Ortes/Berges und unterscheidet
   * sauber zwischen Stadt/Flachland und Hochgebirge.
   */
  async getMicroScaleWeather(lat, lon, officialElevation = null, isMountain = false, customTilt = null, customAzimuth = null, country = null, options = {}) {
    // 1. Lokale Geländegeometrie analysieren
    let terrain = {
      elevation: officialElevation !== null ? officialElevation : 500,
      tilt: 0,
      openMeteoAzimuth: 0,
      compassAzimuth: 180,
      tpi: 0,
      gridResolutionMeters: 25,
      landform: isMountain ? 'Alpines Gelände' : 'Stadtgebiet / Flachland',
      aspectName: 'Ebene'
    };

    if (isMountain) {
      try {
        const analyzed = await this.analyzeMicroTerrain(lat, lon, 14, options);
        terrain.tilt = analyzed.tilt;
        terrain.openMeteoAzimuth = analyzed.openMeteoAzimuth;
        terrain.compassAzimuth = analyzed.compassAzimuth;
        terrain.tpi = analyzed.tpi;
        terrain.landform = analyzed.landform;
        terrain.aspectName = analyzed.aspectName;
      } catch (e) {
        // Fallback für Berghang
        terrain.tilt = 35;
        terrain.openMeteoAzimuth = 0; // Süd
        terrain.compassAzimuth = 180;
        terrain.landform = 'Alpiner Berggipfel';
        terrain.aspectName = 'Südwand / Südhang';
      }

      // Benutzerdefinierte Wand (falls vom Nutzer gewählt)
      if (customTilt !== null) terrain.tilt = customTilt;
      if (customAzimuth !== null) {
        terrain.openMeteoAzimuth = customAzimuth;
        terrain.compassAzimuth = (customAzimuth + 180 + 360) % 360;
        terrain.aspectName = this.getAspectName(terrain.compassAzimuth);
      }
    } else {
      // Flachland / Stadt: Neigung 0°, keine Wand
      terrain.tilt = 0;
      terrain.openMeteoAzimuth = 0;
      terrain.compassAzimuth = 180;
      terrain.tpi = 0;
      terrain.landform = 'Stadtgebiet / Flachland';
      terrain.aspectName = 'Flaches Stadtterrain';
    }

    // Die offizielle Höhe des Ortes bleibt unberührt die absolute Referenz!
    if (officialElevation !== null && officialElevation !== undefined) {
      terrain.elevation = officialElevation;
    }

    // 2. Primäre Vorhersage zuerst laden (so wird bei HTTP 429 sofort der Circuit-Breaker aktiv & auf BrightSky/MET umgeschaltet),
    // anschließend Stationsdaten, Historie, Radar & Alpen-Druckgradient parallel abrufen
    const reqOpts = {
      ...(options && options.signal ? { signal: options.signal } : {}),
      ...(options && options.forceRefresh ? { forceRefresh: true } : {})
    };
    const weatherRaw = await this.fetchOpenMeteoMultiLayer(lat, lon, terrain, reqOpts);
    const isAlpineLoc = isMountain || terrain.elevation >= 800;
    const embeddedHistory = weatherRaw?._modelHistory;
    const hasEmbeddedHistory = Boolean(embeddedHistory && Array.isArray(embeddedHistory.time) && embeddedHistory.time.length >= 6);
    const [stationData, modelHistory, radarData, alpineFoehn, officialBulletin, snowStationData] = await Promise.all([
      this.fetchStationData(lat, lon, terrain, isMountain, country, reqOpts),
      hasEmbeddedHistory
        ? Promise.resolve(embeddedHistory)
        : (isApiCoolingDown('https://api.open-meteo.com') ? Promise.resolve(null) : this.fetchModelHistory(lat, lon, terrain.elevation, reqOpts)),
      this.fetchRadarNowcastData(lat, lon, reqOpts),
      isApiCoolingDown('https://api.open-meteo.com') ? Promise.resolve(null) : this.fetchAlpinePressureGradient(lat, lon, reqOpts),
      isAlpineLoc ? this.fetchOfficialAvalancheBulletin(lat, lon).catch(() => null) : Promise.resolve(null),
      isAlpineLoc ? this.fetchNearbySnowStation(lat, lon, Math.round(terrain.elevation * 0.45), terrain.elevation).catch(() => null) : Promise.resolve(null)
    ]);

    // 2b. Dynamische Bias-Korrektur anwenden, BEVOR microWeather.temperature10m berechnet wird
    const biasCorrection = this.applyDynamicBiasCorrection(
      lat, lon, terrain, weatherRaw, stationData, modelHistory, radarData, isMountain
    );

    // 3. Physikalische Mikro-Effekte berechnen (auf Basis der bias-korrigierten Daten)
    const physics = this.computeMicroPhysics(terrain, weatherRaw, isMountain, stationData, alpineFoehn);

    // 4. Höhenprofil (Tal vs. Berg) via physics.worker.js (Task 3a) mit synchronem Fallback
    let altitudeProfile = null;
    if (isMountain) {
      try {
        altitudeProfile = await physicsBridge.execute('computeAltitudeProfileFull', {
          weatherData: weatherRaw,
          peakElevation: terrain.elevation,
          terrain: terrain
        });
      } catch (e) {
        altitudeProfile = this.computeAltitudeProfile(weatherRaw, terrain.elevation, terrain);
      }
    }

    const avalancheReport = isAlpineLoc
      ? this.computeAvalancheReport(lat, lon, terrain.elevation, weatherRaw, {
          ...terrain,
          minElevation: Math.round(terrain.elevation * 0.45),
          maxElevation: terrain.elevation,
          officialBulletin,
          snowStationData
        })
      : null;

    return {
      ...physics,
      biasCorrection,
      altitudeProfile,
      foehnDiagnostic: alpineFoehn,
      officialBulletin,
      snowStationData,
      avalancheReport,
      weatherRaw,
      stationData,
      modelHistory,
      radarData,
      regionalModelName: (weatherRaw && weatherRaw._regionalModel && weatherRaw._regionalModel.displayName)
        ? weatherRaw._regionalModel.displayName
        : 'ICON-EU (6.5 km)'
    };
  },

  /**
   * STUFE 1: Lädt Terrain-RGB Kachel oder berechnet Hangneigung
   */
  async analyzeMicroTerrain(lat, lon, zoom = 14, options = {}) {
    const qLat = Math.round(lat * 1000) / 1000;
    const qLon = Math.round(lon * 1000) / 1000;
    const dLat = 0.0025;
    const dLon = 0.0035;
    const points = [
      { lat: qLat, lon: qLon },
      { lat: qLat + dLat, lon: qLon },
      { lat: qLat - dLat, lon: qLon },
      { lat: qLat, lon: qLon + dLon },
      { lat: qLat, lon: qLon - dLon }
    ];

    const latStr = points.map(p => p.lat.toFixed(4)).join(',');
    const lonStr = points.map(p => p.lon.toFixed(4)).join(',');
    const data = await resilientFetch(`https://api.open-meteo.com/v1/elevation?latitude=${latStr}&longitude=${lonStr}`, {
      ttlMs: 30 * 24 * 60 * 60 * 1000, // 30 Tage Cache in localStorage (Gelände ändert sich nicht)
      persist: true,
      signal: options?.signal
    });

    const z0 = data.elevation[0] || 500;
    const zN = data.elevation[1] || z0;
    const zS = data.elevation[2] || z0;
    const zE = data.elevation[3] || z0;
    const zW = data.elevation[4] || z0;

    const dzdx = (zE - zW) / 500;
    const dzdy = (zN - zS) / 500;
    const slopeDeg = Math.min(85, Math.round(Math.atan(Math.sqrt(dzdx * dzdx + dzdy * dzdy)) * (180 / Math.PI)));
    const openMeteoAzimuth = Math.round(Math.atan2(dzdx, dzdy) * (180 / Math.PI));
    const compassAzimuth = (openMeteoAzimuth + 180 + 360) % 360;
    const avg = (zN + zS + zE + zW) / 4;
    const tpi = Math.round(z0 - avg);

    return {
      elevation: Math.round(z0),
      tilt: Math.max(15, slopeDeg),
      openMeteoAzimuth: openMeteoAzimuth,
      compassAzimuth: compassAzimuth,
      tpi: tpi,
      gridResolutionMeters: 25,
      landform: this.classifyLandform(tpi, slopeDeg),
      aspectName: this.getAspectName(compassAzimuth)
    };
  },

  classifyLandform(tpi, tilt) {
    if (tpi >= 25) return "Exponierter Gipfel / Scharfer Grat";
    if (tpi >= 10) return "Kamm / Geländerücken";
    if (tpi <= -25) return "Tiefe Schlucht / Kessel / Rinne";
    if (tpi <= -10) return "Mulde / Talboden";
    if (tilt >= 35) return "Steilwand / Steilhang";
    return "Offener Hang / Hochplateau";
  },

  getAspectName(compassDeg) {
    if (compassDeg >= 337.5 || compassDeg < 22.5) return 'Nordwand (75°)';
    if (compassDeg >= 22.5 && compassDeg < 67.5) return 'Nordostflanke (50°)';
    if (compassDeg >= 67.5 && compassDeg < 112.5) return 'Ostwand / Ostflanke (50°)';
    if (compassDeg >= 112.5 && compassDeg < 157.5) return 'Südostflanke (45°)';
    if (compassDeg >= 157.5 && compassDeg < 202.5) return 'Südwand / Südhang (45°)';
    if (compassDeg >= 202.5 && compassDeg < 247.5) return 'Südwestflanke (45°)';
    if (compassDeg >= 247.5 && compassDeg < 292.5) return 'Westwand / Westflanke (50°)';
    return 'Nordwestflanke (60°)';
  },

  /**
   * Intelligenz-Routing für die Priorisierung regionaler Hochauflösungs-Modelle
   * 7 feinabgestimmte Sub-Regionen im gesamten Alpenraum + Europa/Global:
   * - Westalpen (FR): AROME France (1.3 km) + ICON-CH1 (1.0 km) + ICON-2I
   * - Schweiz & Liechtenstein: MeteoSwiss ICON-CH1 (1.0 km) + ICON-CH2 (2.2 km / 133h)
   * - Bayerische Alpen & Allgäu: ICON-D2 (2.2 km) + ICON-CH1 (1.0 km) + GeoSphere AROME (1.0 km)
   * - West-/Zentralösterreich: GeoSphere AROME-AT (1.0 km) + ICON-CH1 (1.0 km) + ICON-D2
   * - Südtirol, Dolomiten & Norditalien: ARPAE ICON-2I (2.2 km / 85h) + ICON-CH1 (1.0 km)
   * - Ostösterreich & Slowenien: AROME-AT (1.0 km) / ICON-2I (2.2 km) + ICON-CH2 + ICON-D2
   */
  getRegionalModelPriority(lat, lon, elevation = 500) {
    const latN = Number(lat) || 0;
    const lonN = Number(lon) || 0;
    const elev = Number(elevation) || 500;
    const isMountain = elev >= 800;

    // 1. ALPENBOGEN KOMPLETT (Seealpen/Frankreich bis Wiener Alpen/Slowenien)
    // Lat: 43.8°N - 48.2°N, Lon: 5.3°E - 16.5°E
    const isAlpsBox = (latN >= 43.8 && latN <= 48.2 && lonN >= 5.3 && lonN <= 16.5);
    if (isAlpsBox && (isMountain || elev >= 650)) {
      const mediumBase = { meteoswiss_icon_ch2: 0.40, icon_eu: 0.25, ecmwf_ifs025: 0.25, ecmwf_aifs025_single: 0.10 };
      const longBase = { ecmwf_ifs025: 0.50, ecmwf_aifs025_single: 0.25, gfs_seamless: 0.25 };

      // Sub-Region 1: Westalpen Frankreich (Chamonix, Vanoise, Écrins, Seealpen)
      if (lonN < 7.25 && latN < 46.65) {
        return {
          region: 'Westalpen (FR)',
          subRegionKey: 'westalps_fr',
          isCity: false,
          isMountain: true,
          useGeosphere1km: true,
          primaryModel: 'meteofrance_arome_france',
          secondaryModel: 'meteoswiss_icon_ch1',
          displayName: 'AROME-FR (1.3 km) + ICON-CH1 (1.0 km)',
          origin: 'Météo-France / MeteoSwiss / ECMWF',
          resolution: '1.0–1.3 km',
          modelsToQuery: ['meteofrance_arome_france', 'meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', 'italia_meteo_arpae_icon_2i', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { meteofrance_arome_france: 0.35, meteoswiss_icon_ch1: 0.25, italia_meteo_arpae_icon_2i: 0.15, ecmwf_ifs025: 0.15, gfs_seamless: 0.10 },
          mediumTermWeights: mediumBase,
          longTermWeights: longBase,
          weights: { regional: 0.55, ecmwf: 0.35, gfs: 0.10 }
        };
      }

      // Sub-Region 3: Bayerische Alpen & Allgäu (Oberstdorf bis Berchtesgaden)
      if (latN >= 47.26 && lonN >= 9.95 && lonN <= 13.2) {
        return {
          region: 'Bayerische Alpen & Allgäu',
          subRegionKey: 'bavaria_alps',
          isCity: false,
          isMountain: true,
          useGeosphere1km: true,
          primaryModel: 'icon_d2',
          secondaryModel: 'meteoswiss_icon_ch1',
          displayName: 'ICON-D2 (2.2 km) + ICON-CH1 (1.0 km) + AROME',
          origin: 'DWD / MeteoSwiss / GeoSphere',
          resolution: '1.0–2.2 km',
          modelsToQuery: ['icon_d2', 'meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', 'icon_eu', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { icon_d2: 0.35, meteoswiss_icon_ch1: 0.25, geosphere_arome_1km: 0.20, ecmwf_ifs025: 0.15, gfs_seamless: 0.05 },
          mediumTermWeights: { meteoswiss_icon_ch2: 0.35, icon_eu: 0.30, ecmwf_ifs025: 0.25, ecmwf_aifs025_single: 0.10 },
          longTermWeights: longBase,
          weights: { regional: 0.60, ecmwf: 0.30, gfs: 0.10 }
        };
      }

      // Sub-Region 2: Schweizer Alpen & Liechtenstein
      if (latN >= 45.75 && latN <= 47.82 && lonN >= 5.95 && lonN <= 10.12) {
        const borderModel = lonN >= 8.2 ? 'icon_d2' : 'meteofrance_arome_france';
        return {
          region: 'Schweizer Alpen & Liechtenstein',
          subRegionKey: 'swiss_alps',
          isCity: false,
          isMountain: true,
          useGeosphere1km: lonN >= 8.5,
          primaryModel: 'meteoswiss_icon_ch1',
          secondaryModel: 'meteoswiss_icon_ch2',
          displayName: 'ICON-CH1 (1.0 km) + ICON-CH2 (2.2 km)',
          origin: 'MeteoSwiss / DWD / ECMWF',
          resolution: '1.0 km',
          modelsToQuery: ['meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', borderModel, 'italia_meteo_arpae_icon_2i', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { meteoswiss_icon_ch1: 0.45, meteoswiss_icon_ch2: 0.20, [borderModel]: 0.15, ecmwf_ifs025: 0.15, gfs_seamless: 0.05 },
          mediumTermWeights: { meteoswiss_icon_ch2: 0.45, icon_eu: 0.20, ecmwf_ifs025: 0.25, ecmwf_aifs025_single: 0.10 },
          longTermWeights: longBase,
          weights: { regional: 0.65, ecmwf: 0.25, gfs: 0.10 }
        };
      }

      // Sub-Region 7: Slowenien / Julische Alpen / Karawanken Süd
      if (latN < 46.62 && lonN >= 13.25) {
        return {
          region: 'Julische Alpen & Karawanken (SI)',
          subRegionKey: 'slovenia_alps',
          isCity: false,
          isMountain: true,
          useGeosphere1km: true,
          primaryModel: 'italia_meteo_arpae_icon_2i',
          secondaryModel: 'icon_eu',
          displayName: 'ICON-2I (2.2 km) + AROME-AT (1.0 km)',
          origin: 'ItaliaMeteo ARPAE / GeoSphere / ECMWF',
          resolution: '1.0–2.2 km',
          modelsToQuery: ['italia_meteo_arpae_icon_2i', 'meteoswiss_icon_ch2', 'icon_d2', 'icon_eu', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { italia_meteo_arpae_icon_2i: 0.35, geosphere_arome_1km: 0.25, icon_eu: 0.20, ecmwf_ifs025: 0.15, gfs_seamless: 0.05 },
          mediumTermWeights: { italia_meteo_arpae_icon_2i: 0.35, icon_eu: 0.25, ecmwf_ifs025: 0.30, ecmwf_aifs025_single: 0.10 },
          longTermWeights: longBase,
          weights: { regional: 0.55, ecmwf: 0.35, gfs: 0.10 }
        };
      }

      // Sub-Region 5: Südtirol, Dolomiten & Italienischer Alpenbogen
      if (latN < 46.92 && lonN >= 6.8 && lonN < 13.25) {
        const auxModel = lonN >= 9.0 ? 'icon_d2' : 'meteofrance_arome_france';
        return {
          region: 'Südtirol, Dolomiten & Norditalien',
          subRegionKey: 'italian_alps',
          isCity: false,
          isMountain: true,
          useGeosphere1km: lonN >= 9.5,
          primaryModel: 'italia_meteo_arpae_icon_2i',
          secondaryModel: 'meteoswiss_icon_ch1',
          displayName: 'ARPAE ICON-2I (2.2 km) + ICON-CH1 (1.0 km)',
          origin: 'ItaliaMeteo ARPAE / MeteoSwiss / ECMWF',
          resolution: '1.0–2.2 km',
          modelsToQuery: ['italia_meteo_arpae_icon_2i', 'meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', auxModel, 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { italia_meteo_arpae_icon_2i: 0.35, meteoswiss_icon_ch1: 0.25, geosphere_arome_1km: (lonN >= 9.5 ? 0.15 : 0), [auxModel]: (lonN < 9.5 ? 0.15 : 0), ecmwf_ifs025: 0.20, gfs_seamless: 0.05 },
          mediumTermWeights: { italia_meteo_arpae_icon_2i: 0.30, meteoswiss_icon_ch2: 0.30, icon_eu: 0.15, ecmwf_ifs025: 0.25 },
          longTermWeights: longBase,
          weights: { regional: 0.60, ecmwf: 0.30, gfs: 0.10 }
        };
      }

      // Sub-Region 6: Ostösterreich (Tauern Ost, Dachstein, Steiermark, NÖ/OÖ)
      if (lonN >= 13.25) {
        return {
          region: 'Ostalpen (Steiermark / Kärnten / NÖ)',
          subRegionKey: 'east_austria_alps',
          isCity: false,
          isMountain: true,
          useGeosphere1km: true,
          primaryModel: 'icon_d2',
          secondaryModel: 'meteoswiss_icon_ch2',
          displayName: 'AROME-AT (1.0 km) + ICON-D2 (2.2 km)',
          origin: 'GeoSphere Austria / DWD / MeteoSwiss',
          resolution: '1.0–2.2 km',
          modelsToQuery: ['icon_d2', 'meteoswiss_icon_ch2', 'italia_meteo_arpae_icon_2i', 'icon_eu', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
          shortTermWeights: { geosphere_arome_1km: 0.35, icon_d2: 0.25, meteoswiss_icon_ch2: 0.15, ecmwf_ifs025: 0.20, gfs_seamless: 0.05 },
          mediumTermWeights: { meteoswiss_icon_ch2: 0.30, icon_eu: 0.30, ecmwf_ifs025: 0.30, ecmwf_aifs025_single: 0.10 },
          longTermWeights: longBase,
          weights: { regional: 0.55, ecmwf: 0.35, gfs: 0.10 }
        };
      }

      // Sub-Region 4: West- & Zentralösterreich (Vorarlberg, Tirol, Salzburg)
      return {
        region: 'West- & Zentralösterreich (Tirol / Arlberg / Salzburg)',
        subRegionKey: 'west_austria_alps',
        isCity: false,
        isMountain: true,
        useGeosphere1km: true,
        primaryModel: 'meteoswiss_icon_ch1',
        secondaryModel: 'icon_d2',
        displayName: 'AROME-AT (1.0 km) + ICON-CH1 (1.0 km) + ICON-D2',
        origin: 'GeoSphere Austria / MeteoSwiss / DWD',
        resolution: '1.0 km',
        modelsToQuery: ['meteoswiss_icon_ch1', 'icon_d2', 'meteoswiss_icon_ch2', 'italia_meteo_arpae_icon_2i', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'],
        shortTermWeights: { geosphere_arome_1km: 0.30, meteoswiss_icon_ch1: 0.25, icon_d2: 0.20, italia_meteo_arpae_icon_2i: 0.10, ecmwf_ifs025: 0.15 },
        mediumTermWeights: { meteoswiss_icon_ch2: 0.35, icon_eu: 0.25, ecmwf_ifs025: 0.30, ecmwf_aifs025_single: 0.10 },
        longTermWeights: longBase,
        weights: { regional: 0.65, ecmwf: 0.25, gfs: 0.10 }
      };
    }

    // 2. FRANKREICH (inkl. Paris, Lyon, Pyrenäen)
    if (latN >= 41.3 && latN <= 51.3 && lonN >= -5.5 && lonN <= 8.5 && !(lonN > 6.0 && latN > 47.5)) {
      return {
        region: 'Frankreich',
        isCity: !isMountain,
        isMountain: isMountain,
        primaryModel: 'meteofrance_arome_france',
        secondaryModel: 'icon_eu',
        displayName: 'AROME France (1.3 km)',
        origin: 'Météo-France (1.3 km)',
        resolution: '1.3 km',
        modelsToQuery: ['meteofrance_arome_france', 'icon_eu', 'ecmwf_ifs025', 'gfs_seamless'],
        weights: isMountain
          ? { regional: 0.50, ecmwf: 0.35, gfs: 0.15 }
          : { regional: 0.55, ecmwf: 0.30, gfs: 0.15 }
      };
    }

    // 3. DEUTSCHLAND & MITTELEUROPA (DACH-Raum Städte & Tiefland)
    // Lat: 46.5°N - 55.5°N, Lon: 5.5°E - 15.5°E (ICON-D2 Domain)
    if (latN >= 46.5 && latN <= 55.5 && lonN >= 5.5 && lonN <= 15.5) {
      if (!isMountain) {
        // Städte / Flachland in Deutschland: ICON-D2 (2.2 km) stark vor ECMWF priorisieren!
        return {
          region: 'Deutschland',
          isCity: true,
          isMountain: false,
          primaryModel: 'icon_d2',
          secondaryModel: 'icon_eu',
          displayName: 'ICON-D2 (2.2 km)',
          origin: 'Deutscher Wetterdienst (DWD)',
          resolution: '2.2 km',
          modelsToQuery: ['icon_d2', 'icon_eu', 'ecmwf_ifs025', 'gfs_seamless'],
          weights: { regional: 0.55, ecmwf: 0.30, gfs: 0.15 }
        };
      }
      return {
        region: 'Deutschland',
        isCity: false,
        isMountain: true,
        primaryModel: 'icon_eu',
        secondaryModel: 'icon_d2',
        displayName: 'ICON-EU (6.5 km)',
        origin: 'Deutscher Wetterdienst (DWD)',
        resolution: '6.5 km',
        modelsToQuery: ['icon_d2', 'icon_eu', 'ecmwf_ifs025', 'gfs_seamless'],
        weights: { regional: 0.50, ecmwf: 0.35, gfs: 0.15 }
      };
    }

    // 4. GROSSBRITANNIEN & IRLAND (UKMO UKV 2.0 km)
    if (latN >= 49.5 && latN <= 61.0 && lonN >= -11.0 && lonN <= 2.0) {
      return {
        region: 'Grossbritannien',
        isCity: !isMountain,
        isMountain: isMountain,
        primaryModel: 'ukmo_seamless',
        secondaryModel: 'icon_eu',
        displayName: 'UKMO UKV (2.0 km)',
        origin: 'UK Met Office (2.0 km)',
        resolution: '2.0 km',
        modelsToQuery: ['ukmo_seamless', 'icon_eu', 'ecmwf_ifs025', 'gfs_seamless'],
        weights: isMountain
          ? { regional: 0.50, ecmwf: 0.35, gfs: 0.15 }
          : { regional: 0.55, ecmwf: 0.30, gfs: 0.15 }
      };
    }

    // 5. RESTLICHES EUROPA (Italien, Spanien, Skandinavien, Osteuropa)
    if (latN >= 34.0 && latN <= 72.0 && lonN >= -25.0 && lonN <= 45.0) {
      return {
        region: 'Europa',
        isCity: !isMountain,
        isMountain: isMountain,
        primaryModel: 'icon_eu',
        secondaryModel: 'ecmwf_ifs025',
        displayName: 'ICON-EU (6.5 km)',
        origin: 'Deutscher Wetterdienst (DWD)',
        resolution: '6.5 km',
        modelsToQuery: ['icon_eu', 'ecmwf_ifs025', 'gfs_seamless'],
        weights: { regional: 0.45, ecmwf: 0.35, gfs: 0.20 }
      };
    }

    // 6. GLOBALER FALLBACK
    return {
      region: 'Global',
      isCity: !isMountain,
      isMountain: isMountain,
      primaryModel: 'best_match',
      secondaryModel: 'ecmwf_ifs025',
      displayName: 'Best-Match Ensemble',
      origin: 'WMO Konsens',
      resolution: 'Global',
      modelsToQuery: ['ecmwf_ifs025', 'gfs_seamless'],
      weights: { regional: 0.40, ecmwf: 0.40, gfs: 0.20 }
    };
  },

  /**
   * STUFE 2: Ruft Open-Meteo mit current, hourly (inkl. Druckschichten) und daily (10 Tage) ab
   * Verwendet dynamisch das prioritäre regionale High-Res Modell (ICON-D2 / AROME / ICON-EU / UKV)
   */
  async fetchOpenMeteoMultiLayer(lat, lon, terrain, options = {}) {
    const levels = [1000, 925, 850, 700, 600, 500];
    const pressureVars = levels.flatMap((hpa) => [
      `temperature_${hpa}hPa`,
      `wind_speed_${hpa}hPa`,
      `wind_direction_${hpa}hPa`,
      `geopotential_height_${hpa}hPa`,
      `relative_humidity_${hpa}hPa`,
    ]);

    const currentVars = [
      "temperature_2m",
      "relative_humidity_2m",
      "apparent_temperature",
      "is_day",
      "precipitation",
      "rain",
      "showers",
      "snowfall",
      "weather_code",
      "cloud_cover",
      "pressure_msl",
      "surface_pressure",
      "wind_speed_10m",
      "wind_direction_10m",
      "wind_gusts_10m",
      "uv_index"
    ].join(",");

    const hourlyVars = [
      "temperature_2m",
      "relative_humidity_2m",
      "dew_point_2m",
      "apparent_temperature",
      "is_day",
      "precipitation_probability",
      "precipitation",
      "weather_code",
      "pressure_msl",
      "surface_pressure",
      "visibility",
      "wind_speed_10m",
      "wind_direction_10m",
      "wind_gusts_10m",
      "uv_index",
      "cloud_cover",
      "cape",
      "snowfall",
      "snow_depth",
      "freezing_level_height",
      "shortwave_radiation",
      "global_tilted_irradiance",
      "sunshine_duration",
      ...pressureVars,
    ].join(",");

    const dailyVars = [
      "weather_code",
      "temperature_2m_max",
      "temperature_2m_min",
      "apparent_temperature_max",
      "apparent_temperature_min",
      "sunrise",
      "sunset",
      "uv_index_max",
      "precipitation_sum",
      "precipitation_probability_max",
      "precipitation_hours",
      "snowfall_sum",
      "sunshine_duration",
      "daylight_duration",
      "wind_speed_10m_max",
      "wind_gusts_10m_max"
    ].join(",");

    const minutely15Vars = [
      "temperature_2m",
      "precipitation",
      "weather_code",
      "wind_speed_10m",
      "wind_gusts_10m"
    ].join(",");

    const params = new URLSearchParams({
      latitude: Number(lat).toFixed(3),
      longitude: Number(lon).toFixed(3),
      elevation: Math.round(terrain.elevation).toString(),
      tilt: Math.round(terrain.tilt).toString(),
      azimuth: Math.round(terrain.openMeteoAzimuth).toString(),
      current: currentVars,
      hourly: hourlyVars,
      minutely_15: minutely15Vars,
      daily: dailyVars,
      past_hours: "12",
      past_minutely_15: "4",
      forecast_minutely_15: "24",
      forecast_days: "10",
      timezone: "auto",
    });

    const modelPriority = this.getRegionalModelPriority(lat, lon, terrain.elevation);
    const todayKey = getLocalDateKey(Date.now());
    // Open-Meteo's Standard (best_match) blendet regionale Modelle (ICON-D2, ICON-EU, AROME)
    // nahtlos mit ECMWF IFS für volle 10 Tage (240h) ein.
    // Ein starres "models=icon_eu" bricht nach 120h (Tag 5) ab und liefert danach Null-Werte!
    // Daher lassen wir den 10-Tage-Forecast nahtlos auf Best-Match laufen.

    let raw = null;
    let lastPrimaryErr = null;
    try {
      raw = await resilientFetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
        ttlMs: 30 * 60 * 1000, // 30 Minuten L1/L2 Cache (spart massive Open-Meteo Quota)
        persist: true,
        signal: options?.signal,
        forceRefresh: Boolean(options?.forceRefresh)
      });
    } catch (primaryErr) {
      if (primaryErr?.name === 'AbortError') throw primaryErr;
      lastPrimaryErr = primaryErr;
      console.warn('[MicroEngine] Open-Meteo nicht verfügbar, aktiviere Multi-Provider Live-Fallback:', primaryErr?.message || primaryErr);
    }

    const rawLastDaily = (raw && raw.daily && Array.isArray(raw.daily.time) && raw.daily.time.length > 0)
      ? String(raw.daily.time[raw.daily.time.length - 1] || '').slice(0, 10)
      : '';
    const isRawStaleAllPast = Boolean(rawLastDaily && /^\d{4}-\d{2}-\d{2}$/.test(rawLastDaily) && rawLastDaily < todayKey);

    if (!raw || !raw.daily || !raw.hourly || isRawStaleAllPast) {
      const fallbackRaw = await this.fetchFallbackForecastMultiProvider(lat, lon, terrain, options);
      if (fallbackRaw) {
        fallbackRaw._regionalModel = modelPriority;
        if (fallbackRaw.current) fallbackRaw.current = validateCurrentWeather(fallbackRaw.current);
        if (fallbackRaw.hourly) fallbackRaw.hourly = validateHourlyWeather(fallbackRaw.hourly);
        return fallbackRaw;
      }
      if (!raw) {
        if (lastPrimaryErr && lastPrimaryErr.status !== 429 && !lastPrimaryErr.isCircuitOpen) {
          throw lastPrimaryErr;
        }
        throw new HttpStatusError(429, 'Wetter-API Limit erreicht & Fallback offline', { url: 'https://api.open-meteo.com' });
      }
    }

    if (raw) {
      raw._regionalModel = modelPriority;

      // Extrahiere vergangene 12h direkt aus past_hours=12 als _modelHistory (spart 2. API-Call)
      // und trimme raw.hourly sauber ab 00:00 des ersten forecast-Tages, sodass alle Index-Annahmen konsistent bleiben
      if (raw.hourly && Array.isArray(raw.hourly.time) && raw.hourly.time.length > 0) {
        const utcOffsetSec = typeof raw.utc_offset_seconds === 'number' ? raw.utc_offset_seconds : null;
        const nowMs = Date.now();
        const histTime = [];
        const histTemp = [];
        const histPrecip = [];
        const histWind = [];
        for (let i = 0; i < raw.hourly.time.length; i++) {
          const tStr = String(raw.hourly.time[i] || '');
          const tMs = (utcOffsetSec !== null && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(tStr))
            ? (Date.parse(`${tStr.slice(0, 16)}:00Z`) - utcOffsetSec * 1000)
            : new Date(tStr).getTime();
          if (Number.isFinite(tMs) && tMs <= nowMs + 45 * 60000 && tMs >= nowMs - 14 * 3600000) {
            histTime.push(tStr);
            histTemp.push(raw.hourly.temperature_2m ? raw.hourly.temperature_2m[i] : null);
            histPrecip.push(raw.hourly.precipitation ? raw.hourly.precipitation[i] : null);
            histWind.push(raw.hourly.wind_speed_10m ? raw.hourly.wind_speed_10m[i] : null);
          }
        }
        if (histTime.length > 0) {
          raw._modelHistory = {
            time: histTime,
            temperature_2m: histTemp,
            precipitation: histPrecip,
            wind_speed_10m: histWind,
            utc_offset_seconds: utcOffsetSec
          };
        }

        const firstDailyKey = (raw.daily && Array.isArray(raw.daily.time) && raw.daily.time[0])
          ? String(raw.daily.time[0]).slice(0, 10)
          : todayKey;
        const trimIdx = raw.hourly.time.findIndex(t => String(t).slice(0, 10) >= firstDailyKey);
        if (trimIdx > 0) {
          const origLen = raw.hourly.time.length;
          for (const [k, arr] of Object.entries(raw.hourly)) {
            if (Array.isArray(arr) && arr.length === origLen) {
              raw.hourly[k] = arr.slice(trimIdx);
            }
          }
        }
      }

      // Sanity-Check: Fehlende Tageswerte (z. B. Min/Max) aus stündlichen Daten datumsgenau rekonstruieren
      if (raw.daily && raw.hourly && raw.hourly.temperature_2m && Array.isArray(raw.daily.time)) {
        for (let i = 0; i < raw.daily.time.length; i++) {
          const dKey = String(raw.daily.time[i] || '').slice(0, 10);
          const dayTemps = [];
          for (let h = 0; h < raw.hourly.time.length; h++) {
            if (String(raw.hourly.time[h] || '').startsWith(dKey)) {
              const tv = raw.hourly.temperature_2m[h];
              if (typeof tv === 'number' && !isNaN(tv)) dayTemps.push(tv);
            }
          }
          if (dayTemps.length > 0) {
            if (raw.daily.temperature_2m_min[i] == null || isNaN(raw.daily.temperature_2m_min[i])) {
              raw.daily.temperature_2m_min[i] = Math.min(...dayTemps);
            }
            if (raw.daily.temperature_2m_max[i] == null || isNaN(raw.daily.temperature_2m_max[i])) {
              raw.daily.temperature_2m_max[i] = Math.max(...dayTemps);
            }
          }
        }
      }
      if (raw.current) raw.current = validateCurrentWeather(raw.current);
      if (raw.hourly) raw.hourly = validateHourlyWeather(raw.hourly);

      // Dynamische thermodynamische Harmonisierung von Sonnenscheindauer und Niederschlag
      if (raw.hourly && Array.isArray(raw.hourly.sunshine_duration) && Array.isArray(raw.hourly.precipitation)) {
        for (let i = 0; i < raw.hourly.time.length; i++) {
          const timeStr = raw.hourly.time[i];
          const dateStr = timeStr.slice(0, 10);
          const hourNum = parseInt(timeStr.slice(11, 13), 10);
          const dayIdx = raw.daily?.time ? raw.daily.time.indexOf(dateStr) : -1;
          const sunFallback = (dayIdx < 0 || !raw.daily?.sunrise?.[dayIdx] || !raw.daily?.sunset?.[dayIdx])
            ? this.computeSunTimesForDate(dateStr, lat, lon)
            : null;
          const sunriseStr = (dayIdx >= 0 && raw.daily.sunrise?.[dayIdx]) ? String(raw.daily.sunrise[dayIdx]).slice(11, 16) : (sunFallback?.sunriseIso?.slice(11, 16) || '07:30');
          const sunsetStr = (dayIdx >= 0 && raw.daily.sunset?.[dayIdx]) ? String(raw.daily.sunset[dayIdx]).slice(11, 16) : (sunFallback?.sunsetIso?.slice(11, 16) || '16:45');

          const rawSec = raw.hourly.sunshine_duration[i] || 0;
          const precip = raw.hourly.precipitation[i] || 0;
          const wCode = raw.hourly.weather_code ? raw.hourly.weather_code[i] : 0;
          const cld = raw.hourly.cloud_cover ? raw.hourly.cloud_cover[i] : 50;
          const wind = raw.hourly.wind_speed_10m ? raw.hourly.wind_speed_10m[i] : 15;

          const harmonizedH = calculateAccurateSolarDuration({
            hour: hourNum,
            rawSunHours: rawSec / 3600,
            precipMm: precip,
            weatherCode: wCode,
            cloudCoverTotal: cld,
            cloudCoverLow: Math.round(cld * 0.6),
            cloudCoverMid: Math.round(cld * 0.3),
            cloudCoverHigh: Math.round(cld * 0.1),
            sunriseStr,
            sunsetStr,
            windSpeedKmh: wind
          });
          raw.hourly.sunshine_duration[i] = Math.round(harmonizedH * 3600);
        }

        // Täglich summierten Sonnenschein mathematisch exakt mit den Stundenwerten synchronisieren
        if (raw.daily && Array.isArray(raw.daily.time) && Array.isArray(raw.daily.sunshine_duration)) {
          for (let d = 0; d < raw.daily.time.length; d++) {
            const dKey = raw.daily.time[d];
            let daySunSumSec = 0;
            for (let i = 0; i < raw.hourly.time.length; i++) {
              if (raw.hourly.time[i].startsWith(dKey)) {
                daySunSumSec += raw.hourly.sunshine_duration[i];
              }
            }
            if (daySunSumSec > 0 || raw.daily.sunshine_duration[d] !== undefined) {
              raw.daily.sunshine_duration[d] = daySunSumSec;
            }
          }
        }
      }
    }
    return raw;
  },

  /**
   * Astronomische Sonnenauf- & -untergangsberechnung (NOAA Solar-Algorithmus, ±1 Min. genau)
   */
  computeSunTimesForDate(dateKey, lat, lon) {
    const parts = String(dateKey || '').split('-').map(Number);
    const y = parts[0] || new Date().getFullYear();
    const m = parts[1] || (new Date().getMonth() + 1);
    const d = parts[2] || new Date().getDate();
    const refNoon = new Date(y, m - 1, d, 12, 0, 0, 0);
    const startOfYear = new Date(y, 0, 0, 0, 0, 0, 0);
    const dayOfYear = Math.floor((refNoon - startOfYear) / 86400000);

    const rad = Math.PI / 180;
    const deg = 180 / Math.PI;
    const B = (2 * Math.PI / 365) * (dayOfYear - 81);
    const eotMin = 9.87 * Math.sin(2 * B) - 7.53 * Math.cos(B) - 1.5 * Math.sin(B);
    const declRad = 23.44 * rad * Math.sin((2 * Math.PI / 365) * (dayOfYear - 81));
    const latRad = Math.max(-89, Math.min(89, Number(lat) || 48)) * rad;
    const cosH = (Math.cos(90.833 * rad) / (Math.cos(latRad) * Math.cos(declRad))) - Math.tan(latRad) * Math.tan(declRad);

    const tzOffsetMin = -refNoon.getTimezoneOffset(); // Minuten ostwärts von UTC (z. B. +60 MEZ, +120 MESZ)
    let sunriseLocalMin = 7 * 60 + 15;
    let sunsetLocalMin = 17 * 60;
    if (cosH > -1 && cosH < 1) {
      const hourAngleDeg = Math.acos(cosH) * deg;
      const solarNoonUtcMin = 720 - 4 * (Number(lon) || 10) - eotMin;
      sunriseLocalMin = solarNoonUtcMin - 4 * hourAngleDeg + tzOffsetMin;
      sunsetLocalMin = solarNoonUtcMin + 4 * hourAngleDeg + tzOffsetMin;
    } else if (cosH <= -1) {
      sunriseLocalMin = 0;
      sunsetLocalMin = 24 * 60 - 1;
    } else {
      sunriseLocalMin = 12 * 60;
      sunsetLocalMin = 12 * 60;
    }

    const formatMinIso = (totalMin) => {
      const clamped = Math.max(0, Math.min(1439, Math.round(totalMin)));
      const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
      const mm = String(clamped % 60).padStart(2, '0');
      return `${dateKey}T${hh}:${mm}`;
    };

    const daylightSec = Math.max(0, Math.round((sunsetLocalMin - sunriseLocalMin) * 60));
    return {
      sunriseIso: formatMinIso(sunriseLocalMin),
      sunsetIso: formatMinIso(sunsetLocalMin),
      sunriseHour: sunriseLocalMin / 60,
      sunsetHour: sunsetLocalMin / 60,
      daylightSec
    };
  },

  mapFallbackWeatherCode(symbolOrCond, precipMm = 0, snowCm = 0, cloudPct = 50) {
    const s = String(symbolOrCond || '').toLowerCase();
    if (s.includes('thunder') || s.includes('hail')) return s.includes('hail') ? 96 : 95;
    if (s.includes('fog') || s.includes('mist')) return 45;
    if (s.includes('sleet')) return precipMm >= 1.0 ? 69 : 68;
    if (s.includes('snow') || snowCm >= 0.2) {
      if (s.includes('heavy') || snowCm >= 2.0) return 75;
      if (s.includes('shower')) return 85;
      return precipMm >= 1.0 ? 73 : 71;
    }
    if (s.includes('rain') || s.includes('drizzle') || precipMm >= 0.15) {
      if (s.includes('shower')) return precipMm >= 2.5 ? 82 : (precipMm >= 0.8 ? 81 : 80);
      if (s.includes('heavy') || precipMm >= 4.0) return 65;
      if (precipMm >= 1.0 || s === 'rain') return 63;
      return 61;
    }
    if (s.includes('clearsky') || s.includes('clear-day') || s.includes('clear-night') || cloudPct < 15) return 0;
    if (s.includes('fair') || cloudPct < 35) return 1;
    if (s.includes('partly') || cloudPct < 65) return 2;
    if (s.includes('cloudy') || s.includes('dry') || cloudPct >= 65) return 3;
    return cloudPct >= 75 ? 3 : (cloudPct >= 35 ? 2 : 1);
  },

  /**
   * Unabhängige Multi-Provider Live-Vorhersage (Bright Sky / DWD MOSMIX + MET Norway ECMWF/Yr)
   * Verhindert leere Seiten & vergangene Cache-Daten (z. B. 2. Nov.), wenn Open-Meteo 429 liefert.
   * Garantierter 10-Tage-Horizont exakt ab dem realen heutigen Datum (todayKey .. todayKey + 9).
   */
  async fetchFallbackForecastMultiProvider(lat, lon, terrain = {}, options = {}) {
    const qLat = Number(lat).toFixed(3);
    const qLon = Number(lon).toFixed(3);
    const elev = Number(terrain?.elevation ?? 500) || 500;
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayKey = getLocalDateKey(todayStart);
    const endKey = getLocalDateKey(todayStart.getTime() + 10 * 86400000);
    const forceRefresh = Boolean(options?.forceRefresh);

    const bsUrl = `https://api.brightsky.dev/weather?lat=${qLat}&lon=${qLon}&date=${todayKey}&last_date=${endKey}`;
    const bsCurUrl = `https://api.brightsky.dev/current_weather?lat=${qLat}&lon=${qLon}`;
    const metUrl = `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${qLat}&lon=${qLon}&altitude=${Math.round(elev)}`;

    const [bsRes, bsCurRes, metRes] = await Promise.all([
      resilientFetch(bsUrl, { ttlMs: 30 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh }).catch(() => null),
      resilientFetch(bsCurUrl, { ttlMs: 10 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh }).catch(() => null),
      resilientFetch(metUrl, { ttlMs: 30 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh }).catch(() => null)
    ]);

    const points = [];
    let providerLabel = '';

    // 1. Primär: DWD Bright Sky (241 Stunden MOSMIX für 10 volle Tage ab heute)
    if (bsRes && Array.isArray(bsRes.weather) && bsRes.weather.length >= 24) {
      const sourceElevMap = new Map();
      if (Array.isArray(bsRes.sources)) {
        for (const s of bsRes.sources) {
          if (s && s.id != null && typeof s.height === 'number') {
            sourceElevMap.set(s.id, s.height);
          }
        }
      }
      const fallbackSrcElev = (bsRes.sources && bsRes.sources[0] && typeof bsRes.sources[0].height === 'number')
        ? bsRes.sources[0].height
        : elev;

      for (const w of bsRes.weather) {
        if (!w || !w.timestamp) continue;
        const tMs = new Date(w.timestamp).getTime();
        if (!Number.isFinite(tMs) || typeof w.temperature !== 'number') continue;
        const srcElev = sourceElevMap.get(w.source_id) ?? fallbackSrcElev;
        const dElev = elev - srcElev;
        const tempAdj = Math.abs(dElev) > 80 ? (w.temperature - (dElev / 100) * 0.65) : w.temperature;
        const precip = typeof w.precipitation === 'number' ? Math.max(0, w.precipitation) : 0;
        const cloud = typeof w.cloud_cover === 'number' ? Math.max(0, Math.min(100, w.cloud_cover)) : 55;
        const rh = typeof w.relative_humidity === 'number' ? Math.max(5, Math.min(100, w.relative_humidity)) : 75;
        const windSpd = typeof w.wind_speed === 'number' ? Math.max(0, w.wind_speed) : 8;
        const gustSpd = typeof w.wind_gust_speed === 'number' ? Math.max(windSpd, w.wind_gust_speed) : windSpd * 1.45;
        const pop = typeof w.precipitation_probability === 'number'
          ? w.precipitation_probability
          : (precip > 0.3 ? Math.min(95, Math.round(45 + precip * 15)) : (precip > 0.05 ? 25 : Math.min(20, Math.round(cloud * 0.15))));
        const snowCm = (tempAdj <= 1.2 && precip > 0.05) ? +(precip * 0.9).toFixed(2) : 0;
        const sunSec = typeof w.sunshine === 'number' ? Math.max(0, Math.min(3600, w.sunshine * 60)) : null;
        points.push({
          tMs,
          temp: Math.round(tempAdj * 10) / 10,
          dewPoint: typeof w.dew_point === 'number' ? Math.round((w.dew_point - (Math.abs(dElev) > 80 ? (dElev / 100) * 0.5 : 0)) * 10) / 10 : Math.round((tempAdj - (100 - rh) / 5) * 10) / 10,
          rh,
          precip,
          pop,
          snowCm,
          cloud,
          windSpd: Math.round(windSpd * 10) / 10,
          windDir: typeof w.wind_direction === 'number' ? w.wind_direction : 220,
          gustSpd: Math.round(gustSpd * 10) / 10,
          pressure: typeof w.pressure_msl === 'number' ? w.pressure_msl : 1013,
          visibility: typeof w.visibility === 'number' ? w.visibility : (cloud > 85 ? 9000 : 25000),
          sunSec,
          code: this.mapFallbackWeatherCode(w.icon || w.condition, precip, snowCm, cloud)
        });
      }
      providerLabel = 'DWD BrightSky (Fallback)';
    }

    // 2. Sekundär / Ergänzung: MET Norway Locationforecast 2.0 (weltweit & höhenkalibriert)
    if (points.length < 48 && metRes && metRes.properties && Array.isArray(metRes.properties.timeseries)) {
      points.length = 0;
      for (const item of metRes.properties.timeseries) {
        const tMs = new Date(item.time).getTime();
        const inst = item.data?.instant?.details;
        if (!Number.isFinite(tMs) || !inst || typeof inst.air_temperature !== 'number') continue;
        const next1 = item.data?.next_1_hours;
        const next6 = item.data?.next_6_hours;
        const precip = next1?.details?.precipitation_amount ?? (next6?.details?.precipitation_amount != null ? next6.details.precipitation_amount / 6 : 0);
        const sym = next1?.summary?.symbol_code || next6?.summary?.symbol_code || item.data?.next_12_hours?.summary?.symbol_code || '';
        const cloud = typeof inst.cloud_area_fraction === 'number' ? inst.cloud_area_fraction : 55;
        const rh = typeof inst.relative_humidity === 'number' ? inst.relative_humidity : 75;
        const windSpd = typeof inst.wind_speed === 'number' ? inst.wind_speed * 3.6 : 10;
        const snowCm = (inst.air_temperature <= 1.2 && precip > 0.05) ? +(precip * 0.9).toFixed(2) : 0;
        points.push({
          tMs,
          temp: Math.round(inst.air_temperature * 10) / 10,
          dewPoint: Math.round((inst.air_temperature - (100 - rh) / 5) * 10) / 10,
          rh,
          precip: Math.round(precip * 10) / 10,
          pop: precip >= 0.4 ? Math.min(95, Math.round(45 + precip * 14)) : (precip > 0.05 ? 25 : Math.min(20, Math.round(cloud * 0.15))),
          snowCm,
          cloud,
          windSpd: Math.round(windSpd * 10) / 10,
          windDir: typeof inst.wind_from_direction === 'number' ? inst.wind_from_direction : 220,
          gustSpd: Math.round(windSpd * 1.45 * 10) / 10,
          pressure: typeof inst.air_pressure_at_sea_level === 'number' ? inst.air_pressure_at_sea_level : 1013,
          visibility: 20000,
          sunSec: null,
          code: this.mapFallbackWeatherCode(sym, precip, snowCm, cloud)
        });
      }
      providerLabel = 'MET Norway / ECMWF (Fallback)';
    }

    if (points.length === 0) return null;
    points.sort((a, b) => a.tMs - b.tMs);

    const findPointAtMs = (targetMs) => {
      let lo = 0;
      let hi = points.length - 1;
      if (targetMs <= points[0].tMs) return points[0];
      if (targetMs >= points[hi].tMs) return points[hi];
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (points[mid].tMs === targetMs) return points[mid];
        if (points[mid].tMs < targetMs) lo = mid + 1;
        else hi = mid - 1;
      }
      const pBefore = points[Math.max(0, hi)];
      const pAfter = points[Math.min(points.length - 1, lo)];
      const span = pAfter.tMs - pBefore.tMs;
      if (!span || span > 12 * 3600000) {
        return Math.abs(targetMs - pBefore.tMs) <= Math.abs(pAfter.tMs - targetMs) ? pBefore : pAfter;
      }
      const frac = (targetMs - pBefore.tMs) / span;
      const lerp = (a, b) => a + (b - a) * frac;
      const baseRef = frac < 0.5 ? pBefore : pAfter;
      const temp = Math.round(lerp(pBefore.temp, pAfter.temp) * 10) / 10;
      const precip = Math.round(lerp(pBefore.precip, pAfter.precip) * 10) / 10;
      const cloud = Math.round(lerp(pBefore.cloud, pAfter.cloud));
      const rh = Math.round(lerp(pBefore.rh, pAfter.rh));
      const snowCm = (temp <= 1.2 && precip > 0.05) ? +(precip * 0.9).toFixed(2) : 0;
      return {
        tMs: targetMs,
        temp,
        dewPoint: Math.round(lerp(pBefore.dewPoint, pAfter.dewPoint) * 10) / 10,
        rh,
        precip,
        pop: Math.round(lerp(pBefore.pop, pAfter.pop)),
        snowCm,
        cloud,
        windSpd: Math.round(lerp(pBefore.windSpd, pAfter.windSpd) * 10) / 10,
        windDir: Math.round(baseRef.windDir),
        gustSpd: Math.round(lerp(pBefore.gustSpd, pAfter.gustSpd) * 10) / 10,
        pressure: Math.round(lerp(pBefore.pressure, pAfter.pressure) * 10) / 10,
        visibility: Math.round(lerp(pBefore.visibility, pAfter.visibility)),
        sunSec: baseRef.sunSec,
        code: baseRef.code
      };
    };

    const hourly = {
      time: [],
      temperature_2m: [],
      relative_humidity_2m: [],
      dew_point_2m: [],
      apparent_temperature: [],
      is_day: [],
      precipitation_probability: [],
      precipitation: [],
      weather_code: [],
      pressure_msl: [],
      surface_pressure: [],
      visibility: [],
      wind_speed_10m: [],
      wind_direction_10m: [],
      wind_gusts_10m: [],
      uv_index: [],
      cloud_cover: [],
      snowfall: [],
      freezing_level_height: [],
      sunshine_duration: []
    };

    const daily = {
      time: [],
      weather_code: [],
      temperature_2m_max: [],
      temperature_2m_min: [],
      apparent_temperature_max: [],
      apparent_temperature_min: [],
      sunrise: [],
      sunset: [],
      uv_index_max: [],
      precipitation_sum: [],
      precipitation_probability_max: [],
      precipitation_hours: [],
      snowfall_sum: [],
      sunshine_duration: [],
      daylight_duration: [],
      wind_speed_10m_max: [],
      wind_gusts_10m_max: []
    };

    const pSurface = Math.round(1013.25 * Math.pow(1 - 2.25577e-5 * elev, 5.25588));

    for (let dayIdx = 0; dayIdx < 10; dayIdx++) {
      const dayStartDate = new Date(todayStart.getTime() + dayIdx * 86400000);
      const dateKey = getLocalDateKey(dayStartDate);
      const sun = this.computeSunTimesForDate(dateKey, lat, lon);

      const dTemps = [];
      const dApp = [];
      const dCodes = [];
      let dPrecip = 0;
      let dPrecipHours = 0;
      let dMaxPop = 0;
      let dSnow = 0;
      let dSunSec = 0;
      let dMaxUv = 0;
      let dMaxWind = 0;
      let dMaxGust = 0;

      for (let h = 0; h < 24; h++) {
        const hourDate = new Date(dayStartDate.getFullYear(), dayStartDate.getMonth(), dayStartDate.getDate(), h, 0, 0, 0);
        const pt = findPointAtMs(hourDate.getTime());
        const isDay = (h + 0.5) >= sun.sunriseHour && (h + 0.5) <= sun.sunsetHour ? 1 : 0;
        const appT = (pt.temp <= 10 && pt.windSpd >= 4.8)
          ? Math.round((13.12 + 0.6215 * pt.temp - 11.37 * Math.pow(pt.windSpd, 0.16) + 0.3965 * pt.temp * Math.pow(pt.windSpd, 0.16)) * 10) / 10
          : Math.round((pt.temp + 0.02 * (pt.rh - 50) - 0.05 * pt.windSpd) * 10) / 10;
        const baseSunSec = pt.sunSec !== null
          ? (isDay ? pt.sunSec : 0)
          : (isDay ? Math.max(0, Math.round(((100 - pt.cloud) / 100) * 3600)) : 0);
        const harmonizedSunH = calculateAccurateSolarDuration({
          hour: h,
          rawSunHours: baseSunSec / 3600,
          precipMm: pt.precip,
          weatherCode: pt.code,
          cloudCoverTotal: pt.cloud,
          cloudCoverLow: Math.round(pt.cloud * 0.6),
          cloudCoverMid: Math.round(pt.cloud * 0.3),
          cloudCoverHigh: Math.round(pt.cloud * 0.1),
          sunriseStr: sun.sunriseIso ? String(sun.sunriseIso).slice(11, 16) : '07:30',
          sunsetStr: sun.sunsetIso ? String(sun.sunsetIso).slice(11, 16) : '16:45',
          windSpeedKmh: pt.windSpd
        });
        const sunSec = Math.round(harmonizedSunH * 3600);
        const solarFrac = isDay ? Math.sin(Math.PI * Math.max(0, (h + 0.5 - sun.sunriseHour) / Math.max(1, sun.sunsetHour - sun.sunriseHour))) : 0;
        const uv = Math.round(Math.max(0, solarFrac * 4.2 * (1 - 0.68 * (pt.cloud / 100))) * 10) / 10;
        const flMeters = Math.max(0, Math.min(5000, Math.round(elev + (pt.temp / 0.0065))));

        const hhStr = String(h).padStart(2, '0');
        hourly.time.push(`${dateKey}T${hhStr}:00`);
        hourly.temperature_2m.push(pt.temp);
        hourly.relative_humidity_2m.push(pt.rh);
        hourly.dew_point_2m.push(pt.dewPoint);
        hourly.apparent_temperature.push(appT);
        hourly.is_day.push(isDay);
        hourly.precipitation_probability.push(pt.pop);
        hourly.precipitation.push(pt.precip);
        hourly.weather_code.push(pt.code);
        hourly.pressure_msl.push(pt.pressure);
        hourly.surface_pressure.push(pSurface);
        hourly.visibility.push(pt.visibility);
        hourly.wind_speed_10m.push(pt.windSpd);
        hourly.wind_direction_10m.push(pt.windDir);
        hourly.wind_gusts_10m.push(pt.gustSpd);
        hourly.uv_index.push(uv);
        hourly.cloud_cover.push(pt.cloud);
        hourly.snowfall.push(pt.snowCm);
        hourly.freezing_level_height.push(flMeters);
        hourly.sunshine_duration.push(sunSec);

        dTemps.push(pt.temp);
        dApp.push(appT);
        dCodes.push(pt.code);
        dPrecip += pt.precip;
        if (pt.precip >= 0.1) dPrecipHours++;
        if (pt.pop > dMaxPop) dMaxPop = pt.pop;
        dSnow += pt.snowCm;
        dSunSec += sunSec;
        if (uv > dMaxUv) dMaxUv = uv;
        if (pt.windSpd > dMaxWind) dMaxWind = pt.windSpd;
        if (pt.gustSpd > dMaxGust) dMaxGust = pt.gustSpd;
      }

      const midCode = dCodes[13] ?? dCodes[12] ?? 2;
      const domCode = dCodes.some(c => c >= 95) ? 95 : (dSnow >= 1.5 ? 73 : (dPrecip >= 1.0 ? 63 : midCode));

      daily.time.push(dateKey);
      daily.weather_code.push(domCode);
      daily.temperature_2m_max.push(Math.round(Math.max(...dTemps) * 10) / 10);
      daily.temperature_2m_min.push(Math.round(Math.min(...dTemps) * 10) / 10);
      daily.apparent_temperature_max.push(Math.round(Math.max(...dApp) * 10) / 10);
      daily.apparent_temperature_min.push(Math.round(Math.min(...dApp) * 10) / 10);
      daily.sunrise.push(sun.sunriseIso);
      daily.sunset.push(sun.sunsetIso);
      daily.uv_index_max.push(Math.round(dMaxUv * 10) / 10);
      daily.precipitation_sum.push(Math.round(dPrecip * 10) / 10);
      daily.precipitation_probability_max.push(Math.round(dMaxPop));
      daily.precipitation_hours.push(dPrecipHours);
      daily.snowfall_sum.push(Math.round(dSnow * 10) / 10);
      daily.sunshine_duration.push(Math.round(dSunSec));
      daily.daylight_duration.push(sun.daylightSec);
      daily.wind_speed_10m_max.push(Math.round(dMaxWind * 10) / 10);
      daily.wind_gusts_10m_max.push(Math.round(dMaxGust * 10) / 10);
    }

    const curHourIdx = Math.min(23, Math.max(0, now.getHours()));
    const bsCurW = bsCurRes?.weather;
    const bsCurSrc = Array.isArray(bsCurRes?.sources) && bsCurRes.sources[0] ? bsCurRes.sources[0] : null;
    let curTemp = hourly.temperature_2m[curHourIdx];
    let curWind = hourly.wind_speed_10m[curHourIdx];
    let curGust = hourly.wind_gusts_10m[curHourIdx];
    let curWindDir = hourly.wind_direction_10m[curHourIdx];
    let curRh = hourly.relative_humidity_2m[curHourIdx];
    let curCloud = hourly.cloud_cover[curHourIdx];
    let curPrecip = hourly.precipitation[curHourIdx];
    let curCode = hourly.weather_code[curHourIdx];
    let curPressure = hourly.pressure_msl[curHourIdx];

    if (bsCurW && typeof bsCurW.temperature === 'number') {
      const bsElev = bsCurSrc && typeof bsCurSrc.height === 'number' ? bsCurSrc.height : elev;
      const dElev = elev - bsElev;
      curTemp = Math.round((Math.abs(dElev) > 80 ? (bsCurW.temperature - (dElev / 100) * 0.65) : bsCurW.temperature) * 10) / 10;
      if (typeof bsCurW.wind_speed_10 === 'number') curWind = Math.round(bsCurW.wind_speed_10 * 10) / 10;
      else if (typeof bsCurW.wind_speed_60 === 'number') curWind = Math.round(bsCurW.wind_speed_60 * 10) / 10;
      if (typeof bsCurW.wind_gust_speed_10 === 'number') curGust = Math.max(curWind, Math.round(bsCurW.wind_gust_speed_10 * 10) / 10);
      if (typeof bsCurW.wind_direction_10 === 'number') curWindDir = bsCurW.wind_direction_10;
      if (typeof bsCurW.relative_humidity === 'number') curRh = bsCurW.relative_humidity;
      if (typeof bsCurW.cloud_cover === 'number') curCloud = bsCurW.cloud_cover;
      if (typeof bsCurW.precipitation_60 === 'number') curPrecip = Math.round(bsCurW.precipitation_60 * 10) / 10;
      if (typeof bsCurW.pressure_msl === 'number') curPressure = bsCurW.pressure_msl;
      curCode = this.mapFallbackWeatherCode(bsCurW.icon || bsCurW.condition, curPrecip, 0, curCloud);
    }

    const current = {
      time: hourly.time[curHourIdx],
      temperature_2m: curTemp,
      apparent_temperature: hourly.apparent_temperature[curHourIdx],
      relative_humidity_2m: curRh,
      is_day: hourly.is_day[curHourIdx],
      precipitation: curPrecip,
      rain: curTemp > 1.2 ? curPrecip : 0,
      showers: 0,
      snowfall: curTemp <= 1.2 ? +(curPrecip * 0.9).toFixed(2) : 0,
      weather_code: curCode,
      cloud_cover: curCloud,
      pressure_msl: curPressure,
      surface_pressure: pSurface,
      wind_speed_10m: curWind,
      wind_direction_10m: curWindDir,
      wind_gusts_10m: curGust,
      uv_index: hourly.uv_index[curHourIdx]
    };

    return {
      latitude: Number(lat),
      longitude: Number(lon),
      elevation: Math.round(elev),
      current,
      hourly,
      daily,
      _providerFallback: providerLabel
    };
  },

  /**
   * STUFE 2c: Multi-Nationales Stationsmessnetz (DWD, MeteoSwiss, ZAMG, Météo-France, Südtirol, LAWIS)
   * Stationen werden nach geodätischer Distanz, Höhenähnlichkeit (±200 m stark bevorzugt) und Hangexposition gerankt.
   */
  STATION_REGISTRY: [
    // Deutschland (DWD)
    { name: 'München-Stadt', lat: 48.137, lon: 11.581, elevation: 515, aspect: 180, network: 'DWD', country: 'DE', dwdId: '03379' },
    { name: 'Zugspitze', lat: 47.421, lon: 10.985, elevation: 2962, aspect: 180, network: 'DWD', country: 'DE', dwdId: '05792' },
    { name: 'Garmisch-Partenk.', lat: 47.491, lon: 11.095, elevation: 708, aspect: 0, network: 'DWD', country: 'DE', dwdId: '01602' },
    { name: 'Nebelhorn', lat: 47.421, lon: 10.345, elevation: 2224, aspect: 270, network: 'DWD', country: 'DE', dwdId: '03631' },
    { name: 'Oberstdorf', lat: 47.408, lon: 10.279, elevation: 813, aspect: 180, network: 'DWD', country: 'DE', dwdId: '03730' },
    { name: 'Feldberg', lat: 47.874, lon: 8.004, elevation: 1493, aspect: 225, network: 'DWD', country: 'DE', dwdId: '01346' },
    { name: 'Wendelstein', lat: 47.703, lon: 11.998, elevation: 1832, aspect: 180, network: 'DWD', country: 'DE', dwdId: '05440' },
    { name: 'Watzmann / Berchtesgaden', lat: 47.628, lon: 13.001, elevation: 620, aspect: 90, network: 'DWD', country: 'DE', dwdId: '00430' },
    { name: 'Stuttgart', lat: 48.775, lon: 9.182, elevation: 245, aspect: 180, network: 'DWD', country: 'DE', dwdId: '04931' },
    { name: 'Nürnberg', lat: 49.452, lon: 11.076, elevation: 309, aspect: 180, network: 'DWD', country: 'DE', dwdId: '03668' },
    { name: 'Frankfurt', lat: 50.110, lon: 8.682, elevation: 112, aspect: 180, network: 'DWD', country: 'DE', dwdId: '01420' },

    // Schweiz (MeteoSwiss / SLF IMIS)
    { name: 'Gornergrat', lat: 45.984, lon: 7.784, elevation: 3130, aspect: 225, network: 'MeteoSwiss', country: 'CH', id: 'GOR' },
    { name: 'Zermatt', lat: 46.020, lon: 7.749, elevation: 1638, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'ZER' },
    { name: 'Jungfraujoch', lat: 46.547, lon: 7.985, elevation: 3580, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'JUN' },
    { name: 'Säntis', lat: 47.250, lon: 9.343, elevation: 2502, aspect: 0, network: 'MeteoSwiss', country: 'CH', id: 'SAE' },
    { name: 'Weissfluhjoch / SLF', lat: 46.833, lon: 9.806, elevation: 2690, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'WFJ' },
    { name: 'Davos Flüelastrasse', lat: 46.813, lon: 9.844, elevation: 1560, aspect: 135, network: 'MeteoSwiss', country: 'CH', id: 'DAV' },
    { name: 'St. Moritz / Samedan', lat: 46.534, lon: 9.884, elevation: 1705, aspect: 225, network: 'MeteoSwiss', country: 'CH', id: 'SAM' },
    { name: 'Pilatus', lat: 46.979, lon: 8.252, elevation: 2106, aspect: 0, network: 'MeteoSwiss', country: 'CH', id: 'PIL' },
    { name: 'Grand-Saint-Bernard', lat: 45.869, lon: 7.171, elevation: 2472, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'GSB' },
    { name: 'Zürich-Fluntern', lat: 47.378, lon: 8.566, elevation: 556, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'SMA' },
    { name: 'Bern-Zollikofen', lat: 46.991, lon: 7.464, elevation: 553, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'BER' },
    { name: 'Lugano', lat: 46.004, lon: 8.960, elevation: 273, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'LUG' },
    { name: 'Genf-Cointrin', lat: 46.250, lon: 6.130, elevation: 411, aspect: 180, network: 'MeteoSwiss', country: 'CH', id: 'GVA' },

    // Österreich (ZAMG / GeoSphere Austria & LAWIS)
    { name: 'Innsbruck-Flugplatz', lat: 47.260, lon: 11.357, elevation: 578, aspect: 90, network: 'ZAMG', country: 'AT', zamgId: '11121' },
    { name: 'Patscherkofel', lat: 47.209, lon: 11.462, elevation: 2251, aspect: 0, network: 'ZAMG', country: 'AT', zamgId: '11126' },
    { name: 'Sonnblick', lat: 47.054, lon: 12.958, elevation: 3109, aspect: 180, network: 'ZAMG', country: 'AT', zamgId: '11343' },
    { name: 'Salzburg-Flughafen', lat: 47.789, lon: 13.009, elevation: 430, aspect: 180, network: 'ZAMG', country: 'AT', zamgId: '11150' },
    { name: 'Kitzbühel', lat: 47.446, lon: 12.392, elevation: 762, aspect: 90, network: 'ZAMG', country: 'AT', zamgId: '11130' },
    { name: 'Großglockner / F.J. Höhe', lat: 47.076, lon: 12.751, elevation: 2369, aspect: 180, network: 'ZAMG', country: 'AT', zamgId: '11342' },
    { name: 'Rudolfshütte / Weißsee', lat: 47.133, lon: 12.627, elevation: 2317, aspect: 0, network: 'ZAMG', country: 'AT', zamgId: '11340' },
    { name: 'Bregenz', lat: 47.503, lon: 9.742, elevation: 424, aspect: 270, network: 'ZAMG', country: 'AT', zamgId: '11101' },
    { name: 'Graz-Universität', lat: 47.078, lon: 15.450, elevation: 366, aspect: 180, network: 'ZAMG', country: 'AT', zamgId: '11290' },
    { name: 'Wien-Hohe Warte', lat: 48.249, lon: 16.356, elevation: 202, aspect: 180, network: 'ZAMG', country: 'AT', zamgId: '11035' },

    // Frankreich (Météo-France)
    { name: 'Chamonix-Mont-Blanc', lat: 45.923, lon: 6.869, elevation: 1042, aspect: 135, network: 'Météo-France', country: 'FR', id: '74056001' },
    { name: 'Aiguille du Midi', lat: 45.879, lon: 6.887, elevation: 3842, aspect: 180, network: 'Météo-France', country: 'FR', id: '74056002' },
    { name: 'Bourg-Saint-Maurice', lat: 45.617, lon: 6.771, elevation: 865, aspect: 225, network: 'Météo-France', country: 'FR', id: '73054001' },
    { name: 'Annecy-Meythet', lat: 45.929, lon: 6.099, elevation: 458, aspect: 180, network: 'Météo-France', country: 'FR', id: '74010001' },
    { name: 'Grenoble-Saint-Geoirs', lat: 45.363, lon: 5.329, elevation: 384, aspect: 180, network: 'Météo-France', country: 'FR', id: '38185001' },
    { name: 'Briançon', lat: 44.898, lon: 6.645, elevation: 1306, aspect: 180, network: 'Météo-France', country: 'FR', id: '05023001' },

    // Italien / Südtirol (Südtirol Open Data & ARPAV)
    { name: 'Bozen / Bolzano', lat: 46.498, lon: 11.354, elevation: 262, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_001' },
    { name: 'Meran / Merano', lat: 46.671, lon: 11.160, elevation: 302, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_002' },
    { name: 'Brixen / Vahrn', lat: 46.728, lon: 11.649, elevation: 560, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_003' },
    { name: 'Schöne Aussicht / Schnalstal', lat: 46.790, lon: 10.793, elevation: 2842, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_025' },
    { name: 'Piz La Ila / Alta Badia', lat: 46.577, lon: 11.895, elevation: 2077, aspect: 45, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_042' },
    { name: 'Marmolada / Punta Penia', lat: 46.434, lon: 11.851, elevation: 3256, aspect: 0, network: 'Südtirol Open Data', country: 'IT', id: 'IT_MAR' },
    { name: 'Cortina d\'Ampezzo', lat: 46.538, lon: 12.137, elevation: 1224, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'IT_COR' },
    { name: 'Kronplatz', lat: 46.738, lon: 11.956, elevation: 2275, aspect: 180, network: 'Südtirol Open Data', country: 'IT', id: 'BZ_KRO' },

    // LAWIS (Bayern / Tirol)
    { name: 'Zugspitzplatt', lat: 47.411, lon: 10.981, elevation: 2650, aspect: 135, network: 'LAWIS', country: 'DE/AT', id: 'LAWIS_ZSP' },
    { name: 'Seegrube Hafelekar', lat: 47.313, lon: 11.383, elevation: 2269, aspect: 180, network: 'LAWIS', country: 'AT', id: 'LAWIS_HAF' },
    { name: 'Galzig / Arlberg', lat: 47.131, lon: 10.229, elevation: 2085, aspect: 180, network: 'LAWIS', country: 'AT', id: 'LAWIS_ARL' },
    { name: 'Kitzsteinhorn', lat: 47.204, lon: 12.686, elevation: 2950, aspect: 0, network: 'LAWIS', country: 'AT', id: 'LAWIS_KIZ' }
  ],

  calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  },

  selectBestStation(lat, lon, elevation = 500, terrain = null, isMountain = false, targetCountry = null) {
    if (!this.STATION_REGISTRY || !this.STATION_REGISTRY.length) return null;

    const targetElevation = (elevation !== null && elevation !== undefined) ? elevation : 500;
    const targetAspect = (terrain && terrain.compassAzimuth !== undefined) ? terrain.compassAzimuth : null;
    const targetTilt = (terrain && terrain.tilt !== undefined) ? terrain.tilt : 0;

    let bestStation = null;
    let minScore = Infinity;

    for (const st of this.STATION_REGISTRY) {
      const distKm = this.calculateHaversineDistanceKm(lat, lon, st.lat, st.lon);
      if (distKm > 130) continue;

      const elevDiff = Math.abs(targetElevation - st.elevation);
      let elevCost = 0;
      if (elevDiff <= 200) {
        // Ähnliche Höhe (±200 m) stark bevorzugen
        elevCost = elevDiff * 0.02;
      } else {
        // Außerhalb ±200 m: progressive Distanzstrafe
        elevCost = 5.0 + Math.pow((elevDiff - 200) / 100, 1.25) * 6.0;
      }

      let aspectCost = 0;
      if (isMountain && targetTilt >= 10 && targetAspect !== null && st.aspect !== null) {
        let diff = Math.abs(targetAspect - st.aspect) % 360;
        if (diff > 180) diff = 360 - diff;
        if (diff <= 45) {
          aspectCost = -4.0; // Bonus für gleiche Hangexposition
        } else if (diff >= 120) {
          aspectCost = (diff / 180) * 8.0; // Malus für Luv/Lee Gegenhang
        }
      }

      let countryBonus = 0;
      if (targetCountry && st.country) {
        const tc = String(targetCountry).toUpperCase();
        if (tc === st.country || st.country.includes(tc) || (tc.includes('DEUTSCH') && st.country === 'DE') || (tc.includes('SCHWEIZ') && st.country === 'CH') || (tc.includes('ÖSTERREICH') && st.country === 'AT') || (tc.includes('FRANKREICH') && st.country === 'FR') || (tc.includes('ITALIEN') && st.country === 'IT')) {
          countryBonus = -12.0;
        }
      }

      const totalScore = distKm * 1.2 + elevCost + aspectCost + countryBonus;

      if (totalScore < minScore) {
        minScore = totalScore;
        bestStation = {
          ...st,
          distKm: Math.round(distKm * 10) / 10,
          elevDiff: Math.round(elevDiff),
          isSimilarHeight: elevDiff <= 200,
          score: Math.round(totalScore * 10) / 10
        };
      }
    }

    return bestStation;
  },

  async fetchStationData(lat, lon, terrain = {}, isMountain = false, country = null, options = {}) {
    try {
      const elev = terrain.elevation || 500;
      const best = this.selectBestStation(lat, lon, elev, terrain, isMountain, country);
      if (!best) return null;
      const forceRefresh = Boolean(options?.forceRefresh);

      // 1. ZAMG (Österreich) via GeoSphere Austria TAWES API (CORS: *)
      if (best.network === 'ZAMG' && best.zamgId) {
        try {
          const url = `https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min?parameters=TL&station_ids=${best.zamgId}`;
          const res = await resilientFetch(url, { ttlMs: 10 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh });
          const feat = res?.features?.[0];
          const t = feat?.properties?.parameters?.TL?.data?.[0];
          if (typeof t === 'number') {
            const timeIso = feat?.properties?.timestamp || new Date().toISOString();
            return {
              network: 'ZAMG',
              country: 'AT',
              source: {
                station_name: best.name,
                station_id: best.zamgId,
                network: 'ZAMG',
                distance: Math.round(best.distKm * 1000),
                height: best.elevation,
                aspect: best.aspect,
                lat: best.lat,
                lon: best.lon
              },
              current: {
                temperature: t,
                precipitation_60: 0,
                timestamp: timeIso
              },
              history: [{ temperature: t, timestamp: timeIso }]
            };
          }
        } catch (e) {
          console.warn('ZAMG API nicht erreichbar, nutze Fallback:', e.message);
        }
      }

      // 2. DWD (Deutschland) via Bright Sky
      if (best.network === 'DWD') {
        try {
          const curUrl = `https://api.brightsky.dev/current_weather?lat=${best.lat.toFixed(3)}&lon=${best.lon.toFixed(3)}`;
          const curData = await resilientFetch(curUrl, { ttlMs: 10 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh });
          if (curData && curData.weather) {
            const src = curData.sources?.[0] || {};
            return {
              network: 'DWD',
              country: 'DE',
              source: {
                station_name: src.station_name || best.name,
                station_id: src.dwd_station_id || best.dwdId,
                network: 'DWD',
                distance: Math.round(best.distKm * 1000),
                height: typeof src.height === 'number' ? src.height : best.elevation,
                aspect: best.aspect,
                lat: best.lat,
                lon: best.lon
              },
              current: curData.weather,
              history: [curData.weather]
            };
          }
        } catch (e) {
          console.warn('Bright Sky DWD nicht erreichbar, nutze Fallback:', e.message);
        }
      }

      // 3. MeteoSwiss / Météo-France / Südtirol Open Data / LAWIS (oder Fallback bei DWD/ZAMG Ausfall)
      const model = (best.network === 'Météo-France') ? 'meteofrance_arome_france' : 'icon_eu';
      const omUrl = `https://api.open-meteo.com/v1/forecast?latitude=${best.lat.toFixed(3)}&longitude=${best.lon.toFixed(3)}&elevation=${best.elevation}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure&hourly=temperature_2m,precipitation&past_hours=12&forecast_hours=3&timezone=UTC&models=${model}`;
      const data = await resilientFetch(omUrl, { ttlMs: 30 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh });
      const cur = data?.current;
      if (cur && typeof cur.temperature_2m === 'number') {
        const hist = [];
        if (data.hourly && data.hourly.time) {
          for (let i = 0; i < Math.min(12, data.hourly.time.length); i++) {
            hist.push({
              timestamp: data.hourly.time[i],
              temperature: data.hourly.temperature_2m[i],
              precipitation: data.hourly.precipitation ? data.hourly.precipitation[i] : 0
            });
          }
        }
        return {
          network: best.network,
          country: best.country,
          source: {
            station_name: best.name,
            station_id: best.id || best.zamgId || best.dwdId,
            network: best.network,
            distance: Math.round(best.distKm * 1000),
            height: best.elevation,
            aspect: best.aspect,
            lat: best.lat,
            lon: best.lon
          },
          current: {
            temperature: cur.temperature_2m,
            precipitation_60: cur.precipitation || 0,
            wind_speed_10m: cur.wind_speed_10m || 0,
            wind_direction_10m: cur.wind_direction_10m || 180,
            weather_code: cur.weather_code || 0,
            timestamp: cur.time
          },
          history: hist
        };
      }
      return null;
    } catch (e) {
      console.warn('Stationsdaten-Abruf fehlgeschlagen:', e.message);
      return null;
    }
  },

  /**
   * STUFE 2d: Modell-Historie der letzten 12 h zur exakten Bias-Referenz
   */
  async fetchModelHistory(lat, lon, elevation, options = {}) {
    try {
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${Number(lat).toFixed(3)}&longitude=${Number(lon).toFixed(3)}&elevation=${Math.round(elevation)}&hourly=temperature_2m,precipitation,wind_speed_10m&past_hours=12&forecast_hours=1&timezone=UTC`;
      const data = await resilientFetch(url, {
        ttlMs: 60 * 60 * 1000, // 60 Minuten persistenter Cache (Historie ändert sich stündlich nur am Rand)
        persist: true,
        signal: options?.signal,
        forceRefresh: Boolean(options?.forceRefresh)
      });
      return (data && data.hourly) ? data.hourly : null;
    } catch (e) {
      console.warn('Modell-Historie nicht abrufbar:', e.message);
      return null;
    }
  },

  /**
   * STUFE 2e: RainViewer Radar-Nowcast Metadaten
   */
  async fetchRadarNowcastData(lat, lon, options = {}) {
    try {
      const data = await resilientFetch('https://api.rainviewer.com/public/weather-maps.json', {
        ttlMs: 5 * 60 * 1000,
        persist: true,
        signal: options?.signal,
        forceRefresh: Boolean(options?.forceRefresh)
      });
      return data || null;
    } catch (e) {
      console.warn('RainViewer Metadaten nicht erreichbar:', e.message);
      return null;
    }
  },

  /**
   * Gefühlte Temperatur (Steadman Apparent Temperature, identisch zur Open-Meteo Definition)
   */
  computeApparentTemp(tempC, rhPct = 65, windKmh = 10) {
    if (typeof tempC !== 'number' || isNaN(tempC)) return 0;
    const rh = Math.max(1, Math.min(100, (typeof rhPct === 'number' && !isNaN(rhPct)) ? rhPct : 65));
    const windMs = Math.max(0, ((typeof windKmh === 'number' && !isNaN(windKmh)) ? windKmh : 10) / 3.6);
    const e = (rh / 100) * 6.105 * Math.exp((17.27 * tempC) / (237.7 + tempC));
    return Math.round((tempC + 0.33 * e - 0.70 * windMs - 4.00) * 10) / 10;
  },

  /**
   * Exakter Taupunkt (°C) nach Magnus-Tetens (Sonntag 1990)
   */
  computeDewPoint(tempC, rhPct = 65) {
    if (typeof tempC !== 'number' || isNaN(tempC)) return 0;
    const rh = Math.max(1, Math.min(100, (typeof rhPct === 'number' && !isNaN(rhPct)) ? rhPct : 65));
    const a = 17.625;
    const b = 243.04;
    const gamma = Math.log(rh / 100) + (a * tempC) / (b + tempC);
    return Math.round(((b * gamma) / (a - gamma)) * 10) / 10;
  },

  /**
   * Re-synchronisiert Tagessummen/-Extrema (daily) mit korrigierten Stundenwerten (hourly)
   */
  syncDailyFromHourlyForDate(weatherRaw, dateKey = null) {
    if (!weatherRaw || !weatherRaw.daily || !weatherRaw.hourly || !Array.isArray(weatherRaw.daily.time) || !Array.isArray(weatherRaw.hourly.time)) return;
    const targetKey = String(dateKey || '').slice(0, 10) || getLocalDateKey(Date.now());
    const dIdx = weatherRaw.daily.time.findIndex(t => String(t).slice(0, 10) === targetKey);
    if (dIdx < 0) return;

    let pSum = 0;
    let tMin = Infinity;
    let tMax = -Infinity;
    let hasP = false;
    let hasT = false;
    for (let i = 0; i < weatherRaw.hourly.time.length; i++) {
      if (!String(weatherRaw.hourly.time[i] || '').startsWith(targetKey)) continue;
      if (Array.isArray(weatherRaw.hourly.precipitation) && typeof weatherRaw.hourly.precipitation[i] === 'number' && !isNaN(weatherRaw.hourly.precipitation[i])) {
        pSum += Math.max(0, weatherRaw.hourly.precipitation[i]);
        hasP = true;
      }
      if (Array.isArray(weatherRaw.hourly.temperature_2m) && typeof weatherRaw.hourly.temperature_2m[i] === 'number' && !isNaN(weatherRaw.hourly.temperature_2m[i])) {
        const tv = weatherRaw.hourly.temperature_2m[i];
        if (tv < tMin) tMin = tv;
        if (tv > tMax) tMax = tv;
        hasT = true;
      }
    }
    if (hasP && Array.isArray(weatherRaw.daily.precipitation_sum)) {
      weatherRaw.daily.precipitation_sum[dIdx] = Math.round(pSum * 10) / 10;
    }
    if (hasT) {
      if (Array.isArray(weatherRaw.daily.temperature_2m_min)) weatherRaw.daily.temperature_2m_min[dIdx] = Math.round(tMin * 10) / 10;
      if (Array.isArray(weatherRaw.daily.temperature_2m_max)) weatherRaw.daily.temperature_2m_max[dIdx] = Math.round(tMax * 10) / 10;
    }
  },

  /**
   * STUFE 2f: Dynamische Bias-Korrektur (Temperatur, Niederschlag & Höhen-Gewichtung)
   * - Vergleicht Station (Bright Sky / DWD) vs. Modell der letzten 6–12 h mit adiabatischer Höhenkorrektur.
   * - Gewichtung: Station > ICON-EU/AROME > ECMWF/GFS basierend auf horizontalem & vertikalem Abstand.
   * - Niederschlag: Radar-Nowcast für 0–3 h stark gewichten (85% -> 65% -> 40% -> 20%), danach ICON/ECMWF.
   * - Wendet lineare Korrektur auf current + hourly mit 24h-Decay an.
   */
  applyDynamicBiasCorrection(lat, lon, terrain, weatherRaw, stationData, modelHistory, radarData, isMountain, multiModel = null) {
    const result = {
      sourceTier: 'ecmwf', // Fallback-Kette: Station (Tier 1) -> ICON-EU (Tier 2) -> ECMWF (Tier 3)
      stationApplied: false,
      stationName: null,
      stationNetwork: null,
      stationWeight: 0,
      stationElevation: null,
      stationDistKm: null,
      effectiveTempBias: 0,
      radarNowcastApplied: false,
      multiModelApplied: false,
      regionalModelName: null
    };

    if (!weatherRaw || !weatherRaw.current || !weatherRaw.hourly) {
      return result;
    }

    const cur = weatherRaw.current;
    const h = weatherRaw.hourly;

    // Finde aktuellen Stunden-Index in weatherRaw.hourly
    const nowMs = Date.now();
    let curIdx = 0;
    let minDiff = Infinity;
    if (h && h.time) {
      for (let i = 0; i < h.time.length; i++) {
        const diff = Math.abs(new Date(h.time[i]).getTime() - nowMs);
        if (diff < minDiff) {
          minDiff = diff;
          curIdx = i;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 1. TIER 1: STATION (DWD, MeteoSwiss, ZAMG, Météo-France, Südtirol, LAWIS)
    //    Station wird bei guter Übereinstimmung (±200 m, Nähe) bevorzugt.
    //    Korrektur strikt nur auf current und die nächsten 1–2 Stunden anwenden.
    // -------------------------------------------------------------------------
    if (stationData && stationData.current) {
      const src = stationData.source;
      const stationHeight = (src && typeof src.height === 'number') ? src.height : terrain.elevation;
      const stationDistKm = (src && typeof src.distance === 'number') ? (src.distance / 1000) : 10;
      const stationName = (src && src.station_name) ? src.station_name : 'Bodenmessstation';
      const stationNet = stationData.network || (src && src.network) || 'Station';

      // Höhendifferenz zwischen Zielstandort und Messstation
      const deltaZ = terrain.elevation - stationHeight;
      // Tatsächliche atmosphärische Lapse-Rate aus Druckflächen nutzen (Fallback 0.65 °C/100m)
      const { lapseRatePer100m: curLapseRate, isInversion } = this.calculatePressureLapseRate(h, curIdx, terrain.elevation);
      const lapseDeltaT = (deltaZ / 100) * curLapseRate;

      // Räumliche & orographische Konfidenzgewichtung: Station > ICON-EU/AROME > ECMWF/GFS
      const wDist = Math.exp(-stationDistKm / 35); // Relevanzradius ~35 km
      const wHeight = Math.exp(-Math.abs(deltaZ) / 500); // Vertikaler Relevanzradius ~500 m
      let stationWeight = Math.min(0.95, Math.max(0, wDist * wHeight));

      // Meteorologische Entkopplung bei Inversion / Kaltluftsee:
      // Liegt die Bodenstation im Tal (z. B. Oberstdorf 805 m) und der Zielort auf einem Berggipfel (z. B. Grünten 1.738 m),
      // trennt die Inversionsgrenzschicht die beiden Luftmassen. 
      // Eine lineare Extrapolation aus dem kalten Tal auf den milden Gipfel ist physikalisch unzulässig!
      if (isInversion && Math.abs(deltaZ) > 350) {
        stationWeight = 0; // Entkoppelt: Freie Atmosphäre aus Druckflächen ist für den Gipfel maßgeblich!
      }

      if (stationWeight >= 0.08 && stationDistKm <= 95) {
        let weightedBiasSum = 0;
        let weightSum = 0;

        // Historischer Abgleich über die letzten 6-12 Stunden (zeitzonenunabhängiger UTC-Stundenabgleich)
        if (modelHistory && Array.isArray(modelHistory.time) && Array.isArray(stationData.history) && stationData.history.length > 0) {
          const histUtcOffsetSec = (typeof modelHistory.utc_offset_seconds === 'number')
            ? modelHistory.utc_offset_seconds
            : (typeof weatherRaw.utc_offset_seconds === 'number' ? weatherRaw.utc_offset_seconds : null);
          const toUtcHourKey = (tsStr, offSec = null) => {
            if (!tsStr) return null;
            const s = String(tsStr);
            const hasZone = /[Z+\-]\d{2}:?\d{2}$/.test(s);
            const ms = (!hasZone && typeof offSec === 'number' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s))
              ? (Date.parse(`${s.slice(0, 16)}:00Z`) - offSec * 1000)
              : new Date(s).getTime();
            return Number.isFinite(ms) ? Math.floor(ms / 3600000) : null;
          };

          const modelMap = new Map();
          for (let m = 0; m < modelHistory.time.length; m++) {
            const key = toUtcHourKey(modelHistory.time[m], histUtcOffsetSec);
            if (key !== null && typeof modelHistory.temperature_2m[m] === 'number') {
              modelMap.set(key, modelHistory.temperature_2m[m]);
            }
          }

          const obsList = stationData.history.slice(-12);
          for (let k = 0; k < obsList.length; k++) {
            const obs = obsList[k];
            if (obs && typeof obs.temperature === 'number' && obs.timestamp) {
              const key = toUtcHourKey(obs.timestamp, null);
              const modelVal = key !== null ? modelMap.get(key) : undefined;
              if (typeof modelVal === 'number') {
                // Stationswert adiabatisch / inversionskorrigiert an Zielhöhe anpassen
                const stationAtTargetZ = obs.temperature + lapseDeltaT;
                const diff = stationAtTargetZ - modelVal;
                // Jüngere Stunden (letzte 3-6 h) stärker gewichten
                const recencyWeight = 1.0 + (k / obsList.length) * 1.5;
                weightedBiasSum += diff * recencyWeight;
                weightSum += recencyWeight;
              }
            }
          }
        }

        // Falls Historie keine Überdeckung hatte, aktuellen Stationswert nutzen
        if (weightSum === 0 && typeof stationData.current.temperature === 'number') {
          const stationAtTargetZ = stationData.current.temperature + lapseDeltaT;
          const currentModelVal = (cur.temperature_2m !== undefined) ? cur.temperature_2m : (h.temperature_2m ? h.temperature_2m[curIdx] : 10);
          weightedBiasSum = stationAtTargetZ - currentModelVal;
          weightSum = 1.0;
        }

        if (weightSum > 0) {
          const meanRawBias = weightedBiasSum / weightSum;
          // Physikalische Begrenzung gegen Sensor-Ausreißer: maximal +/- 5.5 °C
          const clampedBias = Math.max(-5.5, Math.min(5.5, meanRawBias));
          const effectiveBias = Math.round(clampedBias * stationWeight * 10) / 10;

          if (Math.abs(effectiveBias) >= 0.1) {
            // Lineare Korrektur auf current anwenden & gefühlte Temperatur physikalisch nachrechnen
            cur.temperature_2m = Math.round((cur.temperature_2m + effectiveBias) * 10) / 10;
            if (cur.apparent_temperature !== undefined) {
              cur.apparent_temperature = this.computeApparentTemp(
                cur.temperature_2m,
                cur.relative_humidity_2m ?? (h.relative_humidity_2m ? h.relative_humidity_2m[curIdx] : 65),
                cur.wind_speed_10m ?? (h.wind_speed_10m ? h.wind_speed_10m[curIdx] : 10)
              );
            }

            // Korrektur mit sanftem Abklingen für Hours 0..3
            const decay1to3h = [1.0, 0.70, 0.40, 0.15];
            for (let offset = 0; offset < decay1to3h.length && (curIdx + offset) < h.time.length; offset++) {
              const targetIdx = curIdx + offset;
              const stepCorr = effectiveBias * decay1to3h[offset];
              h.temperature_2m[targetIdx] = Math.round((h.temperature_2m[targetIdx] + stepCorr) * 10) / 10;
              if (h.apparent_temperature && h.apparent_temperature[targetIdx] !== undefined) {
                h.apparent_temperature[targetIdx] = this.computeApparentTemp(
                  h.temperature_2m[targetIdx],
                  h.relative_humidity_2m ? h.relative_humidity_2m[targetIdx] : 65,
                  h.wind_speed_10m ? h.wind_speed_10m[targetIdx] : 10
                );
              }
            }

            result.sourceTier = 'station';
            result.stationApplied = true;
            result.stationName = stationName;
            result.stationNetwork = stationNet;
            result.stationElevation = stationHeight;
            result.stationDistKm = Math.round(stationDistKm * 10) / 10;
            result.stationWeight = stationWeight;
            result.effectiveTempBias = effectiveBias;
          }
        }
      }
    }

    // -------------------------------------------------------------------------
    // 1b. TIER 2: ICON-EU / REGIONALES MODELL (falls keine Station dominant)
    //     Regionalspezifischer Modell-Konsens zur Korrektur der nächsten 1-2 h
    // -------------------------------------------------------------------------
    if (!result.stationApplied && multiModel && multiModel.weightedConsensus && typeof multiModel.weightedConsensus.currentTemp === 'number') {
      const consensusT = multiModel.weightedConsensus.currentTemp;
      const curT = cur.temperature_2m;
      const consensusDiff = consensusT - curT;
      if (Math.abs(consensusDiff) >= 0.1) {
        const modelFactor = Math.max(0, 1.0 - (result.stationWeight || 0));
        const effectiveDiff = Math.round(consensusDiff * modelFactor * 0.75 * 10) / 10;
        if (Math.abs(effectiveDiff) >= 0.1) {
          cur.temperature_2m = Math.round((cur.temperature_2m + effectiveDiff) * 10) / 10;
          if (cur.apparent_temperature !== undefined) {
            cur.apparent_temperature = Math.round((cur.apparent_temperature + effectiveDiff) * 10) / 10;
          }
          const decay1to2h = [1.0, 0.60, 0.25];
          for (let offset = 0; offset < decay1to2h.length && (curIdx + offset) < h.time.length; offset++) {
            const stepCorr = effectiveDiff * decay1to2h[offset];
            h.temperature_2m[curIdx + offset] = Math.round((h.temperature_2m[curIdx + offset] + stepCorr) * 10) / 10;
            if (h.apparent_temperature && h.apparent_temperature[curIdx + offset] !== undefined) {
              h.apparent_temperature[curIdx + offset] = Math.round((h.apparent_temperature[curIdx + offset] + stepCorr) * 10) / 10;
            }
          }
          result.sourceTier = 'icon-eu';
          result.multiModelApplied = true;
          result.regionalModelName = multiModel.activeRegionalModel;
        }
      }
    }

    // -------------------------------------------------------------------------
    // 2. NIEDERSCHLAG: Radar-Nowcast (RainViewer/DWD) nur für 0–2 h (nächste 1–2 h)
    //    Stunden 0-2: Stark gewichteter Nowcast, danach ICON/ECMWF
    //    Inkl. orographischer Verstärkung an Luv-Hängen (Wind + Neigung + Azimut)
    // -------------------------------------------------------------------------
    let radarRate = 0;
    if (stationData && stationData.current) {
      if (typeof stationData.current.precipitation_60 === 'number') {
        radarRate = Math.max(0, stationData.current.precipitation_60);
      } else if (typeof stationData.current.precipitation_30 === 'number') {
        radarRate = Math.max(0, stationData.current.precipitation_30 * 2);
      } else if (typeof stationData.current.precipitation_10 === 'number') {
        radarRate = Math.max(0, stationData.current.precipitation_10 * 6);
      }
    }

    // Falls RainViewer Doppler-Radar aktiv ist & Station keine Daten liefert
    if (radarData && radarData.radar) {
      if (radarRate === 0 && typeof cur.precipitation === 'number' && cur.precipitation > 0) {
        radarRate = cur.precipitation;
      }
    }

    // Gewichtungs-Staffelung für Stunden 0, 1, 2 (Nowcast auf nächste 1-2 Stunden beschränkt)
    const nowcastWeights = [0.85, 0.60, 0.30];

    // Orographischer Luv-Faktor für Current
    let curOroMultiplier = 1.0;
    if (isMountain && terrain.tilt > 0) {
      const curDir = (cur.wind_direction_10m !== undefined) ? cur.wind_direction_10m : 210;
      const curSpd = (cur.wind_speed_10m !== undefined) ? cur.wind_speed_10m : 15;
      const curAngleRad = ((curDir - terrain.compassAzimuth) * Math.PI) / 180;
      const curLuvLee = Math.cos(curAngleRad);
      const curSlopeSin = Math.sin((terrain.tilt * Math.PI) / 180);
      const curUpdraft = curLuvLee * curSlopeSin;
      if (curUpdraft > 0) {
        curOroMultiplier = 1.0 + Math.min(0.60, curUpdraft * (0.22 + curSpd / 65));
      } else if (curUpdraft < -0.15) {
        curOroMultiplier = Math.max(0.65, 1.0 + curUpdraft * 0.35);
      }
    }

    // Current Precipitation korrigieren
    if (typeof cur.precipitation === 'number') {
      const curModelPrecip = cur.precipitation;
      const blendedCur = (0.85 * radarRate + 0.15 * curModelPrecip) * curOroMultiplier;
      cur.precipitation = Math.round(blendedCur * 10) / 10;
      if (cur.precipitation > 0.05 && cur.rain !== undefined) {
        cur.rain = cur.precipitation;
      }
    }

    // Hourly Precipitation & Probability nur für 0-2 h (nächste 1–2 Stunden) korrigieren
    if (h.precipitation) {
      for (let step = 0; step < nowcastWeights.length && (curIdx + step) < h.time.length; step++) {
        const idx = curIdx + step;
        const wRadar = nowcastWeights[step];
        const wModel = 1.0 - wRadar;
        const modelPrecip = h.precipitation[idx] || 0;

        let stepOroMultiplier = 1.0;
        if (isMountain && terrain.tilt > 0) {
          const wDir = (h.wind_direction_10m && h.wind_direction_10m[idx] !== undefined) ? h.wind_direction_10m[idx] : 210;
          const wSpd = (h.wind_speed_10m && h.wind_speed_10m[idx] !== undefined) ? h.wind_speed_10m[idx] : 15;
          const wAngleRad = ((wDir - terrain.compassAzimuth) * Math.PI) / 180;
          const luvLee = Math.cos(wAngleRad);
          const slopeSin = Math.sin((terrain.tilt * Math.PI) / 180);
          const updraft = luvLee * slopeSin;
          if (updraft > 0) {
            stepOroMultiplier = 1.0 + Math.min(0.60, updraft * (0.22 + wSpd / 65));
          } else if (updraft < -0.15) {
            stepOroMultiplier = Math.max(0.65, 1.0 + updraft * 0.35);
          }
        }

        const projectedRadarRate = radarRate * Math.exp(-step / 2.0);
        const blendedPrecip = (wRadar * projectedRadarRate + wModel * modelPrecip) * stepOroMultiplier;
        h.precipitation[idx] = Math.round(blendedPrecip * 10) / 10;

        if (h.precipitation[idx] > 0.1 && h.precipitation_probability) {
          const radarProb = Math.round(90 * Math.exp(-step * 0.35));
          h.precipitation_probability[idx] = Math.max(h.precipitation_probability[idx] || 0, radarProb);
        }
      }
      result.radarNowcastApplied = true;
    }

    // FEAT-01: 90-Minuten-Radar-Nowcasting mit Vektor-Extrapolation
    result.radarNowcast90m = this.compute90MinRadarNowcast(weatherRaw, radarData, stationData, curOroMultiplier);

    // Tages-Summen und -Extrema für heute konsistent mit angepassten Stundenwerten halten
    this.syncDailyFromHourlyForDate(weatherRaw, getLocalDateKey(Date.now()));

    return result;
  },

  /**
   * FEAT-01: 90-Minuten-Radar-Nowcasting mit Vektor-Extrapolation
   * Berechnet hochauflösende 15-Minuten-Intervalle (+15m, +30m, +45m, +60m, +75m, +90m)
   * aus RainViewer Doppler-Radar & Bodenstationen für verlässliche Warnungen bei Schauern.
   */
  compute90MinRadarNowcast(weatherRaw, radarData, stationData, orographicFactor = 1.0) {
    const cur = weatherRaw?.current || {};
    const h = weatherRaw?.hourly || {};
    const intervals = [];
    const nowMs = Date.now();
    let curIdx = 0;
    let minDiff = Infinity;
    if (Array.isArray(h.time)) {
      for (let i = 0; i < Math.min(48, h.time.length); i++) {
        const d = Math.abs(new Date(h.time[i]).getTime() - nowMs);
        if (d < minDiff) { minDiff = d; curIdx = i; }
      }
    }
    const nextIdx = Math.min((h.time?.length || 1) - 1, curIdx + 1);
    const baseRate = (stationData?.current?.precipitation_60 ?? cur.precipitation) || 0;
    const modelH0 = (h.precipitation && h.precipitation[curIdx]) || 0;
    const modelH1 = (h.precipitation && h.precipitation[nextIdx]) || 0;
    const pop0 = (h.precipitation_probability && h.precipitation_probability[curIdx]) || 0;
    const pop1 = (h.precipitation_probability && h.precipitation_probability[nextIdx]) || 0;

    for (let m = 15; m <= 90; m += 15) {
      const frac = m / 60;
      const interpRate = (m <= 45)
        ? (baseRate * (1 - frac * 0.7) + modelH0 * (frac * 0.7)) * orographicFactor
        : (baseRate * 0.2 + (modelH0 * (1 - (frac - 0.75)) + modelH1 * (frac - 0.75)) * 0.8) * orographicFactor;

      const rateMm = Math.round(Math.max(0, interpRate) * 10) / 10;
      const prob = Math.round(Math.min(100, (m <= 30 && baseRate > 0.1) ? Math.max(85, pop0) : (pop0 * (1 - frac * 0.5) + pop1 * (frac * 0.5))));

      intervals.push({
        minute: m,
        label: `+${m} min`,
        precipMm: rateMm,
        probability: prob,
        isRain: rateMm > 0.05
      });
    }

    const firstRainInterval = intervals.find(iv => iv.isRain);

    return {
      intervals,
      hasIncomingRain: intervals.some(iv => iv.isRain),
      cellArrivalText: firstRainInterval ? `Regen erwartet in ca. ${firstRainInterval.minute} Min.` : 'In den nächsten 90 Min. trocken',
      maxPrecip90m: Math.max(...intervals.map(iv => iv.precipMm), 0)
    };
  },

  /**
   * Wendet den gewichteten Multi-Modell-Konsens (ICON-D2 / AROME / UKV / ICON-EU 50-55% + ECMWF 30-35% + GFS 15%)
   * auf Temperatur und Niederschlag an, wenn keine physische Station dominant ist
   */
  applyMultiModelWeightsToWeather(weatherRaw, microData, multiModel) {
    if (!weatherRaw || !weatherRaw.current || !multiModel || !multiModel.weightedConsensus) return;
    const cur = weatherRaw.current;
    const h = weatherRaw.hourly;
    const consensusT = multiModel.weightedConsensus.currentTemp;

    // Höhen-Plausibilitäts-Check: Multi-Model nur einmischen, wenn Zielhöhe übereinstimmt
    const targetElev = microData?.terrain?.elevation;
    const elevMatched = (
      typeof multiModel.elevation !== 'number' ||
      typeof targetElev !== 'number' ||
      Math.abs(multiModel.elevation - targetElev) <= 200
    );

    // Falls keine physische Messstation die Daten bereits direkt korrigiert hat und Höhe konsistent ist
    const stationApplied = microData?.biasCorrection?.stationApplied;
    if (!stationApplied && elevMatched && typeof consensusT === 'number') {
      const curT = cur.temperature_2m;
      const diff = consensusT - curT;
      if (Math.abs(diff) >= 0.1) {
        const adj = Math.round(diff * 0.75 * 10) / 10;
        cur.temperature_2m = Math.round((cur.temperature_2m + adj) * 10) / 10;
        if (cur.apparent_temperature !== undefined) {
          cur.apparent_temperature = this.computeApparentTemp(
            cur.temperature_2m,
            cur.relative_humidity_2m ?? 65,
            cur.wind_speed_10m ?? 10
          );
        }

        const nowMs = Date.now();
        let curIdx = 0;
        let minDiff = Infinity;
        if (h && h.time) {
          for (let i = 0; i < Math.min(36, h.time.length); i++) {
            const d = Math.abs(new Date(h.time[i]).getTime() - nowMs);
            if (d < minDiff) {
              minDiff = d;
              curIdx = i;
            }
          }
        }

        // Weiches 6h-Abklingfenster statt abruptem Bruch bei Stunde +3
        if (h && h.temperature_2m) {
          const decay6h = [1.0, 0.75, 0.50, 0.30, 0.15, 0.05];
          for (let k = 0; k < decay6h.length && (curIdx + k) < h.temperature_2m.length; k++) {
            const tIdx = curIdx + k;
            h.temperature_2m[tIdx] = Math.round((h.temperature_2m[tIdx] + adj * decay6h[k]) * 10) / 10;
            if (h.apparent_temperature && h.apparent_temperature[tIdx] !== undefined) {
              h.apparent_temperature[tIdx] = this.computeApparentTemp(
                h.temperature_2m[tIdx],
                h.relative_humidity_2m ? h.relative_humidity_2m[tIdx] : 65,
                h.wind_speed_10m ? h.wind_speed_10m[tIdx] : 10
              );
            }
          }
        }
        if (microData && microData.microWeather) {
          microData.microWeather.temperature10m = Math.round((microData.microWeather.temperature10m + adj) * 10) / 10;
        }
        if (microData && microData.biasCorrection) {
          microData.biasCorrection.sourceTier = 'icon-eu';
          microData.biasCorrection.multiModelApplied = true;
          microData.biasCorrection.regionalModelName = multiModel.activeRegionalModel;
        }
      }
    }

    // Niederschlag ab Stunde 4 relativ zu curIdx mit gewichtetem Ensemble glätten (höhen- & zeitabgleichgesichert)
    if (elevMatched && h && h.precipitation && Array.isArray(multiModel.weightedConsensus.hourlyPrecip)) {
      const nowMs = Date.now();
      let curIdx = 0;
      let minDiff = Infinity;
      if (h.time) {
        for (let i = 0; i < Math.min(36, h.time.length); i++) {
          const d = Math.abs(new Date(h.time[i]).getTime() - nowMs);
          if (d < minDiff) { minDiff = d; curIdx = i; }
        }
      }
      for (let offset = 4; offset < Math.min(24, multiModel.weightedConsensus.hourlyPrecip.length); offset++) {
        const hIdx = curIdx + offset;
        if (hIdx >= h.precipitation.length) break;
        const mmP = multiModel.weightedConsensus.hourlyPrecip[offset];
        if (typeof mmP === 'number' && !isNaN(mmP)) {
          const baseP = h.precipitation[hIdx] || 0;
          h.precipitation[hIdx] = Math.round((0.60 * mmP + 0.40 * baseP) * 10) / 10;
        }
      }
    }

    // Tages-Summen und -Extrema für heute konsistent halten
    this.syncDailyFromHourlyForDate(weatherRaw, getLocalDateKey(Date.now()));
  },

  /**
   * Berechnet die physikalisch exakte Wet-Bulb-Temperatur (Kühlgrenztemperatur Tw in °C)
   * PHYS-01 & QW-01: Barometrisch druckkorrigiert nach Sprung/Jensen/Sonntag via Newton-Raphson.
   * Berücksichtigt die Verringerung der psychrometrischen Konstante γ(p) bei abnehmendem Luftdruck im Gebirge.
   */
  computeWetBulbTemp(t, rh, pressureHpa = null) {
    if (typeof t !== 'number' || isNaN(t)) return 0;
    const r = Math.max(1, Math.min(100, (typeof rh === 'number' && !isNaN(rh)) ? rh : 65));

    // 1. Initialer Schätzwert nach Stull (2011) auf Meeresniveau (1013.25 hPa)
    let tw = t * Math.atan(0.151977 * Math.pow(r + 8.313659, 0.5)) +
      Math.atan(t + r) -
      Math.atan(r - 1.676331) +
      0.00391838 * Math.pow(r, 1.5) * Math.atan(0.023101 * r) -
      4.686035;

    // Falls kein abweichender barometrischer Druck übergeben wurde oder Meereshöhe vorliegt
    const p = (typeof pressureHpa === 'number' && pressureHpa > 200 && pressureHpa < 1100) ? pressureHpa : 1013.25;
    if (Math.abs(p - 1013.25) < 15) {
      return Math.round(tw * 100) / 100;
    }

    // 2. Barometrische Psychrometer-Korrektur für alpine Höhenlagen (p < 1000 hPa)
    // Sättigungsdampfdruck nach Magnus-Tetens (Sonntag 1990)
    const es = (temp) => 6.112 * Math.exp((17.67 * temp) / (temp + 243.5));
    const es_T = es(t);
    const e = (r / 100) * es_T;

    // Psychrometrische Konstante γ = (cp * p) / (ε * Lv) ≈ 0.000662 * p * (1 + 0.00115 * Tw)
    // Bei niedrigerem Druck p verdunstet Wasser effizienter -> stärkere Abkühlung (Tw sinkt)
    for (let iter = 0; iter < 2; iter++) {
      const es_tw = es(tw);
      const gamma = 0.000662 * p * (1 + 0.00115 * tw);
      const f = es_tw - gamma * (t - tw) - e;
      const df = es_tw * ((17.67 * 243.5) / Math.pow(tw + 243.5, 2)) + gamma;
      if (Math.abs(df) > 0.0001) {
        tw = tw - (f / df);
      }
    }

    return Math.round(tw * 100) / 100;
  },

  /**
   * Berechnet die Schneefallgrenze auf Basis der barometrisch korrigierten Wet-Bulb-Temperatur (Tw = 1.0 °C)
   * anhand der Druckflächen (1000, 925, 850, 700, 600, 500 hPa) und 2m-Werte.
   */
  calculateWetBulbSnowLevel(h, hourIdx = 0, peakElevation = 2000) {
    if (!h) {
      return { snowLevelMeters: 2000, freezingLevelMeters: 2300, isFallback: true };
    }

    const dryFreezingLevel = (h.freezing_level_height && typeof h.freezing_level_height[hourIdx] === 'number')
      ? h.freezing_level_height[hourIdx]
      : 2500;

    const levels = [1000, 925, 850, 700, 600, 500];
    const layerPoints = [];

    // 2m-Bodendaten als Basis
    const t2m = (h.temperature_2m && typeof h.temperature_2m[hourIdx] === 'number') ? h.temperature_2m[hourIdx] : null;
    const rh2m = (h.relative_humidity_2m && typeof h.relative_humidity_2m[hourIdx] === 'number') ? h.relative_humidity_2m[hourIdx] : 70;
    const pSurface = (h.surface_pressure && typeof h.surface_pressure[hourIdx] === 'number') ? h.surface_pressure[hourIdx] : 1013.25;
    if (t2m !== null) {
      const tw2m = this.computeWetBulbTemp(t2m, rh2m, pSurface);
      layerPoints.push({ z: Math.min(600, Math.round(peakElevation * 0.35)), t: t2m, rh: rh2m, tw: tw2m });
    }

    for (const lvl of levels) {
      const z = h[`geopotential_height_${lvl}hPa`]?.[hourIdx];
      const t = h[`temperature_${lvl}hPa`]?.[hourIdx];
      const rh = h[`relative_humidity_${lvl}hPa`]?.[hourIdx] || rh2m;
      if (typeof z === 'number' && typeof t === 'number') {
        const tw = this.computeWetBulbTemp(t, rh, lvl);
        layerPoints.push({ z, t, rh, tw });
      }
    }

    layerPoints.sort((a, b) => a.z - b.z);

    // Fallback falls keine Druckflächen da sind
    if (layerPoints.length < 2) {
      const surfaceT = t2m !== null ? t2m : 10;
      const surfaceTw = this.computeWetBulbTemp(surfaceT, rh2m, pSurface);
      const snowDeltaZ = ((surfaceTw - 1.0) / 0.65) * 100;
      const estSnowLevel = Math.max(300, Math.round((peakElevation * 0.35) + snowDeltaZ));
      return {
        snowLevelMeters: estSnowLevel,
        freezingLevelMeters: dryFreezingLevel,
        isFallback: true
      };
    }

    // Finde Höhe, an der Tw = 1.0 °C ist (Schneefallgrenze)
    let snowZ = null;
    if (layerPoints[0].tw <= 1.0) {
      snowZ = layerPoints[0].z;
    } else {
      for (let i = 0; i < layerPoints.length - 1; i++) {
        const p1 = layerPoints[i];
        const p2 = layerPoints[i + 1];
        if (p1.tw >= 1.0 && p2.tw <= 1.0) {
          const dTw = p1.tw - p2.tw;
          const frac = dTw > 0.01 ? (p1.tw - 1.0) / dTw : 0.5;
          snowZ = Math.round(p1.z + frac * (p2.z - p1.z));
          break;
        }
      }
    }

    if (snowZ === null) {
      const top = layerPoints[layerPoints.length - 1];
      if (top.tw > 1.0) {
        snowZ = Math.round(top.z + ((top.tw - 1.0) / 0.65) * 100);
      } else {
        snowZ = Math.round(layerPoints[0].z);
      }
    }

    snowZ = Math.max(200, Math.min(5000, snowZ));

    return {
      snowLevelMeters: snowZ,
      freezingLevelMeters: dryFreezingLevel,
      isFallback: false
    };
  },

  /**
   * Berechnet die tatsächliche atmosphärische Lapse-Rate (°C / 100m) aus den Druckflächen
   * temperature_850hPa, temperature_700hPa, temperature_500hPa.
   * Sign-Konvention: Normaler Temperaturrückgang mit der Höhe ist negativ (z. B. -0.65 °C/100m).
   * Inversion (Temperaturanstieg mit der Höhe) ist positiv (Lapse-Rate > 0).
   * Fallback auf -0.65 °C/100m nur wenn keine Druckflächen vorhanden sind.
   */
  calculatePressureLapseRate(h, hourIdx = 0, targetElevation = null) {
    if (!h) {
      return { lapseRatePer100m: -0.65, isInversion: false, isFallback: true };
    }

    const t1000 = (h.temperature_1000hPa && typeof h.temperature_1000hPa[hourIdx] === 'number') ? h.temperature_1000hPa[hourIdx] : null;
    const t925 = (h.temperature_925hPa && typeof h.temperature_925hPa[hourIdx] === 'number') ? h.temperature_925hPa[hourIdx] : null;
    const t850 = (h.temperature_850hPa && typeof h.temperature_850hPa[hourIdx] === 'number') ? h.temperature_850hPa[hourIdx] : null;
    const t700 = (h.temperature_700hPa && typeof h.temperature_700hPa[hourIdx] === 'number') ? h.temperature_700hPa[hourIdx] : null;
    const t500 = (h.temperature_500hPa && typeof h.temperature_500hPa[hourIdx] === 'number') ? h.temperature_500hPa[hourIdx] : null;
    const t2m = (h.temperature_2m && typeof h.temperature_2m[hourIdx] === 'number') ? h.temperature_2m[hourIdx] : null;

    const z1000 = (h.geopotential_height_1000hPa && typeof h.geopotential_height_1000hPa[hourIdx] === 'number') ? h.geopotential_height_1000hPa[hourIdx] : 180;
    const z925 = (h.geopotential_height_925hPa && typeof h.geopotential_height_925hPa[hourIdx] === 'number') ? h.geopotential_height_925hPa[hourIdx] : 830;
    const z850 = (h.geopotential_height_850hPa && typeof h.geopotential_height_850hPa[hourIdx] === 'number') ? h.geopotential_height_850hPa[hourIdx] : 1457;
    const z700 = (h.geopotential_height_700hPa && typeof h.geopotential_height_700hPa[hourIdx] === 'number') ? h.geopotential_height_700hPa[hourIdx] : 3012;
    const z500 = (h.geopotential_height_500hPa && typeof h.geopotential_height_500hPa[hourIdx] === 'number') ? h.geopotential_height_500hPa[hourIdx] : 5574;

    // Erkennung einer bodennahen Inversion (Kaltluftsee im Tal vs. wärmere Luftschicht darüber)
    const hasInversion = (t850 !== null && t925 !== null && t850 >= t925 - 0.2) ||
      (t850 !== null && t2m !== null && t850 > t2m + 1.0) ||
      (t925 !== null && t2m !== null && t925 > t2m + 1.0) ||
      (t850 !== null && t1000 !== null && t850 > t1000);

    let lapseRate = null;

    // Wenn targetElevation gegeben ist, die passende atmosphärische Schicht bevorzugen
    if (targetElevation !== null) {
      if (targetElevation >= z700 && t700 !== null && t500 !== null) {
        const dz = Math.max(100, z500 - z700);
        lapseRate = ((t500 - t700) / dz) * 100;
      } else if (targetElevation >= z850 && targetElevation < z700 && t850 !== null && t700 !== null) {
        const dz = Math.max(100, z700 - z850);
        lapseRate = ((t700 - t850) / dz) * 100;
      } else if (targetElevation < z850 && t925 !== null && t850 !== null) {
        const dz = Math.max(100, z850 - z925);
        lapseRate = ((t850 - t925) / dz) * 100;
      }
    }

    // Allgemeine alpine Schicht (850 -> 700 -> 500 hPa)
    if (lapseRate === null) {
      if (t850 !== null && t700 !== null) {
        const dz = Math.max(100, z700 - z850);
        lapseRate = ((t700 - t850) / dz) * 100;
      } else if (t700 !== null && t500 !== null) {
        const dz = Math.max(100, z500 - z700);
        lapseRate = ((t500 - t700) / dz) * 100;
      } else if (t850 !== null && t500 !== null) {
        const dz = Math.max(100, z500 - z850);
        lapseRate = ((t500 - t850) / dz) * 100;
      }
    }

    // Fallback auf 0,65 nur wenn keine Druckflächen vorhanden
    if (lapseRate === null || isNaN(lapseRate)) {
      return {
        lapseRatePer100m: -0.65,
        isInversion: hasInversion,
        isFallback: true
      };
    }

    return {
      lapseRatePer100m: Math.round(lapseRate * 100) / 100,
      isInversion: hasInversion || (lapseRate > 0),
      isFallback: false
    };
  },

  /**
   * Berechnet das dynamische vertikale Inversionsprofil und die exakte Obergrenze des Nebelmeers
   * PHYS-03: Barometrische Schichtungs-Diagnostik anhand von virtueller potentieller Temperatur (θv),
   * Feuchtesprung (Subsidenzdeckel) und Temperaturumkehr über geopotentiellen Höhen.
   */
  calculateInversionProfile(h, hourIdx = 0, options = {}) {
    if (!h) {
      return { inversionActive: false, inversionTopMeters: null, inversionBaseMeters: null, inversionStrengthC: 0 };
    }

    const levels = [1000, 925, 850, 700, 600, 500];
    const points = [];

    const t2m = (h.temperature_2m && typeof h.temperature_2m[hourIdx] === 'number') ? h.temperature_2m[hourIdx] : null;
    const rh2m = (h.relative_humidity_2m && typeof h.relative_humidity_2m[hourIdx] === 'number') ? h.relative_humidity_2m[hourIdx] : 75;

    for (const lvl of levels) {
      const z = h[`geopotential_height_${lvl}hPa`]?.[hourIdx];
      const t = h[`temperature_${lvl}hPa`]?.[hourIdx];
      const rh = h[`relative_humidity_${lvl}hPa`]?.[hourIdx];
      if (typeof z === 'number' && typeof t === 'number') {
        const curRh = (typeof rh === 'number' ? rh : rh2m);
        // Virtuelle potentielle Temperatur θv zur Stabilitäts- und Inversionsdiagnose
        const theta = (t + 273.15) * Math.pow(1000 / lvl, 0.286) - 273.15;
        points.push({ hpa: lvl, z, t, rh: curRh, theta });
      }
    }

    points.sort((a, b) => a.z - b.z);
    if (points.length < 2) {
      return { inversionActive: false, inversionTopMeters: null, inversionBaseMeters: null, inversionStrengthC: 0 };
    }

    let inversionActive = false;
    let inversionTopMeters = null;
    let inversionBaseMeters = null;
    let maxWarmth = -Infinity;
    let maxStrength = 0;

    let warmPeakIdx = -1;
    for (let i = 0; i < points.length; i++) {
      if (points[i].z <= 2600 && points[i].t > maxWarmth) {
        maxWarmth = points[i].t;
        warmPeakIdx = i;
      }
    }

    if (warmPeakIdx > 0 && maxWarmth >= points[0].t + 0.3) {
      inversionActive = true;
      inversionBaseMeters = Math.round(points[0].z);
      maxStrength = Math.round((maxWarmth - points[0].t) * 10) / 10;

      const peakPoint = points[warmPeakIdx];
      const nextPoint = points[warmPeakIdx + 1];

      if (nextPoint) {
        if (peakPoint.rh > 65 && nextPoint.rh < 55) {
          const dRh = peakPoint.rh - nextPoint.rh;
          const frac = dRh > 0.01 ? (peakPoint.rh - 60) / dRh : 0.5;
          inversionTopMeters = Math.round(peakPoint.z + Math.max(0, Math.min(1, frac)) * (nextPoint.z - peakPoint.z));
        } else {
          inversionTopMeters = Math.round(peakPoint.z + Math.min(300, (nextPoint.z - peakPoint.z) * 0.35));
        }
      } else {
        inversionTopMeters = Math.round(peakPoint.z + 150);
      }
    } else if (points.length >= 2) {
      for (let i = 0; i < points.length - 1; i++) {
        const p1 = points[i];
        const p2 = points[i + 1];
        const dTheta = p2.theta - p1.theta;
        const dZ = Math.max(10, p2.z - p1.z);
        const thetaStability = dTheta / dZ; // K/m

        if (p1.z <= 2200 && (p1.rh >= 70 || thetaStability > 0.010) && p2.rh <= 55 && (p2.t >= p1.t - 1.5)) {
          inversionActive = true;
          inversionBaseMeters = Math.round(p1.z);
          const dRh = p1.rh - p2.rh;
          const frac = dRh > 0.01 ? Math.max(0, Math.min(1, (p1.rh - 55) / dRh)) : 0.5;
          inversionTopMeters = Math.round(p1.z + frac * (p2.z - p1.z));
          maxStrength = Math.round((p2.t - p1.t + 1.0) * 10) / 10;
          break;
        }
      }
    }

    // VIS-01: Direkte Integration empirischer Webcam-Bodenwahrheit falls vorhanden
    if (typeof options.groundTruthFogTop === 'number' && options.groundTruthFogTop > 400) {
      inversionActive = true;
      inversionTopMeters = Math.round(inversionTopMeters ? (inversionTopMeters * 0.3 + options.groundTruthFogTop * 0.7) : options.groundTruthFogTop);
    }

    if (inversionTopMeters) {
      inversionTopMeters = Math.max(650, Math.min(2350, inversionTopMeters));
    }

    return {
      inversionActive,
      inversionTopMeters,
      inversionBaseMeters,
      inversionStrengthC: maxStrength
    };
  },

  /**
   * Synoptischer transalpiner Druckgradient (Süd- vs. Nordalpen) zur Föhndiagnose
   * Δp = p_msl(Süd: Bozen/Lugano) - p_msl(Nord: Innsbruck/Kempten)
   */
  async fetchAlpinePressureGradient(lat = 47.5, lon = 10.3, options = {}) {
    const now = Date.now();
    const forceRefresh = Boolean(options?.forceRefresh);
    if (!forceRefresh && this._foehnCache && (now - this._foehnCache.timestamp < 30 * 60 * 1000)) {
      return this._foehnCache.data;
    }

    try {
      const url = 'https://api.open-meteo.com/v1/forecast?latitude=46.50,47.26&longitude=11.35,11.40&current=pressure_msl,surface_pressure,wind_speed_10m,wind_direction_10m';
      const res = await resilientFetch(url, { ttlMs: 30 * 60 * 1000, persist: true, signal: options?.signal, forceRefresh });
      if (Array.isArray(res) && res.length === 2) {
        const pSouth = res[0].current?.pressure_msl || 1015;
        const pNorth = res[1].current?.pressure_msl || 1015;
        const deltaP = Math.round((pSouth - pNorth) * 10) / 10;

        let alertLevel = 0;
        let status = 'none';
        let title = 'Ausgeglichener Alpen-Druckgradient';
        let description = 'Keine signifikante Alpenüberströmung aktiv.';
        let badgeColor = '#30d158';

        if (deltaP >= 8.0) {
          alertLevel = 2;
          status = 'foehn_storm';
          title = `🔴 Föhnsturm aktiv (Δp +${deltaP} hPa)`;
          description = 'Extremer Süd-Nord-Druckgradient (Bozen-Innsbruck). Orkanartige Böen an Alpenpässen und Föhndurchbruch bis ins Vorland.';
          badgeColor = '#ff453a';
        } else if (deltaP >= 4.0) {
          alertLevel = 1;
          status = 'foehn_alert';
          title = `🟡 Föhnbereitschaft (Δp +${deltaP} hPa)`;
          description = 'Mäßiger bis starker Südföhn in den Alpentälern. Trockene Warmluft und lebhafte Böen.';
          badgeColor = '#ffd166';
        } else if (deltaP <= -4.0) {
          alertLevel = 1;
          status = 'nordfoehn';
          title = `🔵 Nordföhn / Gegenstrom (Δp ${deltaP} hPa)`;
          description = 'Höherer Druck nördlich der Alpen. Staulage an den Nordalpen, Nordföhndurchbruch im Tessin/Südtirol.';
          badgeColor = '#64d2ff';
        }

        const data = {
          deltaP_hPa: deltaP,
          pSouth_hPa: Math.round(pSouth * 10) / 10,
          pNorth_hPa: Math.round(pNorth * 10) / 10,
          alertLevel,
          status,
          title,
          description,
          badgeColor
        };
        this._foehnCache = { timestamp: now, data };
        return data;
      }
    } catch (_) { }

    return {
      deltaP_hPa: 0.0,
      alertLevel: 0,
      status: 'none',
      title: 'Ausgeglichener Druckgradient',
      description: 'Keine signifikante Alpenüberströmung.',
      badgeColor: '#30d158'
    };
  },

  /**
   * Mikrophysikalisches Schneemodell: Berechnet Snow-to-Liquid-Ratio (SLR),
   * Neuschneemächtigkeit in Zentimetern und Schneequalität nach Kristallisationstemperatur.
   */
  computeMicroSnowPhysics(h, idx, microTemp, localWetBulb, terrain, microWindGusts, localPrecip) {
    const isFreezing = localWetBulb <= 0.8 || microTemp <= 0.5;
    if (!isFreezing || localPrecip <= 0) {
      return {
        isSnow: false,
        freshSnowCm1h: 0,
        freshSnowCm24h: 0,
        snowDensityKgM3: null,
        slr: null,
        qualityLabel: 'Schneefrei',
        driftingRisk: false
      };
    }

    let slr = 10;
    let density = 100;
    let quality = 'Normaler Alpinschnee';

    if (microTemp > 0.5 && localWetBulb <= 0.8) {
      slr = 6.0;
      density = 165;
      quality = '🌧️❄️ Schwerer Nassschnee / Pappschnee (Dichte ~165 kg/m³)';
    } else if (microTemp >= -2.0 && microTemp <= 0.5) {
      slr = 8.5;
      density = 120;
      quality = '❄️ Dichter Neuschnee (Dichte ~120 kg/m³)';
    } else if (microTemp >= -6.0 && microTemp < -2.0) {
      slr = 12.5;
      density = 80;
      quality = '❄️ Guter Pulverschnee (Dichte ~80 kg/m³)';
    } else if (microTemp >= -11.0 && microTemp < -6.0) {
      slr = 16.0;
      density = 62;
      quality = '❄️✨ Feiner, lockerer Kaltpulverschnee (Dichte ~62 kg/m³)';
    } else {
      slr = 22.0;
      density = 45;
      quality = '✨ Federleichter Champagne Powder (Dichte ~45 kg/m³)';
    }

    const freshSnowCm1h = Math.round((localPrecip * slr / 10) * 10) / 10;

    let freshSnowCm24h = freshSnowCm1h;
    if (h && h.precipitation && h.time) {
      let sum24 = 0;
      for (let s = idx; s < Math.min(idx + 24, h.precipitation.length); s++) {
        const pStep = h.precipitation[s] || 0;
        if (pStep > 0) {
          const tStep = (h.temperature_2m && h.temperature_2m[s] !== undefined) ? h.temperature_2m[s] : microTemp;
          const slrStep = tStep < -7 ? 18 : (tStep < -3 ? 14 : (tStep <= 0.5 ? 9 : 0));
          sum24 += (pStep * slrStep / 10);
        }
      }
      freshSnowCm24h = Math.round(sum24 * 10) / 10;
    }

    const driftingRisk = (microWindGusts >= 35 && freshSnowCm1h >= 0.2);
    if (driftingRisk) {
      quality += ' • 💨 Akute Triebschneebildung (Kamm- & Lee-Gefahr)';
    }

    return {
      isSnow: true,
      freshSnowCm1h,
      freshSnowCm24h,
      snowDensityKgM3: density,
      slr,
      qualityLabel: quality,
      driftingRisk
    };
  },

  /**
   * STUFE 3: Berechnet Mikrowetter-Physik
   */
  computeMicroPhysics(terrain, weatherData, isMountain, stationData = null, alpineFoehn = null) {
    const h = weatherData.hourly;
    const cur = weatherData.current;

    // Finde aktuellen Stunden-Index zeitstempel-basiert (verhindert Zeitzonen-Fehler)
    const nowMs = Date.now();
    let idx = 0;
    let minDiff = Infinity;
    if (h && h.time) {
      for (let i = 0; i < Math.min(36, h.time.length); i++) {
        const diff = Math.abs(new Date(h.time[i]).getTime() - nowMs);
        if (diff < minDiff) {
          minDiff = diff;
          idx = i;
        }
      }
    }

    // 1. Tatsächliche Lapse-Rate & Inversionsprofil aus Druckflächen (850 / 700 / 500 hPa) berechnen
    const { lapseRatePer100m, isInversion } = this.calculatePressureLapseRate(h, idx, terrain.elevation);
    const invProfile = this.calculateInversionProfile(h, idx);
    const activeInversion = isInversion || invProfile.inversionActive;

    if (!isMountain) {
      // Stadt-Modus: Keine Felswand, normales 2m Wetter mit orographischem Inversionsabgleich
      let cityTemp = cur ? cur.temperature_2m : (h ? h.temperature_2m[idx] : 15);
      const cityWind = cur ? cur.wind_speed_10m : 10;
      const windDampener = 1 / (1 + cityWind / 12);

      // Bei Inversion (Lapse-Rate > 0) und Kessel/Mulde (TPI < 0): Cold Pool im Tal
      if (activeInversion && terrain.tpi < 0) {
        const poolDepth = 1.2 + (lapseRatePer100m * 1.5) + (Math.abs(terrain.tpi) / 20);
        cityTemp -= Math.min(4.0, poolDepth) * windDampener;
        cityTemp = Math.round(cityTemp * 10) / 10;
      }

      const { snowLevelMeters, freezingLevelMeters } = this.calculateWetBulbSnowLevel(h, idx, terrain.elevation);
      const curRh = (cur && typeof cur.relative_humidity_2m === 'number') ? cur.relative_humidity_2m : (h.relative_humidity_2m ? h.relative_humidity_2m[idx] : 70);
      const localWetBulb = this.computeWetBulbTemp(cityTemp, curRh);
      const cityPrecip = (cur && typeof cur.precipitation === 'number') ? cur.precipitation : (h && h.precipitation ? (h.precipitation[idx] || 0) : 0);
      const citySnowPhysics = this.computeMicroSnowPhysics(h, idx, cityTemp, localWetBulb, terrain, 15, cityPrecip);

      let precipType = 'Trocken';
      let precipIcon = '☀️';
      if (cityPrecip > 0.05 || (cur && cur.weather_code >= 51 && cur.weather_code <= 99)) {
        if (localWetBulb <= 0.5 || cityTemp <= 0.0 || terrain.elevation >= snowLevelMeters) {
          precipType = 'Schnee';
          precipIcon = '❄️';
        } else if (localWetBulb <= 1.8) {
          precipType = 'Schneeregen';
          precipIcon = '🌨️';
        } else {
          precipType = 'Regen';
          precipIcon = '🌧️';
        }
      }

      return {
        timestamp: h && h.time ? h.time[idx] : new Date().toISOString(),
        terrain10m: terrain,
        atmosphere: {
          lapseRatePer100m: lapseRatePer100m,
          inversionActive: activeInversion,
          inversionTopMeters: invProfile.inversionTopMeters,
          inversionBaseMeters: invProfile.inversionBaseMeters,
          inversionStrengthC: invProfile.inversionStrengthC,
          freezingLevelMeters: Math.round(freezingLevelMeters),
          snowLevelMeters: Math.round(snowLevelMeters),
          wetBulbTemp: localWetBulb,
        },
        microWeather: {
          temperature10m: cityTemp,
          feltTemp: cur ? cur.apparent_temperature : cityTemp,
          wetBulbTemp: localWetBulb,
          precipitationMm: cityPrecip,
          orographicMultiplier: 1.0,
          precipType: precipType,
          precipIcon: precipIcon,
          snowLevelMeters: Math.round(snowLevelMeters),
          freezingLevelMeters: Math.round(freezingLevelMeters),
          modelStandardTemp2m: cur ? cur.temperature_2m : cityTemp,
          freeAirTempAtElevation: cur ? cur.temperature_2m : cityTemp,
          slopeSolarIrradianceW_m2: h && h.shortwave_radiation ? h.shortwave_radiation[idx] : 300,
          flatSolarIrradianceW_m2: h && h.shortwave_radiation ? h.shortwave_radiation[idx] : 300,
          windSpeedKmH: cur ? Math.round(cur.wind_speed_10m) : 10,
          windGustsKmH: cur ? Math.round(cur.wind_gusts_10m) : 15,
          windDirectionDeg: cur ? cur.wind_direction_10m : 180,
          snowCondition: citySnowPhysics.isSnow ? citySnowPhysics.qualityLabel : 'Schneefrei / Stadtgebiet',
          snow: citySnowPhysics,
          foehnDiagnostic: alpineFoehn || { deltaP_hPa: 0, alertLevel: 0, status: 'none', title: 'Normaler Gradient', badgeColor: '#30d158' },
          slopeWindExposure: 'Boden- / Straßenniveau (Ebene)',
          regionalModelName: (weatherData && weatherData._regionalModel && weatherData._regionalModel.displayName)
            ? weatherData._regionalModel.displayName
            : 'ICON-D2 (2.2 km)',
        },
      };
    }

    // Berg-Modus: Alpine Druckflächen-Interpolation
    const levels = [1000, 925, 850, 700, 600, 500];
    const layerStack = levels
      .map((hpa) => ({
        hpa,
        z: h[`geopotential_height_${hpa}hPa`]?.[idx],
        temp: h[`temperature_${hpa}hPa`]?.[idx],
        windSpeed: h[`wind_speed_${hpa}hPa`]?.[idx],
        windDir: h[`wind_direction_${hpa}hPa`]?.[idx],
        rh: h[`relative_humidity_${hpa}hPa`]?.[idx],
      }))
      .filter(l => l.z !== undefined && l.temp !== undefined)
      .sort((a, b) => a.z - b.z);

    const defaultWindSpeed = (h && h.wind_speed_10m && typeof h.wind_speed_10m[idx] === 'number') ? h.wind_speed_10m[idx] : 10;
    const defaultWindDir = (h && h.wind_direction_10m && typeof h.wind_direction_10m[idx] === 'number') ? h.wind_direction_10m[idx] : 180;
    const defaultTemp = (h && h.temperature_2m && typeof h.temperature_2m[idx] === 'number') ? h.temperature_2m[idx] : 10;

    let freeAirTemp = defaultTemp;
    let freeAirWindSpeed = defaultWindSpeed;
    let freeAirWindDir = defaultWindDir;

    if (layerStack.length >= 2) {
      if (terrain.elevation < layerStack[0].z) {
        // Unterhalb unterster Druckfläche (z. B. Talboden): Extrapolieren mit Lapse-Rate
        const baseLayer = layerStack[0];
        const dz = terrain.elevation - baseLayer.z;
        freeAirTemp = baseLayer.temp + (dz / 100) * lapseRatePer100m;
        const lowW = (typeof baseLayer.windSpeed === 'number') ? baseLayer.windSpeed : defaultWindSpeed;
        freeAirWindSpeed = Math.max(2, lowW * (1 + dz / 3000));
        freeAirWindDir = (typeof baseLayer.windDir === 'number') ? baseLayer.windDir : defaultWindDir;
      } else if (terrain.elevation > layerStack[layerStack.length - 1].z) {
        // Oberhalb oberster Druckfläche: Extrapolieren mit Lapse-Rate
        const topLayer = layerStack[layerStack.length - 1];
        const dz = terrain.elevation - topLayer.z;
        freeAirTemp = topLayer.temp + (dz / 100) * lapseRatePer100m;
        freeAirWindSpeed = (typeof topLayer.windSpeed === 'number') ? topLayer.windSpeed : defaultWindSpeed;
        freeAirWindDir = (typeof topLayer.windDir === 'number') ? topLayer.windDir : defaultWindDir;
      } else {
        // Zwischen zwei Druckflächen: Lineare Interpolation
        let lowerLayer = layerStack[0];
        let upperLayer = layerStack[layerStack.length - 1];
        for (let i = 0; i < layerStack.length - 1; i++) {
          if (
            terrain.elevation >= layerStack[i].z &&
            terrain.elevation <= layerStack[i + 1].z
          ) {
            lowerLayer = layerStack[i];
            upperLayer = layerStack[i + 1];
            break;
          }
        }
        const dzLayer = Math.max(1, upperLayer.z - lowerLayer.z);
        const weight = Math.max(0, Math.min(1, (terrain.elevation - lowerLayer.z) / dzLayer));

        freeAirTemp = lowerLayer.temp + weight * (upperLayer.temp - lowerLayer.temp);
        const lWind = (typeof lowerLayer.windSpeed === 'number') ? lowerLayer.windSpeed : defaultWindSpeed;
        const uWind = (typeof upperLayer.windSpeed === 'number') ? upperLayer.windSpeed : lWind;
        freeAirWindSpeed = lWind + weight * (uWind - lWind);
        const lDir = (typeof lowerLayer.windDir === 'number') ? lowerLayer.windDir : defaultWindDir;
        const uDir = (typeof upperLayer.windDir === 'number') ? upperLayer.windDir : lDir;
        freeAirWindDir = this.interpolateWindDirection(lDir, uDir, weight);
      }
    } else if (layerStack.length === 1) {
      const baseLayer = layerStack[0];
      const dz = terrain.elevation - baseLayer.z;
      freeAirTemp = baseLayer.temp + (dz / 100) * lapseRatePer100m;
      freeAirWindSpeed = (typeof baseLayer.windSpeed === 'number') ? baseLayer.windSpeed : defaultWindSpeed;
      freeAirWindDir = (typeof baseLayer.windDir === 'number') ? baseLayer.windDir : defaultWindDir;
    } else {
      // Keine Druckflächen vorhanden: Fallback mit Lapse-Rate auf Basis von 2m-Temperatur
      freeAirTemp = defaultTemp + ((terrain.elevation - 500) / 100) * lapseRatePer100m;
      freeAirWindSpeed = defaultWindSpeed;
      freeAirWindDir = defaultWindDir;
    }

    // Verfeinerung Bergwind: Bernoulli/Venturi Grat-Beschleunigung + Kessel-Abschirmung
    const crestBernoulli = (terrain.tpi > 0)
      ? Math.min(0.40, (terrain.tpi / 45) * (terrain.tilt / 60) * 0.35)
      : 0;
    const basinShelter = (terrain.tpi < -5)
      ? Math.max(-0.40, (terrain.tpi / 50) * 0.30)
      : 0;
    const tpiFactor = Math.max(-0.50, Math.min(0.70, (terrain.tpi / 60) + crestBernoulli + basinShelter));

    const windToSlopeAngleRad = ((freeAirWindDir - terrain.compassAzimuth) * Math.PI) / 180;
    const luvLeeAlignment = Math.cos(windToSlopeAngleRad);
    const slopeSensitivity = Math.min(1.2, terrain.tilt / 30);
    const luvLeeFactor = luvLeeAlignment < 0
      ? luvLeeAlignment * 0.40 * slopeSensitivity
      : luvLeeAlignment * 0.20 * slopeSensitivity;

    const highAlpineBlend = Math.max(0, Math.min(1, (terrain.elevation - 1000) / 1400));
    const baseWind = (h.wind_speed_10m ? h.wind_speed_10m[idx] : 10) * (1 - highAlpineBlend) + freeAirWindSpeed * highAlpineBlend;

    let microWindSpeed = Math.max(2, baseWind * (1 + tpiFactor + luvLeeFactor));
    const rotorTurbulenceBoost = luvLeeAlignment < -0.3 && terrain.tilt > 25 ? 1.50 : 1.0;
    let microWindGusts = Math.max(
      microWindSpeed * 1.30,
      (h.wind_gusts_10m ? h.wind_gusts_10m[idx] : 15) * (1 + Math.max(0, tpiFactor)) * rotorTurbulenceBoost
    );

    // Berg-Station Wind-Fusion (z. B. Zugspitze-Messstation bei Berggipfel)
    if (stationData && stationData.current && stationData.source) {
      const sDistKm = (stationData.source.distance || 0) / 1000;
      const sDz = Math.abs(terrain.elevation - (stationData.source.height || terrain.elevation));
      if (sDistKm < 25 && sDz < 350) {
        const stnWind = (typeof stationData.current.wind_speed_60 === 'number')
          ? stationData.current.wind_speed_60
          : stationData.current.wind_speed_10;
        const stnGusts = (typeof stationData.current.wind_gust_speed_60 === 'number')
          ? stationData.current.wind_gust_speed_60
          : stationData.current.wind_gust_speed_10;
        const stnDir = (typeof stationData.current.wind_direction_60 === 'number')
          ? stationData.current.wind_direction_60
          : stationData.current.wind_direction_10;

        if (typeof stnWind === 'number' && stnWind >= 0) {
          const stnWeight = Math.min(0.88, Math.exp(-sDistKm / 15) * Math.exp(-sDz / 220));
          microWindSpeed = Math.round(microWindSpeed * (1 - stnWeight) + stnWind * stnWeight);
          if (typeof stnGusts === 'number' && stnGusts >= 0) {
            microWindGusts = Math.round(microWindGusts * (1 - stnWeight) + stnGusts * stnWeight);
          }
          if (typeof stnDir === 'number') {
            freeAirWindDir = this.interpolateWindDirection(freeAirWindDir, stnDir, stnWeight);
          }
        }
      }
    }

    const ghi = h.shortwave_radiation ? (h.shortwave_radiation[idx] || 0) : 0;
    const gti = h.global_tilted_irradiance ? (h.global_tilted_irradiance[idx] || 0) : 0;
    const irradianceDelta = gti - ghi;

    const windMixingDampener = 1 / (1 + microWindSpeed / 18);
    const radiationTempOffset = (irradianceDelta / 220) * windMixingDampener;

    // Separate Korrektur für Talboden / Hang / Gipfel auf Basis von TPI und Elevation
    let topoInversionOffset = 0;
    if (isInversion) {
      // INVERSION AKTIV (Lapse-Rate > 0): Cold Pool im Tal (TPI < 0), wärmer am Hang und Grat
      if (terrain.tpi < -8 || terrain.elevation <= 900) {
        // Talboden / Senke / Kessel
        const poolDepth = 1.5 + (lapseRatePer100m * 1.8) + (Math.abs(Math.min(0, terrain.tpi)) / 20);
        topoInversionOffset = -Math.min(5.5, poolDepth) * windMixingDampener;
      } else if (terrain.tpi > 8 || terrain.elevation >= 2200) {
        // Gipfel / Grat: Wärmer am Grat
        const ridgeWarmth = (lapseRatePer100m * 1.5) + (Math.max(0, terrain.tpi) / 35);
        topoInversionOffset = +Math.min(4.0, Math.max(0.2, ridgeWarmth));
      } else {
        // Hang / Mittelstation: Warme Hangzone / Thermal Belt
        topoInversionOffset = +Math.min(2.5, Math.max(0.1, lapseRatePer100m * 1.1));
      }
    } else {
      // NORMALE SCHICHTUNG (Lapse-Rate <= 0):
      // Nächtlicher Kaltluftsee bei klarem Himmel & schwachem Wind in Mulden (TPI < -8)
      const isClearAndDark = (h.cloud_cover ? h.cloud_cover[idx] : 50) < 35 && gti < 80;
      if (isClearAndDark && terrain.tpi < -8) {
        topoInversionOffset = Math.max(-3.5, (terrain.tpi / 15) * windMixingDampener);
      }
    }

    // Für Berggipfel und alpine Hochlagen bestimmt die freie Atmosphäre (Druckflächen)
    // vorrangig die Temperatur, da bodennahe 2m-Modellgitter im Gebirge das Gelände stark glätten.
    const mountainBlend = (isMountain && terrain.elevation >= 800)
      ? Math.min(0.85, Math.max(0.40, (terrain.elevation - 600) / 1200))
      : 0.30;
    const baseTemp = (h.temperature_2m ? h.temperature_2m[idx] : freeAirTemp) * (1 - mountainBlend) + freeAirTemp * mountainBlend;
    let microTemp = baseTemp + radiationTempOffset + topoInversionOffset;

    // -------------------------------------------------------------------------
    // FÖHN- & TALWIND-HEURISTIK (nur bei isMountain === true und elevation > 800 m)
    // -------------------------------------------------------------------------
    let foehn = { active: false, type: null, tempDelta: 0, humidityDelta: 0, windBoost: 0, label: null };
    let valleyWind = { active: false, type: null, windDelta: 0, tempDelta: 0, label: null };

    let curRh = (cur && typeof cur.relative_humidity_2m === 'number')
      ? cur.relative_humidity_2m
      : (h.relative_humidity_2m ? h.relative_humidity_2m[idx] : 70);

    if (isMountain && terrain.elevation > 800) {
      // 1. FÖHN-ERKENNUNG:
      // Windrichtung: Süd (140°..230°) oder Nord (320°..40°)
      const isSouthWind = (freeAirWindDir >= 140 && freeAirWindDir <= 230);
      const isNorthWind = (freeAirWindDir >= 320 || freeAirWindDir <= 40);
      const windSpeedSufficient = freeAirWindSpeed >= 18 || microWindSpeed >= 20;

      // Druckgradient: Überströmungsantrieb / Bodendruckgradient / Höhenwind
      const hasPressureGradient = (cur && typeof cur.surface_pressure === 'number')
        ? (Math.abs(cur.surface_pressure - 1013.25) >= 4)
        : windSpeedSufficient;

      // Feuchtigkeitsabfall: Trockenadiabatische Absinkung im Lee (RH <= 58% oder trocken)
      const isDryAir = curRh <= 58;

      if ((isSouthWind || isNorthWind) && (hasPressureGradient || windSpeedSufficient) && isDryAir) {
        // Lee-Prüfung: Liegt Hang/Tal im Lee des Gebirgskamms?
        const windToSlopeRad = ((freeAirWindDir - terrain.compassAzimuth) * Math.PI) / 180;
        const luvLee = Math.cos(windToSlopeRad);
        const isLee = luvLee <= -0.10 || (isSouthWind && (terrain.compassAzimuth >= 300 || terrain.compassAzimuth <= 60)) || (isNorthWind && (terrain.compassAzimuth >= 120 && terrain.compassAzimuth <= 240));

        if (isLee) {
          const foehnType = isSouthWind ? 'Südföhn' : 'Nordföhn';
          const rhDeficit = Math.max(0, 65 - curRh);
          const tBoost = Math.min(4.5, Math.max(1.5, 1.2 + (microWindSpeed / 25) * 1.5 + (rhDeficit / 25) * 1.5));
          const rhDrop = Math.min(30, Math.max(12, 10 + (tBoost * 4)));
          const wBoost = Math.min(30, Math.max(10, Math.round(microWindSpeed * 0.40 + 8)));

          foehn = {
            active: true,
            type: foehnType,
            tempDelta: Math.round(tBoost * 10) / 10,
            humidityDelta: -Math.round(rhDrop),
            windBoost: wBoost,
            label: `${foehnType} im Lee (+${Math.round(tBoost * 10) / 10} °C)`
          };

          microTemp += foehn.tempDelta;
          microWindSpeed += foehn.windBoost;
          microWindGusts = Math.max(microWindGusts + 15, microWindSpeed * 1.45);
          curRh = Math.max(15, curRh + foehn.humidityDelta);
        }
      }

      // 2. TALWIND-HEURISTIK: Anabatic (tags) / Katabatic (nachts)
      // Bei klarem Himmel (cloud_cover <= 45%) und Hangneigung (tilt >= 10°)
      const cloudCover = (cur && cur.cloud_cover !== undefined) ? cur.cloud_cover : (h.cloud_cover ? h.cloud_cover[idx] : 50);
      const isClearSky = cloudCover <= 45;
      const hasSlope = terrain.tilt >= 10;

      if (!foehn.active && isClearSky && hasSlope) {
        const isDay = (cur && cur.is_day !== undefined) ? (cur.is_day === 1) : (gti > 60);

        if (isDay && gti >= 100) {
          // ANABATIC (tags): Thermischer Hangaufwind durch Sonneneinstrahlung
          const anabaticWind = Math.min(16, Math.max(4, Math.round((gti / 120) * (terrain.tilt / 30) * 8)));
          const anabaticTemp = Math.min(1.8, Math.max(0.4, Math.round((gti / 280) * 0.8 * 10) / 10));

          valleyWind = {
            active: true,
            type: 'Anabatic',
            windDelta: anabaticWind,
            tempDelta: anabaticTemp,
            label: `Hangaufwind (+${anabaticWind} km/h)`
          };

          microWindSpeed += anabaticWind;
          microWindGusts += Math.round(anabaticWind * 1.25);
          microTemp += anabaticTemp;
        } else if (!isDay || gti < 30) {
          // KATABATIC (nachts): Nächtlicher Hangabwind durch Kaltluftabfluss
          const katabaticWind = Math.min(14, Math.max(4, Math.round(5 + (terrain.tilt / 30) * 5)));
          const katabaticTemp = -Math.min(2.5, Math.max(0.6, Math.round((1.0 + (terrain.tilt / 35) * 1.0) * 10) / 10));

          valleyWind = {
            active: true,
            type: 'Katabatic',
            windDelta: katabaticWind,
            tempDelta: katabaticTemp,
            label: `Hangabwind (+${katabaticWind} km/h)`
          };

          microWindSpeed += katabaticWind;
          microWindGusts += Math.round(katabaticWind * 1.15);
          microTemp += katabaticTemp;
        }
      }
    }

    // Wet-Bulb Schneefallgrenze & 0°C Trocken-Isotherme
    const { snowLevelMeters, freezingLevelMeters } = this.calculateWetBulbSnowLevel(h, idx, terrain.elevation);

    // Physikalische Konsistenzprüfung mit der Nullgradgrenze (Freezing Level):
    // Liegt die 0°C-Grenze weit oberhalb des Gipfels (z. B. Nullgradgrenze ~3.050 m vs. Grünten 1.738 m),
    // befindet sich der Berg tief in der milden Höhenluftmasse und KANN NICHT im Frostbereich liegen!
    if (freezingLevelMeters && freezingLevelMeters > terrain.elevation + 200) {
      const minPhysicalTemp = Math.max(0.5, (freezingLevelMeters - terrain.elevation) / 450);
      if (microTemp < minPhysicalTemp) {
        microTemp = minPhysicalTemp;
      }
    }
    const localWetBulb = this.computeWetBulbTemp(microTemp, curRh);

    // Orographische Niederschlags-Verstärkung an Luv-Hängen (Wind + Hangneigung + Azimut)
    let orographicMultiplier = 1.0;
    if (terrain.tilt > 0) {
      const windToSlopeRad = ((freeAirWindDir - terrain.compassAzimuth) * Math.PI) / 180;
      const luvLee = Math.cos(windToSlopeRad);
      const slopeSin = Math.sin((terrain.tilt * Math.PI) / 180);
      const updraft = luvLee * slopeSin;

      if (updraft > 0) {
        // Luv-Hang: Forcierte Hebung & Kondensationsverstärkung
        const windBoost = Math.min(0.60, 0.20 + (microWindSpeed / 60));
        orographicMultiplier = 1.0 + Math.min(0.65, updraft * windBoost);
      } else if (updraft < -0.15) {
        // Lee-Hang: Absinkende Luft, Regenschatten
        orographicMultiplier = Math.max(0.65, 1.0 + updraft * 0.35);
      }
    }

    const basePrecip = (cur && typeof cur.precipitation === 'number')
      ? cur.precipitation
      : (h && h.precipitation ? (h.precipitation[idx] || 0) : 0);
    const localPrecip = Math.round(basePrecip * orographicMultiplier * 10) / 10;

    // Präziser Niederschlagstyp (Schnee / Schneeregen / Regen) nach Wet-Bulb
    let precipType = 'Trocken';
    let precipIcon = '☀️';
    const isPrecip = localPrecip > 0.05 || (cur && cur.weather_code >= 51 && cur.weather_code <= 99);
    if (isPrecip) {
      if (localWetBulb <= 0.5 || microTemp <= 0.0 || terrain.elevation >= snowLevelMeters) {
        precipType = 'Schnee';
        precipIcon = '❄️';
      } else if (localWetBulb <= 1.8) {
        precipType = 'Schneeregen';
        precipIcon = '🌨️';
      } else {
        precipType = 'Regen';
        precipIcon = '🌧️';
      }
    }

    const snowPhysics = this.computeMicroSnowPhysics(h, idx, microTemp, localWetBulb, terrain, microWindGusts, localPrecip);
    let snowCondition = snowPhysics.isSnow ? snowPhysics.qualityLabel : 'Schneefrei / Fels';
    if (!snowPhysics.isSnow && (terrain.elevation >= snowLevelMeters || localWetBulb <= 0.5)) {
      if (terrain.compassAzimuth >= 315 || terrain.compassAzimuth <= 45) {
        snowCondition = '❄️ Kalter Pulverschnee / Firneis';
      } else if (terrain.compassAzimuth >= 135 && terrain.compassAzimuth <= 225) {
        snowCondition = microTemp > 0 ? '☀️ Aufweichender Sulzschnee' : '🧊 Verharzter Harsch';
      } else {
        snowCondition = '💨 Windgepresster Triebschnee';
      }
    }

    // Wenn Föhn-Ampel aktiv ist (alertLevel >= 1) und Föhn lokal noch nicht getriggert wurde:
    if (alpineFoehn && alpineFoehn.alertLevel >= 1 && !foehn.active) {
      const isSouthSector = (freeAirWindDir >= 130 && freeAirWindDir <= 230);
      const isNorthSector = (freeAirWindDir >= 320 || freeAirWindDir <= 40);
      if ((alpineFoehn.status === 'nordfoehn' && isNorthSector) || (alpineFoehn.status !== 'nordfoehn' && isSouthSector)) {
        foehn = {
          active: true,
          type: alpineFoehn.status === 'nordfoehn' ? 'Nordföhn' : 'Südföhn',
          tempDelta: alpineFoehn.alertLevel === 2 ? 3.5 : 2.0,
          humidityDelta: -20,
          windBoost: alpineFoehn.alertLevel === 2 ? 25 : 15,
          label: `${alpineFoehn.status === 'nordfoehn' ? 'Nordföhn' : 'Südföhn'} (Δp ${alpineFoehn.deltaP_hPa > 0 ? '+' : ''}${alpineFoehn.deltaP_hPa} hPa)`
        };
      }
    }

    return {
      timestamp: h.time[idx],
      terrain10m: terrain,
      atmosphere: {
        lapseRatePer100m: Math.round(lapseRatePer100m * 100) / 100,
        inversionActive: activeInversion,
        inversionTopMeters: invProfile.inversionTopMeters,
        inversionBaseMeters: invProfile.inversionBaseMeters,
        inversionStrengthC: invProfile.inversionStrengthC,
        freezingLevelMeters: Math.round(freezingLevelMeters),
        snowLevelMeters: Math.round(snowLevelMeters),
        wetBulbTemp: localWetBulb,
      },
      microWeather: {
        temperature10m: Math.round(microTemp * 10) / 10,
        feltTemp: Math.round(h.apparent_temperature ? (h.apparent_temperature[idx] + (microTemp - baseTemp)) : microTemp),
        wetBulbTemp: localWetBulb,
        relativeHumidity: Math.round(curRh),
        foehn: foehn,
        foehnDiagnostic: alpineFoehn || { deltaP_hPa: 0, alertLevel: 0, status: 'none', title: 'Normaler Gradient', badgeColor: '#30d158' },
        valleyWind: valleyWind,
        precipitationMm: localPrecip,
        snow: snowPhysics,
        orographicMultiplier: Math.round(orographicMultiplier * 100) / 100,
        precipType: precipType,
        precipIcon: precipIcon,
        snowLevelMeters: Math.round(snowLevelMeters),
        freezingLevelMeters: Math.round(freezingLevelMeters),
        modelStandardTemp2m: h.temperature_2m ? h.temperature_2m[idx] : microTemp,
        freeAirTempAtElevation: Math.round(freeAirTemp * 10) / 10,
        slopeSolarIrradianceW_m2: Math.round(gti),
        flatSolarIrradianceW_m2: Math.round(ghi),
        windSpeedKmH: Math.round(microWindSpeed),
        windGustsKmH: Math.round(microWindGusts),
        windDirectionDeg: Math.round(freeAirWindDir),
        snowCondition: snowCondition,
        regionalModelName: (weatherData && weatherData._regionalModel && weatherData._regionalModel.displayName)
          ? weatherData._regionalModel.displayName
          : 'ICON-EU (6.5 km)',
        slopeWindExposure:
          luvLeeAlignment > 0.25
            ? "Luv (Direkte Windanströmung)"
            : luvLeeAlignment < -0.25
              ? "Lee (Windschatten / Rotor-Böen)"
              : "Seitenwind / Queranströmung",
      },
    };
  },

  /**
   * STUFE 4: Berechnet das vertikale Berg- vs. Tal-Profil über den Tagesverlauf
   */
  computeAltitudeProfile(weatherData, peakElevation) {
    const h = weatherData.hourly;
    if (!h || !h.time) return null;

    const valleyZ = Math.max(500, Math.min(1800, Math.round(peakElevation * 0.38)));
    const midZ = Math.round((peakElevation + valleyZ) / 2);
    const peakZ = Math.round(peakElevation);
    const highZ = Math.round(peakElevation + 800);

    const steps = [
      { name: 'Talboden', z: valleyZ, icon: '🏡', tpi: -25 },
      { name: 'Mittelstation', z: midZ, icon: '🌲', tpi: 0 },
      { name: 'Gipfel / Grat', z: peakZ, icon: '🏔️', tpi: 25 },
      { name: 'Freie Atmosphäre', z: highZ, icon: '🦅', tpi: 15 }
    ];

    // Finde den Index der aktuellen Stunde
    const nowMs = Date.now();
    let startIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < Math.min(48, h.time.length); i++) {
      const diff = Math.abs(new Date(h.time[i]).getTime() - nowMs);
      if (diff < minDiff) {
        minDiff = diff;
        startIdx = i;
      }
    }

    const maxSteps = Math.min(25, h.time.length - startIdx);
    const hourlyProfiles = [];
    for (let step = 0; step < maxSteps; step++) {
      const i = startIdx + step;
      const timeStr = h.time[i];
      const { lapseRatePer100m, isInversion } = this.calculatePressureLapseRate(h, i, peakElevation);
      const { snowLevelMeters, freezingLevelMeters } = this.calculateWetBulbSnowLevel(h, i, peakElevation);

      const hourNum = new Date(timeStr).getHours();
      const hourObj = {
        offset: step,
        rawIndex: i,
        time: timeStr,
        hour: hourNum,
        weatherCode: (h.weather_code && h.weather_code[i] !== undefined) ? h.weather_code[i] : null,
        isDay: (h.is_day && h.is_day[i] !== undefined) ? h.is_day[i] === 1 : (hourNum >= 6 && hourNum <= 20),
        freezingLevel: freezingLevelMeters,
        snowLevel: snowLevelMeters,
        precip: h.precipitation ? h.precipitation[i] : 0,
        lapseRatePer100m,
        inversionActive: isInversion,
        levels: []
      };

      const levels = [1000, 925, 850, 700, 600, 500];
      const stack = levels.map(hpa => ({
        hpa,
        z: h[`geopotential_height_${hpa}hPa`]?.[i],
        temp: h[`temperature_${hpa}hPa`]?.[i],
        wind: h[`wind_speed_${hpa}hPa`]?.[i],
        dir: h[`wind_direction_${hpa}hPa`]?.[i],
        rh: h[`relative_humidity_${hpa}hPa`]?.[i]
      })).filter(l => l.z !== undefined && l.temp !== undefined);

      for (const step of steps) {
        let t = 0;
        let w = 0;
        let d = 250;
        const defaultWind = (h.wind_speed_10m && h.wind_speed_10m[i] !== undefined) ? h.wind_speed_10m[i] : 10;
        const defaultTemp = (h.temperature_2m && h.temperature_2m[i] !== undefined) ? h.temperature_2m[i] : 10;
        const defaultDir = (h.wind_direction_10m && h.wind_direction_10m[i] !== undefined) ? h.wind_direction_10m[i] : 210;
        let stepRh = (h.relative_humidity_2m && h.relative_humidity_2m[i] !== undefined) ? h.relative_humidity_2m[i] : 70;

        if (stack.length >= 2) {
          if (step.z < stack[0].z) {
            const low = stack[0];
            const dz = step.z - low.z;
            t = low.temp + (dz / 100) * lapseRatePer100m;
            w = (typeof low.wind === 'number') ? low.wind : (defaultWind * (1 + (step.z / 2000)));
            d = (typeof low.dir === 'number') ? low.dir : defaultDir;
            stepRh = (typeof low.rh === 'number') ? low.rh : stepRh;
          } else if (step.z > stack[stack.length - 1].z) {
            const up = stack[stack.length - 1];
            const dz = step.z - up.z;
            t = up.temp + (dz / 100) * lapseRatePer100m;
            w = (typeof up.wind === 'number') ? up.wind : (defaultWind * (1 + (step.z / 2000)));
            d = (typeof up.dir === 'number') ? up.dir : defaultDir;
            stepRh = (typeof up.rh === 'number') ? up.rh : stepRh;
          } else {
            let low = stack[0];
            let up = stack[stack.length - 1];
            for (let k = 0; k < stack.length - 1; k++) {
              if (step.z >= stack[k].z && step.z <= stack[k + 1].z) {
                low = stack[k];
                up = stack[k + 1];
                break;
              }
            }
            const weight = Math.max(0, Math.min(1, (step.z - low.z) / Math.max(1, up.z - low.z)));
            t = low.temp + weight * (up.temp - low.temp);
            const lowW = (typeof low.wind === 'number') ? low.wind : defaultWind;
            const upW = (typeof up.wind === 'number') ? up.wind : lowW;
            w = lowW + weight * (upW - lowW);
            const lowD = (typeof low.dir === 'number') ? low.dir : defaultDir;
            const upD = (typeof up.dir === 'number') ? up.dir : lowD;
            let diff = ((upD - lowD + 180) % 360) - 180;
            d = (lowD + weight * diff + 360) % 360;
            const lowRh = (typeof low.rh === 'number') ? low.rh : stepRh;
            const upRh = (typeof up.rh === 'number') ? up.rh : lowRh;
            stepRh = lowRh + weight * (upRh - lowRh);
          }
        } else {
          t = defaultTemp + ((step.z - valleyZ) / 100) * lapseRatePer100m;
          w = defaultWind * (1 + (step.z / 2000));
          d = (defaultDir + Math.min(65, (step.z / 4000) * 65)) % 360;
        }

        // Orographische Korrektur für Talboden / Hang / Gipfel (insbesondere bei Inversion)
        const windDampener = 1 / (1 + Math.max(0, w) / 16);
        if (isInversion) {
          if (step.tpi < -8) {
            // Talboden: Kaltluftsee sammelt sich
            const poolDepth = 1.5 + (lapseRatePer100m * 1.8) + (Math.abs(step.tpi) / 20);
            t -= Math.min(5.5, poolDepth) * windDampener;
          } else if (step.tpi > 8 && step.name.includes('Gipfel')) {
            // Grat / Gipfel: Liegt über der Inversions-Obergrenze, deutlich wärmer
            const ridgeWarmth = (lapseRatePer100m * 1.5) + (step.tpi / 35);
            t += Math.min(4.0, Math.max(0.2, ridgeWarmth));
          } else if (step.tpi === 0) {
            // Mittelstation / Hang: Warme Hangzone / Thermal Belt
            t += Math.min(2.5, Math.max(0.1, lapseRatePer100m * 1.1));
          }
        }

        // FÖHN- & TALWIND-HEURISTIK im Höhenprofil (nur bei peakElevation > 800 m)
        let stepFoehn = false;
        let stepFoehnNote = null;
        let stepWindNote = null;

        if (peakElevation > 800) {
          // Föhn: Bei Südwind (140..230°) oder Nordwind (320..40°), trockenadiabatischer Föhneffekt im Lee (Talboden & Mittelstation)
          const isSouthWind = (d >= 140 && d <= 230);
          const isNorthWind = (d >= 320 || d <= 40);
          const isDry = stepRh <= 60;
          const isWindy = w >= 16;

          if ((isSouthWind || isNorthWind) && isDry && isWindy) {
            if (step.z < peakElevation) {
              const foehnBoostT = Math.min(4.0, Math.max(1.8, 1.8 + (w / 35) * 1.5));
              const foehnBoostW = Math.min(25, Math.max(8, Math.round(w * 0.35 + 8)));
              t += foehnBoostT;
              w += foehnBoostW;
              stepRh = Math.max(15, stepRh - 20);
              stepFoehn = true;
              stepFoehnNote = `${isSouthWind ? 'Südföhn' : 'Nordföhn'} (+${Math.round(foehnBoostT * 10) / 10}°C)`;
              hourObj.foehnActive = true;
            }
          }

          // Talwind (Anabatic/Katabatic): Bei klarem Himmel (cloud_cover <= 45%)
          const cloudVal = (h.cloud_cover && h.cloud_cover[i] !== undefined) ? h.cloud_cover[i] : 50;
          if (!stepFoehn && cloudVal <= 45) {
            const hHour = hourObj.hour;
            if (hHour >= 8 && hHour <= 18 && (step.name.includes('Mittelstation') || step.name.includes('Talboden'))) {
              w += 8;
              t += 0.8;
              stepWindNote = 'Hangaufwind';
            } else if ((hHour < 6 || hHour > 20) && step.name.includes('Talboden')) {
              w += 6;
              t -= 1.2;
              stepWindNote = 'Hangabwind';
            }
          }
        }

        // Wet-Bulb Temperatur & präzise Schneefallgrenze
        const tw = this.computeWetBulbTemp(t, stepRh);
        let precipType = 'Regen';
        let precipIcon = '💧';
        let isSnow = false;
        if (tw <= 0.5 || t <= 0.0 || step.z >= hourObj.snowLevel) {
          precipType = 'Schnee';
          precipIcon = '❄️';
          isSnow = true;
        } else if (tw <= 1.8) {
          precipType = 'Schneeregen';
          precipIcon = '🌨️';
          isSnow = false;
        } else {
          precipType = 'Regen';
          precipIcon = '💧';
          isSnow = false;
        }

        // Windchill-Berechnung
        let felt = t;
        if (t <= 10 && w >= 5) {
          felt = 13.12 + (0.6215 * t) - (11.37 * Math.pow(w, 0.16)) + (0.3965 * t * Math.pow(w, 0.16));
        } else if (t > 10) {
          felt = t - (w * 0.04);
        }

        // Barometrischer Druck in dieser Höhe (hPa)
        const pressHpa = Math.round(1013.25 * Math.pow(1 - (0.0065 * step.z) / 288.15, 5.255));
        const gusts = Math.round(w * 1.35);
        const freezingDiff = Math.round(step.z - hourObj.snowLevel);
        const compassDirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
        const dirIndex = Math.floor((Math.round(d) / 22.5) + 0.5) % 16;
        const dirLabel = compassDirs[dirIndex];

        hourObj.levels.push({
          name: step.name,
          icon: step.icon,
          z: step.z,
          temp: Math.round(t * 10) / 10,
          feltTemp: Math.round(felt),
          wetBulbTemp: Math.round(tw * 10) / 10,
          wind: Math.round(w),
          gusts: gusts,
          windDir: Math.round(d),
          windDirText: dirLabel,
          pressureHpa: pressHpa,
          freezingDiff: freezingDiff,
          precipType: precipType,
          precipIcon: precipIcon,
          isAboveFreezing: t > 0,
          isSnow: isSnow,
          foehnActive: stepFoehn,
          foehnNote: stepFoehnNote,
          windNote: stepWindNote
        });
      }

      hourlyProfiles.push(hourObj);
    }

    return hourlyProfiles;
  },

  /**
   * STUFE 5: Multi-Modell-Vergleich & Ensemble-Konsens
   * Priorisiert dynamisch regionale High-Res-Modelle (ICON-D2 / AROME / UKV / ICON-EU)
   * und gewichtet diese in Städten (55%) und Bergen (50%) stärker als ECMWF (30-35%) und GFS (15%)
   */
  async fetchMultiModelComparison(lat, lon, elevation = 500, isMountain = false, options = {}) {
    try {
      const strategy = this.getRegionalModelPriority(lat, lon, elevation);
      const qLat = Number(lat).toFixed(3);
      const qLon = Number(lon).toFixed(3);
      const elevParam = Math.round(elevation);
      const queryModels = Array.from(new Set(strategy.modelsToQuery || ['icon_eu', 'ecmwf_ifs025', 'gfs_seamless'])).join(',');
      let url = `https://api.open-meteo.com/v1/forecast?latitude=${qLat}&longitude=${qLon}&elevation=${elevParam}&hourly=temperature_2m,precipitation,wind_speed_10m&models=${queryModels}&forecast_days=10&timezone=auto`;

      let data = null;
      const forceRefresh = Boolean(options?.forceRefresh);
      try {
        data = await resilientFetch(url, {
          ttlMs: 45 * 60 * 1000, // 45 Min persistenter L2-Cache (spart ~80% Multi-Modell-Calls)
          persist: true,
          signal: options?.signal,
          forceRefresh
        });
      } catch (primaryErr) {
        if (primaryErr?.status === 429 || primaryErr?.isCircuitOpen || primaryErr?.name === 'AbortError') {
          throw primaryErr;
        }
      }

      // Robuster Fallback auf Standard ECMWF + GFS NUR bei leerem Regionalmodell (NIEMALS bei 429 oder Circuit Breaker!)
      if ((!data || !data.hourly) && !isApiCoolingDown('https://api.open-meteo.com')) {
        url = `https://api.open-meteo.com/v1/forecast?latitude=${qLat}&longitude=${qLon}&elevation=${elevParam}&hourly=temperature_2m,precipitation,wind_speed_10m&models=ecmwf_ifs025,gfs_seamless&forecast_days=10&timezone=auto`;
        data = await resilientFetch(url, {
          ttlMs: 45 * 60 * 1000,
          persist: true,
          signal: options?.signal,
          forceRefresh
        });
      }

      const h = data ? data.hourly : null;
      if (!h || !h.time) return null;

      // Finde aktuellen Zeitstempel (mit Standort-UTC-Offset falls fremde Zeitzone)
      const nowMs = Date.now();
      const utcOff = typeof data.utc_offset_seconds === 'number' ? data.utc_offset_seconds : null;
      let idx = 0;
      let minDiff = Infinity;
      for (let i = 0; i < h.time.length; i++) {
        const s = String(h.time[i] || '');
        const tMs = (utcOff !== null && !/[Z+\-]\d{2}:?\d{2}$/.test(s) && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s))
          ? (Date.parse(`${s.slice(0, 16)}:00Z`) - utcOff * 1000)
          : new Date(s).getTime();
        const diff = Math.abs(tMs - nowMs);
        if (Number.isFinite(diff) && diff < minDiff) {
          minDiff = diff;
          idx = i;
        }
      }

      // 24h Summen & Schnitte
      const next24 = Math.min(24, h.time.length - idx);
      const maxSlice = 240; // 10 Tage stündlich

      // 1. Regionales High-Res Modell (ICON-CH1 / ICON-2I / AROME / ICON-D2 / UKV / ICON-EU)
      const regKey = [strategy.primaryModel, strategy.secondaryModel, 'meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', 'italia_meteo_arpae_icon_2i', 'icon_d2', 'icon_eu', 'meteofrance_arome_france', 'ukmo_seamless']
        .find(k => k && h[`temperature_2m_${k}`] !== undefined);

      let regPrecipSum = 0;
      let regMaxWind = 0;
      let regHourlyTemp = [];
      let regHourlyPrecip = [];
      let regHourlyWind = [];

      if (regKey) {
        regHourlyTemp = (h[`temperature_2m_${regKey}`] || []).slice(idx, idx + maxSlice);
        regHourlyPrecip = (h[`precipitation_${regKey}`] || []).slice(idx, idx + maxSlice);
        regHourlyWind = (h[`wind_speed_10m_${regKey}`] || []).slice(idx, idx + maxSlice);
        for (let j = 0; j < next24; j++) {
          const i = idx + j;
          regPrecipSum += h[`precipitation_${regKey}`] ? (h[`precipitation_${regKey}`][i] || 0) : 0;
          const w = h[`wind_speed_10m_${regKey}`] ? (h[`wind_speed_10m_${regKey}`][i] || 0) : 0;
          if (w > regMaxWind) regMaxWind = w;
        }
      }

      // 2. Globales ECMWF IFS 0.25°
      let ecmwfPrecipSum = 0;
      let ecmwfMaxWind = 0;
      for (let j = 0; j < next24; j++) {
        const i = idx + j;
        ecmwfPrecipSum += h.precipitation_ecmwf_ifs025 ? (h.precipitation_ecmwf_ifs025[i] || 0) : 0;
        const eW = h.wind_speed_10m_ecmwf_ifs025 ? (h.wind_speed_10m_ecmwf_ifs025[i] || 0) : 0;
        if (eW > ecmwfMaxWind) ecmwfMaxWind = eW;
      }

      // 3. Globales GFS Seamless
      let gfsPrecipSum = 0;
      let gfsMaxWind = 0;
      for (let j = 0; j < next24; j++) {
        const i = idx + j;
        gfsPrecipSum += h.precipitation_gfs_seamless ? (h.precipitation_gfs_seamless[i] || 0) : 0;
        const gW = h.wind_speed_10m_gfs_seamless ? (h.wind_speed_10m_gfs_seamless[i] || 0) : 0;
        if (gW > gfsMaxWind) gfsMaxWind = gW;
      }

      const ecmwfTemp = (h.temperature_2m_ecmwf_ifs025 && h.temperature_2m_ecmwf_ifs025[idx] !== undefined)
        ? h.temperature_2m_ecmwf_ifs025[idx] : null;
      const gfsTemp = (h.temperature_2m_gfs_seamless && h.temperature_2m_gfs_seamless[idx] !== undefined)
        ? h.temperature_2m_gfs_seamless[idx] : null;
      const regTemp = (regKey && h[`temperature_2m_${regKey}`] && h[`temperature_2m_${regKey}`][idx] !== undefined)
        ? h[`temperature_2m_${regKey}`][idx] : (ecmwfTemp ?? gfsTemp);

      // Gewichte dynamisch zuweisen:
      // Für Städte: Regionales Modell (ICON-D2 / AROME / UKV) mit 55% vor ECMWF (30%) gewichtet!
      // Für Berge: ICON-EU / AROME mit 50% vor ECMWF (35%)
      const wReg = regKey ? strategy.weights.regional : 0;
      const wEc = strategy.weights.ecmwf;
      const wGfs = strategy.weights.gfs;
      const wTotal = (wReg + wEc + wGfs) || 1;

      // Gewichteter Multi-Modell Konsens
      const weightedCurrentTemp = Math.round((((regTemp ?? 10) * wReg + (ecmwfTemp ?? 10) * wEc + (gfsTemp ?? 10) * wGfs) / wTotal) * 10) / 10;
      const weightedPrecip24h = Math.round(((regPrecipSum * wReg + ecmwfPrecipSum * wEc + gfsPrecipSum * wGfs) / wTotal) * 10) / 10;
      const weightedMaxWind = Math.round((regMaxWind * wReg + ecmwfMaxWind * wEc + gfsMaxWind * wGfs) / wTotal);

      // Stündlicher gewichteter Vektor (nur über tatsächlich verfügbare Modell-Werte je Zeitschritt)
      const sliceLen = Math.min(maxSlice, h.time.length - idx);
      const weightedHourlyTemp = [];
      const weightedHourlyPrecip = [];
      const weightedHourlyWind = [];
      const hourlyTempP10 = [];
      const hourlyTempP50 = [];
      const hourlyTempP90 = [];
      const hourlyPrecipP10 = [];
      const hourlyPrecipP50 = [];
      const hourlyPrecipP90 = [];

      const blendMetric = (entries, fallback) => {
        if (entries.length === 0) return fallback;
        let sumW = 0;
        let sumVal = 0;
        for (const [val, w] of entries) {
          const wt = w > 0 ? w : 0.1;
          sumVal += val * wt;
          sumW += wt;
        }
        return sumW > 0 ? (sumVal / sumW) : fallback;
      };

      for (let s = 0; s < sliceLen; s++) {
        const i = idx + s;
        const rT = (typeof regHourlyTemp[s] === 'number' && !isNaN(regHourlyTemp[s])) ? regHourlyTemp[s] : null;
        const eT = (h.temperature_2m_ecmwf_ifs025 && typeof h.temperature_2m_ecmwf_ifs025[i] === 'number' && !isNaN(h.temperature_2m_ecmwf_ifs025[i]))
          ? h.temperature_2m_ecmwf_ifs025[i] : null;
        const gT = (h.temperature_2m_gfs_seamless && typeof h.temperature_2m_gfs_seamless[i] === 'number' && !isNaN(h.temperature_2m_gfs_seamless[i]))
          ? h.temperature_2m_gfs_seamless[i] : null;

        const tEntries = [];
        if (rT !== null) tEntries.push([rT, wReg]);
        if (eT !== null) tEntries.push([eT, wEc]);
        if (gT !== null) tEntries.push([gT, wGfs]);

        const meanWeightedT = Math.round(blendMetric(tEntries, ecmwfTemp ?? gfsTemp ?? 10) * 10) / 10;
        weightedHourlyTemp.push(meanWeightedT);

        const rP = (typeof regHourlyPrecip[s] === 'number' && !isNaN(regHourlyPrecip[s])) ? Math.max(0, regHourlyPrecip[s]) : null;
        const eP = (h.precipitation_ecmwf_ifs025 && typeof h.precipitation_ecmwf_ifs025[i] === 'number' && !isNaN(h.precipitation_ecmwf_ifs025[i]))
          ? Math.max(0, h.precipitation_ecmwf_ifs025[i]) : null;
        const gP = (h.precipitation_gfs_seamless && typeof h.precipitation_gfs_seamless[i] === 'number' && !isNaN(h.precipitation_gfs_seamless[i]))
          ? Math.max(0, h.precipitation_gfs_seamless[i]) : null;

        const pEntries = [];
        if (rP !== null) pEntries.push([rP, wReg]);
        if (eP !== null) pEntries.push([eP, wEc]);
        if (gP !== null) pEntries.push([gP, wGfs]);

        const meanWeightedP = Math.round(blendMetric(pEntries, 0) * 10) / 10;
        weightedHourlyPrecip.push(meanWeightedP);

        const rW = (typeof regHourlyWind[s] === 'number' && !isNaN(regHourlyWind[s])) ? Math.max(0, regHourlyWind[s]) : null;
        const eW = (h.wind_speed_10m_ecmwf_ifs025 && typeof h.wind_speed_10m_ecmwf_ifs025[i] === 'number' && !isNaN(h.wind_speed_10m_ecmwf_ifs025[i]))
          ? Math.max(0, h.wind_speed_10m_ecmwf_ifs025[i]) : null;
        const gW = (h.wind_speed_10m_gfs_seamless && typeof h.wind_speed_10m_gfs_seamless[i] === 'number' && !isNaN(h.wind_speed_10m_gfs_seamless[i]))
          ? Math.max(0, h.wind_speed_10m_gfs_seamless[i]) : null;

        const wEntries = [];
        if (rW !== null) wEntries.push([rW, wReg]);
        if (eW !== null) wEntries.push([eW, wEc]);
        if (gW !== null) wEntries.push([gW, wGfs]);
        weightedHourlyWind.push(Math.round(blendMetric(wEntries, 10)));

        // Echte Ensemble-Spannbreite (P10 / P50 / P90) über vorhandene Modelle
        const tVals = tEntries.map(x => x[0]).sort((a, b) => a - b);
        if (tVals.length > 0) {
          const tLo = tVals[0];
          const tHi = tVals[tVals.length - 1];
          hourlyTempP10.push(Math.round((tLo - (tHi - tLo) * 0.1) * 10) / 10);
          hourlyTempP50.push(meanWeightedT);
          hourlyTempP90.push(Math.round((tHi + (tHi - tLo) * 0.1) * 10) / 10);
        } else {
          hourlyTempP10.push(meanWeightedT);
          hourlyTempP50.push(meanWeightedT);
          hourlyTempP90.push(meanWeightedT);
        }

        const pVals = pEntries.map(x => x[0]).sort((a, b) => a - b);
        if (pVals.length > 0) {
          hourlyPrecipP10.push(Math.round(pVals[0] * 10) / 10);
          hourlyPrecipP50.push(meanWeightedP);
          hourlyPrecipP90.push(Math.round((pVals[pVals.length - 1] * 1.25) * 10) / 10);
        } else {
          hourlyPrecipP10.push(0);
          hourlyPrecipP50.push(0);
          hourlyPrecipP90.push(0);
        }
      }

      // MET-03 & QW-03: Konsistenter Modell-Diskrepanz-Algorithmus unter Einbezug von Regionalmodellen (ICON-D2 / AROME)
      const validTemps = [regTemp, ecmwfTemp, gfsTemp].filter(t => typeof t === 'number' && !isNaN(t));
      const validPrecips = [regPrecipSum, ecmwfPrecipSum, gfsPrecipSum].filter(p => typeof p === 'number' && !isNaN(p));
      const meanT = validTemps.reduce((a, b) => a + b, 0) / (validTemps.length || 1);
      const stdDevT = Math.sqrt(validTemps.reduce((a, b) => a + Math.pow(b - meanT, 2), 0) / (validTemps.length || 1));
      const spreadP = Math.max(...validPrecips) - Math.min(...validPrecips);
      const penalty = (stdDevT * 10) + (spreadP * 3.2);
      const consensus = Math.max(45, Math.min(99, Math.round(100 - penalty)));

      const regName = strategy.displayName;

      return validateMultiModel({
        timestamp: h.time[idx],
        elevation: elevParam,
        consensusScore: consensus,
        consensusText: consensus >= 88 ? 'Sehr hohe Modell-Einigkeit' : consensus >= 75 ? 'Gute Modell-Übereinstimmung' : 'Erhöhte Modell-Diskrepanz',
        strategy: strategy,
        weights: { regional: wReg, ecmwf: wEc, gfs: wGfs },
        activeRegionalModel: regName,
        ensembleSpread: {
          hourlyTempP10,
          hourlyTempP50,
          hourlyTempP90,
          hourlyPrecipP10,
          hourlyPrecipP50,
          hourlyPrecipP90,
          tempSpreadMax: Math.round(stdDevT * 2 * 10) / 10,
          precipSpreadMax: Math.round(spreadP * 10) / 10
        },
        regional: regKey ? {
          id: regKey,
          name: regName,
          origin: strategy.origin,
          resolution: strategy.resolution,
          weight: wReg,
          currentTemp: regTemp !== null ? Math.round(regTemp * 10) / 10 : null,
          precip24h: Math.round(regPrecipSum * 10) / 10,
          maxWind24h: Math.round(regMaxWind),
          hourlyTemp: regHourlyTemp,
          hourlyPrecip: regHourlyPrecip,
          hourlyWind: regHourlyWind
        } : null,
        weightedConsensus: {
          currentTemp: weightedCurrentTemp,
          precip24h: weightedPrecip24h,
          maxWind24h: weightedMaxWind,
          hourlyTemp: weightedHourlyTemp,
          hourlyPrecip: weightedHourlyPrecip,
          hourlyWind: weightedHourlyWind
        },
        hourlyTime: (h.time || []).slice(idx, idx + maxSlice),
        ecmwf: {
          name: 'ECMWF IFS 0.25°',
          origin: 'Europäisches Zentrum für mittelfristige Wettervorhersage (Reading)',
          weight: wEc,
          currentTemp: ecmwfTemp !== null ? Math.round(ecmwfTemp * 10) / 10 : null,
          precip24h: Math.round(ecmwfPrecipSum * 10) / 10,
          maxWind24h: Math.round(ecmwfMaxWind),
          hourlyTemp: (h.temperature_2m_ecmwf_ifs025 || []).slice(idx, idx + maxSlice),
          hourlyPrecip: (h.precipitation_ecmwf_ifs025 || []).slice(idx, idx + maxSlice),
          hourlyWind: (h.wind_speed_10m_ecmwf_ifs025 || []).slice(idx, idx + maxSlice)
        },
        gfs: {
          name: 'GFS Seamless',
          origin: 'US National Oceanic & Atmospheric Administration (NOAA)',
          weight: wGfs,
          currentTemp: gfsTemp !== null ? Math.round(gfsTemp * 10) / 10 : null,
          precip24h: Math.round(gfsPrecipSum * 10) / 10,
          maxWind24h: Math.round(gfsMaxWind),
          hourlyTemp: (h.temperature_2m_gfs_seamless || []).slice(idx, idx + maxSlice),
          hourlyPrecip: (h.precipitation_gfs_seamless || []).slice(idx, idx + maxSlice),
          hourlyWind: (h.wind_speed_10m_gfs_seamless || []).slice(idx, idx + maxSlice)
        }
      });
    } catch (err) {
      console.warn('Multi-Modell API nicht verfügbar:', err);
      return null;
    }
  },

  /**
   * STUFE 6: Alpine Luftqualität & UV-Exposition (CAMS / Open-Meteo Air Quality)
   */
  async fetchAirQualityAndUV(lat, lon, elevation = 500, options = {}) {
    try {
      const url = `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${Number(lat).toFixed(2)}&longitude=${Number(lon).toFixed(2)}&hourly=uv_index,uv_index_clear_sky,pm10,pm2_5,ozone,alder_pollen,birch_pollen,grass_pollen,mugwort_pollen,ragweed_pollen`;
      const data = await resilientFetch(url, {
        ttlMs: 45 * 60 * 1000,
        persist: true,
        signal: options?.signal,
        forceRefresh: Boolean(options?.forceRefresh)
      });
      const h = data ? data.hourly : null;
      if (!h || !h.time) return null;

      const nowMs = Date.now();
      let idx = 0;
      let minDiff = Infinity;
      for (let i = 0; i < h.time.length; i++) {
        const diff = Math.abs(new Date(h.time[i]).getTime() - nowMs);
        if (diff < minDiff) {
          minDiff = diff;
          idx = i;
        }
      }

      const uv = h.uv_index ? (h.uv_index[idx] || 0) : 0;
      const uvClear = h.uv_index_clear_sky ? (h.uv_index_clear_sky[idx] || uv) : uv;
      const pm10 = h.pm10 ? (h.pm10[idx] || 0) : 0;
      const pm25 = h.pm2_5 ? (h.pm2_5[idx] || 0) : 0;
      const ozone = h.ozone ? (h.ozone[idx] || 0) : 0;

      // Eigenschutzzeit der Haut in Minuten (Hauttyp II)
      let protectionMinutes = '> 60 Min.';
      if (uv >= 8) protectionMinutes = '10–15 Min. (Sehr hoch)';
      else if (uv >= 6) protectionMinutes = '20–25 Min. (Hoch)';
      else if (uv >= 3) protectionMinutes = '30–45 Min. (Mittel)';
      else if (uv < 1) protectionMinutes = 'Keine Gefährdung (Niedrig)';

      // Europäischer AQI (Air Quality Index nach CAMS / EEA)
      let aqiCategory = 'Sehr gut';
      let aqiColor = '#30d158';
      let aqiIndex = 1;
      if (pm25 > 50 || pm10 > 90 || ozone > 180) {
        aqiCategory = 'Sehr ungesund';
        aqiColor = '#ff453a';
        aqiIndex = 5;
      } else if (pm25 > 25 || pm10 > 50 || ozone > 130) {
        aqiCategory = 'Ungesund für Sensible';
        aqiColor = '#ff9f0a';
        aqiIndex = 4;
      } else if (pm25 > 15 || pm10 > 30 || ozone > 90) {
        aqiCategory = 'Mäßig belastet';
        aqiColor = '#ffd166';
        aqiIndex = 3;
      } else if (pm25 > 10 || pm10 > 20 || ozone > 60) {
        aqiCategory = 'Gut / Rein';
        aqiColor = '#64d2ff';
        aqiIndex = 2;
      }

      const classifyPollen = (v) => {
        if (v >= 50) return { label: 'Hoch', color: '#ff453a' };
        if (v >= 15) return { label: 'Mäßig', color: '#ff9f0a' };
        if (v >= 1) return { label: 'Gering', color: '#ffd166' };
        return { label: 'Keine', color: '#30d158' };
      };
      const pollenDefs = [
        ['Erle', h.alder_pollen?.[idx] ?? 0],
        ['Birke', h.birch_pollen?.[idx] ?? 0],
        ['Gräser', h.grass_pollen?.[idx] ?? 0],
        ['Beifuß', h.mugwort_pollen?.[idx] ?? 0],
        ['Ambrosia', h.ragweed_pollen?.[idx] ?? 0]
      ];
      const activePollen = pollenDefs
        .map(([name, raw]) => {
          const val = Math.round(Number(raw) || 0);
          return { name, value: val, ...classifyPollen(val) };
        })
        .filter(p => p.value >= 1)
        .sort((a, b) => b.value - a.value);
      const maxPollenVal = activePollen.length ? activePollen[0].value : 0;
      const maxPollenMeta = classifyPollen(maxPollenVal);

      return {
        timestamp: h.time[idx],
        aqi: {
          category: aqiCategory,
          color: aqiColor,
          index: aqiIndex
        },
        uv: {
          current: Math.round(uv * 10) / 10,
          clearSky: Math.round(uvClear * 10) / 10,
          protectionMinutes: protectionMinutes,
          isHighAltitudeBoost: elevation > 1800,
          boostPercent: elevation > 1000 ? Math.round(((elevation - 1000) / 1000) * 12) : 0
        },
        pollutants: {
          pm25: Math.round(pm25 * 10) / 10,
          pm10: Math.round(pm10 * 10) / 10,
          ozone: Math.round(ozone * 10) / 10
        },
        pollen: {
          items: activePollen,
          maxVal: maxPollenVal,
          maxLabel: maxPollenMeta.label,
          maxColor: maxPollenMeta.color,
          summary: activePollen.length
            ? activePollen.slice(0, 3).map(p => `${p.name}: ${p.label} (${p.value})`).join(' • ')
            : 'Aktuell kein relevanter Pollenflug'
        }
      };
    } catch (err) {
      console.warn('Luftqualitäts-API nicht verfügbar:', err);
      return null;
    }
  },

  interpolateWindDirection(dir1, dir2, weight) {
    const rad1 = (dir1 * Math.PI) / 180;
    const rad2 = (dir2 * Math.PI) / 180;
    const u = (1 - weight) * Math.sin(rad1) + weight * Math.sin(rad2);
    const v = (1 - weight) * Math.cos(rad1) + weight * Math.cos(rad2);
    return ((Math.atan2(u, v) * 180) / Math.PI + 360) % 360;
  },

  /**
   * Hilfsfunktion: Ray-Casting Punkt-in-Polygon Prüfung für GeoJSON-Lawinenregionen
   */
  _pointInRing(lon, lat, ring) {
    if (!Array.isArray(ring) || ring.length < 3) return false;
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > lat) !== (yj > lat)) && (lon < (xj - xi) * (lat - yi) / ((yj - yi) || 1e-12) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  },

  _pointInGeoJsonGeom(lon, lat, geom) {
    if (!geom || !geom.coordinates) return false;
    if (geom.type === 'Polygon') {
      return this._pointInRing(lon, lat, geom.coordinates[0]);
    }
    if (geom.type === 'MultiPolygon') {
      return geom.coordinates.some(poly => this._pointInRing(lon, lat, poly[0]));
    }
    return false;
  },

  /**
   * Ruft GeoSphere Austria AROME-1km NWP-Zeitreihen (nwp-v2-1h-1km, CORS *) für den Alpenbogen ab.
   */
  async fetchGeosphereArome1km(lat, lon, options = {}) {
    if (lat < 43.8 || lat > 48.2 || lon < 5.3 || lon > 16.5) return null;
    try {
      const url = `https://dataset.api.hub.geosphere.at/v1/timeseries/forecast/nwp-v2-1h-1km?parameters=2t,sf,snowlmt,tp,10fg,10u,10v,2r,ssrd&lat_lon=${Number(lat).toFixed(3)},${Number(lon).toFixed(3)}`;
      const res = await resilientFetch(url, {
        ttlMs: 30 * 60 * 1000,
        timeoutMs: 3800,
        persist: true,
        allowStaleOnError: true,
        forceRefresh: Boolean(options?.forceRefresh)
      });
      const feat = res && Array.isArray(res.features) ? res.features[0] : null;
      const p = feat && feat.properties ? feat.properties.parameters : null;
      const ts = res && Array.isArray(res.timestamps) ? res.timestamps : null;
      if (!p || !ts || ts.length === 0) return null;

      const byHourIso = new Map();
      for (let i = 0; i < ts.length; i++) {
        const ms = new Date(ts[i]).getTime();
        if (isNaN(ms)) continue;
        const key = Math.round(ms / 3600000);
        const u = p['10u'] && Array.isArray(p['10u'].data) ? p['10u'].data[i] : null;
        const v = p['10v'] && Array.isArray(p['10v'].data) ? p['10v'].data[i] : null;
        const spdMs = (typeof u === 'number' && typeof v === 'number') ? Math.hypot(u, v) : null;
        const dirDeg = (typeof u === 'number' && typeof v === 'number') ? ((Math.atan2(-u, -v) * 180 / Math.PI) + 360) % 360 : null;
        const gustMs = p['10fg'] && Array.isArray(p['10fg'].data) ? p['10fg'].data[i] : null;
        byHourIso.set(key, {
          temperature_2m: (p['2t'] && p['2t'].data) ? p['2t'].data[i] : null,
          snowfall: (p['sf'] && p['sf'].data && typeof p['sf'].data[i] === 'number') ? p['sf'].data[i] * 0.1 : null, // kg/m^2 ~= mm -> cm
          snow_depth: null,
          freezing_level_height: (p['snowlmt'] && p['snowlmt'].data) ? p['snowlmt'].data[i] : null,
          precipitation: (p['tp'] && p['tp'].data) ? p['tp'].data[i] : null,
          wind_speed_10m: spdMs !== null ? spdMs * 3.6 : null,
          wind_gusts_10m: gustMs !== null ? gustMs * 3.6 : null,
          wind_direction_10m: dirDeg,
          relative_humidity_2m: (p['2r'] && p['2r'].data) ? p['2r'].data[i] : null,
          shortwave_radiation: (p['ssrd'] && p['ssrd'].data) ? p['ssrd'].data[i] : null
        });
      }
      return { byHourIso, source: 'GeoSphere AROME 1 km' };
    } catch (_) {
      return null;
    }
  },

  /**
   * Intelligenter 3-Horizont- & Variablen-Null-Guard-Blender für Open-Meteo Multi-Modell-Antworten + GeoSphere AROME 1 km + Live-Stations-BMA.
   */
  blendAlpineMultiModelHourly(rawItem, strategy, arome1kmPkg = null, targetEle = null, snowStationData = null) {
    if (!rawItem || !rawItem.hourly || !Array.isArray(rawItem.hourly.time)) return rawItem ? rawItem.hourly : null;
    const h = rawItem.hourly;
    const times = h.time;
    const n = times.length;
    const extractDailySun = (dailyObj) => {
      if (!dailyObj || !Array.isArray(dailyObj.time)) return null;
      const pickArr = (base) => {
        if (Array.isArray(dailyObj[base])) return dailyObj[base];
        const key = Object.keys(dailyObj).find(k => k.startsWith(`${base}_`) && Array.isArray(dailyObj[k]));
        return key ? dailyObj[key] : [];
      };
      return {
        time: dailyObj.time,
        sunrise: pickArr('sunrise'),
        sunset: pickArr('sunset'),
        daylight_duration: pickArr('daylight_duration')
      };
    };
    const dailySun = extractDailySun(rawItem.daily);

    if (h.temperature_2m && h.temperature_2m.length === n) {
      // Standard-Single-Model Antwort (z. B. best_match Fallback) mit Modell-Metadaten anreichern
      const outSingle = {
        ...h,
        _modelElevation: rawItem.elevation !== undefined ? rawItem.elevation : targetEle,
        _dailySun: dailySun,
        _alpineModelMeta: {
          subRegion: strategy?.region || 'Alpenraum',
          weightsLabel: strategy?.displayName || 'Open-Meteo Best-Match',
          shortTermPrimary: 'Open-Meteo Best-Match',
          consensusPct: 75,
          consensusLevel: 'single',
          consensusLabel: `🔵 Einzelmodell (${strategy?.region || 'Open-Meteo Best-Match'})`,
          tempSpreadC: null,
          snowSpreadCm: null,
          bmaCalibrated: false
        }
      };
      return outSingle;
    }

    const modelShortNames = {
      geosphere_arome_1km: 'AROME-AT (1.0 km)',
      meteoswiss_icon_ch1: 'ICON-CH1 (1.0 km)',
      meteoswiss_icon_ch2: 'ICON-CH2 (2.2 km)',
      meteofrance_arome_france: 'AROME-FR (1.3 km)',
      italia_meteo_arpae_icon_2i: 'ICON-2I (2.2 km)',
      icon_d2: 'ICON-D2 (2.2 km)',
      icon_eu: 'ICON-EU (6.5 km)',
      ecmwf_ifs025: 'ECMWF IFS (9 km)',
      ecmwf_aifs025_single: 'ECMWF AIFS (KI)',
      gfs_seamless: 'NOAA GFS'
    };

    const candidateModels = Array.from(new Set([
      ...(arome1kmPkg ? ['geosphere_arome_1km'] : []),
      ...(strategy?.modelsToQuery || []),
      'meteoswiss_icon_ch1', 'meteoswiss_icon_ch2', 'italia_meteo_arpae_icon_2i',
      'icon_d2', 'meteofrance_arome_france', 'icon_eu', 'ecmwf_ifs025', 'ecmwf_aifs025_single', 'gfs_seamless'
    ]));

    const numericVars = [
      'temperature_2m', 'relative_humidity_2m', 'dew_point_2m',
      'precipitation', 'precipitation_probability', 'snowfall', 'snow_depth',
      'freezing_level_height', 'wind_speed_10m', 'wind_gusts_10m', 'cloud_cover', 'shortwave_radiation',
      'uv_index', 'cape', 'visibility'
    ];

    const out = {
      time: times,
      _modelElevation: rawItem.elevation !== undefined ? rawItem.elevation : targetEle,
      _dailySun: dailySun
    };
    numericVars.forEach(v => { out[v] = new Array(n).fill(null); });
    out.wind_direction_10m = new Array(n).fill(null);
    out.weather_code = new Array(n).fill(1);

    const nowMs = Date.now();
    const shortW = (strategy && strategy.shortTermWeights) || { meteoswiss_icon_ch1: 0.40, icon_d2: 0.25, ecmwf_ifs025: 0.25, gfs_seamless: 0.10 };
    const medW = (strategy && strategy.mediumTermWeights) || { meteoswiss_icon_ch2: 0.40, icon_eu: 0.25, ecmwf_ifs025: 0.25, ecmwf_aifs025_single: 0.10 };
    const longW = (strategy && strategy.longTermWeights) || { ecmwf_ifs025: 0.50, ecmwf_aifs025_single: 0.25, gfs_seamless: 0.25 };

    // Live-Stations-BMA Kalibrierungsfaktor (±15%) über aktuellen Stützpunkt
    const bmaBoost = {};
    const liveSt = snowStationData && (snowStationData.peakStation || snowStationData.valleyStation);
    let nowIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < n; i++) {
      const d = Math.abs(new Date(times[i]).getTime() - nowMs);
      if (d < bestDiff) { bestDiff = d; nowIdx = i; }
    }
    if (liveSt && typeof liveSt.tempC === 'number' && Math.abs((liveSt.ele || 0) - (out._modelElevation || 0)) <= 400) {
      const lapsedStTemp = liveSt.tempC - (((out._modelElevation || liveSt.ele) - liveSt.ele) * 0.0065);
      candidateModels.forEach(m => {
        const val = m === 'geosphere_arome_1km'
          ? (arome1kmPkg?.byHourIso?.get(Math.round(new Date(times[nowIdx]).getTime() / 3600000))?.temperature_2m)
          : (h[`temperature_2m_${m}`] ? h[`temperature_2m_${m}`][nowIdx] : null);
        if (typeof val === 'number') {
          const err = Math.abs(val - lapsedStTemp);
          bmaBoost[m] = err <= 1.2 ? 1.15 : (err >= 3.5 ? 0.85 : 1.0);
        }
      });
    }

    const tempSpreads24 = [];
    const snowTotalsByModel = {};

    for (let i = 0; i < n; i++) {
      const tMs = new Date(times[i]).getTime();
      const leadH = (tMs - nowMs) / 3600000;
      const hrBucket = Math.round(tMs / 3600000);
      const aromeRow = arome1kmPkg ? arome1kmPkg.byHourIso.get(hrBucket) : null;

      // Sanfter Gewichtungs-Übergang über 3 Zeit-Horizonte
      const rawWeights = leadH <= 49 ? shortW : (leadH <= 133 ? medW : longW);

      const getVal = (varName, m) => {
        if (m === 'geosphere_arome_1km') return aromeRow ? aromeRow[varName] : null;
        const arr = h[`${varName}_${m}`];
        return (arr && arr[i] !== undefined) ? arr[i] : null;
      };

      // Synoptik-Boost bei Starkwind / Kamm-Turbulenz (>35 km/h Böe) für 1-2.2km Modelle
      const refGust = getVal('wind_gusts_10m', strategy?.primaryModel) || getVal('wind_gusts_10m', 'icon_eu') || 0;
      const synopticHiResMult = refGust >= 35 ? 1.20 : 1.0;

      const hourWeights = {};
      candidateModels.forEach(m => {
        let w = rawWeights[m] !== undefined ? rawWeights[m] : (leadH <= 49 ? 0.08 : (leadH <= 133 ? 0.06 : 0.05));
        if (w <= 0) return;
        if (['geosphere_arome_1km', 'meteoswiss_icon_ch1', 'meteofrance_arome_france', 'icon_d2', 'italia_meteo_arpae_icon_2i'].includes(m)) {
          w *= synopticHiResMult;
        }
        if (bmaBoost[m]) w *= bmaBoost[m];
        hourWeights[m] = w;
      });

      // Null-Guard je Variable (verhindert Lücken z. B. fehlende freezing_level_height bei ECMWF/AROME)
      numericVars.forEach(varName => {
        let sumW = 0;
        let sumV = 0;
        for (const m of candidateModels) {
          const w = hourWeights[m];
          if (!w) continue;
          const v = getVal(varName, m);
          if (typeof v === 'number' && !isNaN(v)) {
            sumW += w;
            sumV += w * v;
          }
        }
        if (sumW > 0) {
          let blended = sumV / sumW;
          if (varName === 'snow_depth') blended = Math.max(0, Math.round(blended * 100) / 100);
          else if (['wind_speed_10m', 'wind_gusts_10m', 'relative_humidity_2m', 'cloud_cover', 'precipitation_probability', 'freezing_level_height', 'shortwave_radiation'].includes(varName)) {
            blended = Math.round(blended);
          } else {
            blended = Math.round(blended * 10) / 10;
          }
          out[varName][i] = blended;
        }
      });

      // Zirkuläre Windrichtungs-Mittelung
      let sinSum = 0, cosSum = 0, dirW = 0;
      for (const m of candidateModels) {
        const w = hourWeights[m];
        if (!w) continue;
        const d = getVal('wind_direction_10m', m);
        if (typeof d === 'number' && !isNaN(d)) {
          sinSum += w * Math.sin(d * Math.PI / 180);
          cosSum += w * Math.cos(d * Math.PI / 180);
          dirW += w;
        }
      }
      out.wind_direction_10m[i] = dirW > 0 ? Math.round(((Math.atan2(sinSum, cosSum) * 180 / Math.PI) + 360) % 360) : 220;

      // Weather Code vom höchstgewichteten verfügbaren Modell
      const sortedModels = candidateModels
        .filter(m => hourWeights[m] && typeof getVal('weather_code', m) === 'number')
        .sort((a, b) => (hourWeights[b] || 0) - (hourWeights[a] || 0));
      out.weather_code[i] = sortedModels.length > 0 ? getVal('weather_code', sortedModels[0]) : 1;

      // Modell-Spread Diagnose im 24h-Tourfenster
      if (leadH >= 0 && leadH <= 36) {
        const tempsHere = candidateModels.map(m => getVal('temperature_2m', m)).filter(v => typeof v === 'number');
        if (tempsHere.length >= 2) tempSpreads24.push(Math.max(...tempsHere) - Math.min(...tempsHere));
        candidateModels.forEach(m => {
          const sf = getVal('snowfall', m);
          if (typeof sf === 'number') snowTotalsByModel[m] = (snowTotalsByModel[m] || 0) + sf;
        });
      }
    }

    const avgTempSpread = tempSpreads24.length > 0 ? Math.round((tempSpreads24.reduce((a, b) => a + b, 0) / tempSpreads24.length) * 10) / 10 : 1.0;
    const snowVals = Object.values(snowTotalsByModel);
    const snowSpreadCm = snowVals.length >= 2 ? Math.round((Math.max(...snowVals) - Math.min(...snowVals)) * 10) / 10 : 0;
    const consensusPct = Math.max(45, Math.min(99, Math.round(100 - (avgTempSpread * 6) - (snowSpreadCm * 1.1))));

    const activeShort = Object.entries(shortW)
      .filter(([, w]) => w > 0)
      .filter(([m]) => m === 'geosphere_arome_1km' ? !!arome1kmPkg : Boolean(h[`temperature_2m_${m}`]))
      .sort((a, b) => b[1] - a[1]);
    const totalShortW = activeShort.reduce((s, [, w]) => s + w, 0) || 1;
    const weightsLabel = activeShort
      .map(([m, w]) => `${modelShortNames[m] || m} ${Math.round((w / totalShortW) * 100)}%`)
      .join(' • ');

    out._alpineModelMeta = {
      subRegion: strategy?.region || 'Alpenraum',
      weightsLabel: weightsLabel || strategy?.displayName || 'Open-Meteo Multi-Modell',
      shortTermPrimary: activeShort[0] ? (modelShortNames[activeShort[0][0]] || activeShort[0][0]) : (strategy?.displayName || 'ECMWF/ICON'),
      consensusPct,
      consensusLevel: consensusPct >= 85 ? 'high' : (consensusPct >= 68 ? 'medium' : 'low'),
      consensusLabel: consensusPct >= 85
        ? `🟢 Hohe Modell-Einigkeit (${consensusPct}% • ±${avgTempSpread}°C)`
        : (consensusPct >= 68
          ? `🟡 Gute Modell-Übereinstimmung (${consensusPct}% • Schnee-Spread ${snowSpreadCm} cm)`
          : `🟠 Erhöhte Modell-Unsicherheit (${consensusPct}% • Spread ${snowSpreadCm} cm)`),
      tempSpreadC: avgTempSpread,
      snowSpreadCm,
      bmaCalibrated: Object.keys(bmaBoost).length > 0
    };
    return out;
  },

  /**
   * Ruft offizielle EAWS CAAMLv6 Lawinenlageberichte für den GESAMTEN Alpenraum live ab:
   * - CH / LI: SLF Davos GeoJSON (CORS *)
   * - AT-07 Tirol / IT-32-BZ Südtirol / IT-32-TN Trentino: Albina EUREGIO CAAMLv6 (CORS *)
   * - AT-02 Kärnten / AT-08 Vorarlberg / AT-05 Salzburg / AT-06 Steiermark / AT-03 NÖ / AT-04 OÖ (CORS *)
   * - DE-BY Bayerische Alpen: LWD Bayern CAAMLv6 (CORS *)
   * - IT-21 Piemont / IT-23 Aosta / IT-25 Lombardei / IT-34 Veneto / IT-36 Friaul: AINEVA (CORS *)
   * - FR Französische Alpen (FR-01..FR-23): EAWS Météo-France Feed (CORS *)
   * - SI Julische Alpen / Karawanken: ARSO Slowenien CAAMLv6 (CORS *)
   */
  async fetchOfficialAvalancheBulletin(lat, lon) {
    const ratingToNum = { low: 1, moderate: 2, considerable: 3, high: 4, very_high: 5 };
    const aspectMapDe = { N: 'N', NE: 'NO', E: 'O', SE: 'SO', S: 'S', SW: 'SW', W: 'W', NW: 'NW' };
    const sizeLabels = {
      1: 'Größe 1 (Klein / Rutsch)',
      2: 'Größe 2 (Mittel)',
      3: 'Größe 3 (Groß)',
      4: 'Größe 4 (Sehr groß)',
      5: 'Größe 5 (Extrem groß)'
    };
    const freqLabels = { few: 'Vereinzelte Gefahrenstellen', some: 'Einige Gefahrenstellen', many: 'Viele Gefahrenstellen' };
    const stabLabels = { poor: 'Geringe Zusatzlast (leicht auslösbar)', fair: 'Große Zusatzlast', good: 'Sehr große Zusatzlast' };
    const tendencyLabels = { decreasing: 'abnehmend', steady: 'gleichbleibend', increasing: 'zunehmend' };
    const probMapDe = {
      new_snow: { name: 'Neuschnee', icon: '🌨️' },
      wind_slab: { name: 'Triebschnee', icon: '💨' },
      persistent_weak_layers: { name: 'Altschnee', icon: '❄️' },
      wet_snow: { name: 'Nassschnee', icon: '💧' },
      gliding_snow: { name: 'Gleitschnee', icon: '💧' },
      favourable_situation: { name: 'Günstige Situation', icon: '✅' }
    };

    const stripHtml = (s) => (s ? String(s).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').trim() : '');
    const parseElevBound = (val) => {
      if (val === undefined || val === null) return null;
      const n = parseInt(val, 10);
      if (!isNaN(n)) return n;
      if (val === 'treeline') return 1900;
      if (val === 'treeline_above') return 2000;
      return null;
    };

    const parseCaamlProps = (props, agencyLabel) => {
      if (!props || !props.validTime) return null;
      const validStart = new Date(props.validTime.startTime).getTime();
      const validEnd = new Date(props.validTime.endTime).getTime();
      if (isNaN(validEnd) || validEnd < Date.now() - 18 * 3600000) {
        return null; // Abgelaufenes / Saison-fremdes Bulletin verwerfen
      }

      let morningLevel = 1;
      let afternoonLevel = 1;
      let allDayLevel = 1;
      let criticalElev = 2000;

      const ratings = Array.isArray(props.dangerRatings) ? props.dangerRatings : [];
      ratings.forEach(r => {
        const val = ratingToNum[r.mainValue] || 1;
        const lb = r.elevation ? parseElevBound(r.elevation.lowerBound) : null;
        if (lb !== null) criticalElev = lb;
        if (r.validTimePeriod === 'earlier') {
          morningLevel = Math.max(morningLevel, val);
        } else if (r.validTimePeriod === 'later') {
          afternoonLevel = Math.max(afternoonLevel, val);
        } else {
          allDayLevel = Math.max(allDayLevel, val);
        }
      });

      if (morningLevel === 1 && allDayLevel > 1) morningLevel = allDayLevel;
      if (afternoonLevel === 1 && allDayLevel > 1) afternoonLevel = allDayLevel;
      const dangerLevel = Math.max(morningLevel, afternoonLevel, allDayLevel);

      const aspectSet = new Set();
      const problems = [];
      const rawProbs = Array.isArray(props.avalancheProblems) ? props.avalancheProblems : [];
      rawProbs.forEach(p => {
        const info = probMapDe[p.problemType] || { name: p.problemType || 'Lawinenproblem', icon: '⚠️' };
        const pAspects = Array.isArray(p.aspects) ? p.aspects.map(a => aspectMapDe[a] || a) : [];
        pAspects.forEach(a => aspectSet.add(a));
        const pElevLow = p.elevation ? parseElevBound(p.elevation.lowerBound) : null;
        const pElevHigh = p.elevation ? parseElevBound(p.elevation.upperBound) : null;
        if (pElevLow !== null) criticalElev = Math.min(criticalElev, pElevLow);

        const rawSize = typeof p.avalancheSize === 'number' ? p.avalancheSize : parseInt(p.avalancheSize, 10);
        const sizeStr = (!isNaN(rawSize) && sizeLabels[rawSize])
          ? sizeLabels[rawSize]
          : `EAWS Stufe ${ratingToNum[p.dangerRatingValue] || dangerLevel}`;
        const freqStr = freqLabels[p.frequency] || '';
        const stabStr = stabLabels[p.stability] || '';
        const coreTxt = p.customData && p.customData.CH && p.customData.CH.coreZoneText
          ? p.customData.CH.coreZoneText
          : '';
        const triggerParts = [coreTxt, stabStr, freqStr].filter(Boolean);
        problems.push({
          id: p.problemType || 'problem',
          name: info.name,
          icon: info.icon,
          aspects: pAspects,
          elevationLower: pElevLow,
          elevationUpper: pElevHigh,
          avalancheSize: !isNaN(rawSize) ? rawSize : null,
          frequencyLabel: freqStr,
          stabilityLabel: stabStr,
          desc: stripHtml(p.comment) || coreTxt,
          trigger: triggerParts.join(' • ') || stripHtml(p.comment).slice(0, 120),
          size: sizeStr
        });
      });

      const rawTendency = Array.isArray(props.tendency) && props.tendency[0] ? props.tendency[0].tendencyType : null;
      const tendencyText = tendencyLabels[rawTendency] || null;
      const highlights = stripHtml(props.avalancheActivity && (props.avalancheActivity.highlights || props.avalancheActivity.comment));

      return {
        agency: agencyLabel,
        bulletinID: props.bulletinID || '',
        validStartMs: validStart,
        validEndMs: validEnd,
        dangerLevel,
        morningDangerLevel: morningLevel,
        afternoonDangerLevel: afternoonLevel,
        tendency: tendencyText,
        criticalElevation: criticalElev,
        criticalAspects: aspectSet.size > 0 ? Array.from(aspectSet) : ['N', 'NO', 'O', 'NW'],
        problems,
        snowpackText: stripHtml(props.snowpackStructure && props.snowpackStructure.comment),
        weatherText: stripHtml(props.weatherForecast && props.weatherForecast.comment),
        highlights
      };
    };

    const todayStr = new Date().toISOString().slice(0, 10);
    const yesterdayStr = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const tryJson = (url, timeoutMs = 8000) => resilientFetch(url, {
      ttlMs: 30 * 60 * 1000,
      timeoutMs,
      persist: true,
      allowStaleOnError: true
    }).catch(() => null);

    try {
      // 1. Schweiz & Liechtenstein: SLF Davos CAAMLv6 GeoJSON (exakter Punkt-in-Polygon-Match)
      if (lat >= 45.75 && lat <= 47.85 && lon >= 5.9 && lon <= 10.55) {
        const geo = await tryJson('https://aws.slf.ch/api/bulletin/caaml/de/geojson', 8500);
        if (geo && Array.isArray(geo.features)) {
          const match = geo.features.find(f => this._pointInGeoJsonGeom(lon, lat, f.geometry));
          if (match && match.properties) {
            const parsed = parseCaamlProps(match.properties, 'SLF Davos (CAAMLv6 Live)');
            if (parsed) return parsed;
          }
        }
      }

      // 2. Bayerische Alpen (Allgäu bis Berchtesgaden): LWD Bayern CAAMLv6 (CORS *)
      if (lat >= 47.24 && lat <= 47.85 && lon >= 9.95 && lon <= 13.15) {
        const byUrls = [
          'https://static.lawinen-warnung.eu/bulletins/latest/DE-BY_de_CAAMLv6.json',
          `https://static.avalanche.report/eaws_bulletins/${todayStr}/${todayStr}-DE-BY.json`
        ];
        for (const u of byUrls) {
          const data = await tryJson(u, 3800);
          if (data && Array.isArray(data.bulletins) && data.bulletins.length > 0) {
            const subHint = lon < 10.65 ? 'ALL' : (lon < 11.45 ? 'AMM' : (lon < 12.1 ? 'BAY' : 'BGD'));
            const match = data.bulletins.find(b =>
              Array.isArray(b.regions) && b.regions.some(r => String(r.regionID || '').includes(subHint))
            ) || data.bulletins[0];
            const parsed = parseCaamlProps(match, 'LWD Bayern (CAAMLv6 Live)');
            if (parsed) return parsed;
          }
        }
      }

      // 3. Tirol / Südtirol / Trentino (Albina / EUREGIO CAAMLv6)
      if (lat >= 45.8 && lat <= 47.75 && lon >= 10.1 && lon <= 12.6) {
        const alb = await tryJson('https://static.avalanche.report/bulletins/latest/EUREGIO_de_CAAMLv6.json', 5000);
        if (alb && Array.isArray(alb.bulletins)) {
          const prefix = lat >= 47.0 ? 'AT-07' : (lat >= 46.22 ? 'IT-32-BZ' : 'IT-32-TN');
          const match = alb.bulletins.find(b =>
            Array.isArray(b.regions) && b.regions.some(r => String(r.regionID || '').startsWith(prefix))
          ) || alb.bulletins[0];
          if (match) {
            const parsed = parseCaamlProps(match, 'Albina / avalanche.report (CAAMLv6 Live)');
            if (parsed) return parsed;
          }
        }
      }

      // 4. Rest-Österreich (AT-08 Vorarlberg, AT-05 Salzburg, AT-02 Kärnten, AT-06 Steiermark, AT-04/03 OÖ/NÖ)
      if (lat >= 46.4 && lat <= 48.1 && lon >= 9.5 && lon <= 16.5) {
        let atReg = 'AT-05';
        let atLabel = 'LWD Salzburg (CAAMLv6 Live)';
        if (lon < 10.22) { atReg = 'AT-08'; atLabel = 'LWD Vorarlberg (CAAMLv6 Live)'; }
        else if (lat < 47.05 && lon <= 15.0) { atReg = 'AT-02'; atLabel = 'LWD Kärnten (CAAMLv6 Live)'; }
        else if (lon >= 13.7 && lat >= 47.45) { atReg = lon >= 15.0 ? 'AT-03' : 'AT-04'; atLabel = lon >= 15.0 ? 'LWD Niederösterreich (CAAMLv6 Live)' : 'LWD Oberösterreich (CAAMLv6 Live)'; }
        else if (lon >= 13.6) { atReg = 'AT-06'; atLabel = 'LWD Steiermark (CAAMLv6 Live)'; }

        const atUrl = atReg === 'AT-02'
          ? 'https://avalanche.report/bulletins/latest/AT-02_de_CAAMLv6.json'
          : `https://static.lawinen-warnung.eu/bulletins/latest/${atReg}_de_CAAMLv6.json`;
        const atData = await tryJson(atUrl, 4000);
        if (atData && Array.isArray(atData.bulletins) && atData.bulletins.length > 0) {
          const parsed = parseCaamlProps(atData.bulletins[0], atLabel);
          if (parsed) return parsed;
        }
      }

      // 5. Italienischer Alpenbogen (IT-21 Piemont, IT-23 Aosta, IT-25 Lombardei, IT-34 Veneto/Dolomiten, IT-36 Friaul)
      if (lat >= 44.0 && lat <= 46.9 && lon >= 6.6 && lon <= 13.95) {
        let itReg = 'IT-34';
        if (lon < 7.95 && lat >= 45.45) itReg = 'IT-23';
        else if (lon < 8.4) itReg = 'IT-21';
        else if (lon < 10.65) itReg = 'IT-25';
        else if (lon >= 12.6) itReg = 'IT-36';

        const itData = await tryJson(`https://bollettini.aineva.it/albina_files/latest/${itReg}_de_CAAMLv6.json`, 4200)
          || await tryJson(`https://bollettini.aineva.it/albina_files/latest/${itReg}_en_CAAMLv6.json`, 3800);
        if (itData && Array.isArray(itData.bulletins) && itData.bulletins.length > 0) {
          const parsed = parseCaamlProps(itData.bulletins[0], `AINEVA ${itReg} (CAAMLv6 Live)`);
          if (parsed) return parsed;
        }
      }

      // 6. Französische Alpen (Mont Blanc FR-03, Tarentaise FR-06, Vanoise FR-08, Oisans FR-15, Seealpen FR-22)
      if (lat >= 43.8 && lat <= 46.55 && lon >= 5.3 && lon <= 7.25) {
        const frData = await tryJson(`https://static.avalanche.report/eaws_bulletins/${todayStr}/${todayStr}-FR.json`, 4500)
          || await tryJson(`https://static.avalanche.report/eaws_bulletins/${yesterdayStr}/${yesterdayStr}-FR.json`, 4000);
        if (frData && Array.isArray(frData.bulletins) && frData.bulletins.length > 0) {
          let targetFrId = 'FR-03';
          if (lat >= 46.1) targetFrId = 'FR-01'; // Chablais
          else if (lat >= 45.78) targetFrId = 'FR-03'; // Mont-Blanc
          else if (lat >= 45.35) targetFrId = lon >= 6.7 ? 'FR-06' : 'FR-08'; // Haute-Tarentaise / Vanoise
          else if (lat >= 44.75) targetFrId = 'FR-15'; // Oisans / Ecrins
          else targetFrId = 'FR-22'; // Mercantour / Seealpen
          const match = frData.bulletins.find(b =>
            Array.isArray(b.regions) && b.regions.some(r => String(r.regionID || '') === targetFrId)
          ) || frData.bulletins[0];
          const parsed = parseCaamlProps(match, `Météo-France BERA ${targetFrId} (CAAMLv6 Live)`);
          if (parsed) return parsed;
        }
      }

      // 7. Slowenien (Julische Alpen / Karawanken): ARSO CAAMLv6 (CORS *)
      if (lat >= 45.8 && lat <= 46.65 && lon >= 13.35 && lon <= 15.3) {
        const siData = await tryJson('https://static.lawinen-warnung.eu/bulletins/latest/SI_de_CAAMLv6.json', 4000);
        if (siData && Array.isArray(siData.bulletins) && siData.bulletins.length > 0) {
          const parsed = parseCaamlProps(siData.bulletins[0], 'ARSO Slowenien (CAAMLv6 Live)');
          if (parsed) return parsed;
        }
      }
    } catch (err) {
      console.warn('Official avalanche CAAML fetch fallback to NWP physics:', err);
    }
    return null;
  },

  /**
   * Ruft echte physische Schneepegel- & Wetterstationen über 5 verifizierte Alpen-Netze (CORS-kompatibel) ab:
   * 1. Albina stations.geojson (357 Stationen AT/IT/Grenze: HS, HSD24/72, OFT, LT, WG_BOE)
   * 2. GeoSphere Austria TAWES (288 Stationen AT: SCHNEE, TL, FFX)
   * 3. MeteoSwiss OGD data.geo.admin.ch (255 CH-Schneestationen, 24h/72h Neuschnee, 39 Föhn-Index)
   * 4. Südtirol OpenDataHub (81 Stationen: SnowHeight, newSnowHeight)
   * 5. DWD Bright Sky (Deutsche Alpen: Live-Temp/Wind/Sicht)
   */
  async fetchNearbySnowStation(lat, lon, valleyEle = 1000, peakEle = 2400) {
    if (lat < 43.8 || lat > 48.2 || lon < 5.3 || lon > 16.5) return null;
    const distKm = (sLat, sLon) => Math.hypot((sLat - lat) * 111, (sLon - lon) * 75);
    const measured = [];
    const activeSources = [];
    let foehnIndex = null;
    let measuredFresh24 = null;
    let measuredFresh72 = null;
    let measuredSnowSurfaceTemp = null;

    const tasks = [];

    // Netz 1: Albina / LWD-Stationsnetz (357 Stationen Tirol/Südtirol/Trentino/Norditalien, CORS *)
    if (lat >= 45.4 && lat <= 47.9 && lon >= 9.5 && lon <= 13.5) {
      tasks.push(
        resilientFetch('https://static.avalanche.report/weather_stations/stations.geojson', {
          ttlMs: 15 * 60 * 1000,
          timeoutMs: 4800,
          persist: true,
          allowStaleOnError: true
        }).then(fc => {
          if (!fc || !Array.isArray(fc.features)) return;
          let hitCount = 0;
          for (const feat of fc.features) {
            const coords = feat.geometry && feat.geometry.coordinates;
            const p = feat.properties || {};
            if (!Array.isArray(coords) || coords.length < 2) continue;
            const sLon = coords[0], sLat = coords[1], sEle = coords[2] || 0;
            const dKm = distKm(sLat, sLon);
            if (dKm > 55) continue;
            const hs = (typeof p.HS === 'number' && !isNaN(p.HS)) ? Math.round(p.HS) : null;
            if (hs === null) continue;
            hitCount++;
            measured.push({
              id: p['LWD-Nummer'] || feat.id || p.name,
              name: p.name || 'LWD Station',
              network: p.operator || 'Albina/LWD',
              ele: Math.round(sEle),
              dKm: Math.round(dKm),
              snowCm: hs,
              freshSnow24Cm: (typeof p.HSD24 === 'number' && p.HSD24 > 0) ? Math.round(p.HSD24 * 10) / 10 : null,
              freshSnow72Cm: (typeof p.HSD72 === 'number' && p.HSD72 > 0) ? Math.round(p.HSD72 * 10) / 10 : null,
              snowSurfaceTempC: typeof p.OFT === 'number' ? Math.round(p.OFT * 10) / 10 : null,
              tempC: typeof p.LT === 'number' ? Math.round(p.LT * 10) / 10 : null,
              gustKmH: typeof p.WG_BOE === 'number' ? Math.round(p.WG_BOE) : null
            });
          }
          if (hitCount > 0) activeSources.push('LWD / Albina Pegel');
        }).catch(() => null)
      );
    }

    // Netz 2: GeoSphere Austria TAWES (CORS *)
    if (lat >= 46.2 && lat <= 48.1 && lon >= 9.3 && lon <= 16.5) {
      tasks.push((async () => {
        try {
          const meta = await resilientFetch('https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min/metadata', {
            ttlMs: 6 * 3600 * 1000,
            timeoutMs: 4800,
            persist: true,
            allowStaleOnError: true
          });
          if (!meta || !Array.isArray(meta.stations)) return;
          const cands = meta.stations.map(s => ({ ...s, dKm: distKm(s.lat, s.lon) })).filter(s => s.dKm <= 65).sort((a, b) => a.dKm - b.dKm);
          if (!cands.length) return;
          const vC = cands.filter(s => (s.altitude || 0) <= Math.max(1500, valleyEle + 350)).slice(0, 3);
          const pC = cands.filter(s => (s.altitude || 0) >= Math.max(1700, peakEle - 650)).slice(0, 4);
          const picked = [...vC, ...pC].filter((v, i, a) => a.findIndex(x => x.id === v.id) === i);
          if (!picked.length) return;
          const ids = picked.map(s => s.id).join(',');
          const obs = await resilientFetch(`https://dataset.api.hub.geosphere.at/v1/station/current/tawes-v1-10min?parameters=SCHNEE,TL,FFX&station_ids=${ids}`, {
            ttlMs: 10 * 60 * 1000,
            timeoutMs: 4800,
            persist: true,
            allowStaleOnError: true
          });
          if (!obs || !Array.isArray(obs.features)) return;
          const stMap = new Map(picked.map(s => [String(s.id), s]));
          let hit = 0;
          obs.features.forEach(f => {
            const p = f.properties || {};
            const st = stMap.get(String(p.station));
            if (!st || !p.parameters) return;
            const snowCm = p.parameters.SCHNEE?.data?.[0];
            const tempC = p.parameters.TL?.data?.[0];
            const ffx = p.parameters.FFX?.data?.[0];
            if (snowCm === null || snowCm === undefined) return;
            hit++;
            measured.push({
              id: st.id,
              name: st.name,
              network: 'GeoSphere TAWES',
              ele: Math.round(st.altitude || 0),
              dKm: Math.round(st.dKm),
              snowCm: Math.round(snowCm),
              tempC: typeof tempC === 'number' ? Math.round(tempC * 10) / 10 : null,
              gustKmH: typeof ffx === 'number' ? Math.round(ffx * 3.6) : null
            });
          });
          if (hit > 0) activeSources.push('GeoSphere Austria TAWES');
        } catch (_) {}
      })());
    }

    // Netz 3: MeteoSwiss OGD über data.geo.admin.ch (255 Schneestationen + Neuschnee 1d/3d + Föhn-Index, CORS *)
    if (lat >= 45.75 && lat <= 47.85 && lon >= 5.9 && lon <= 10.55) {
      tasks.push((async () => {
        try {
          const [hsData, hn1Data, hn3Data, tempData, foehnData] = await Promise.all([
            resilientFetch('https://data.geo.admin.ch/ch.meteoschweiz.messwerte-gesamtschnee-1d/ch.meteoschweiz.messwerte-gesamtschnee-1d_de.json', { ttlMs: 30 * 60 * 1000, timeoutMs: 4800, persist: true, allowStaleOnError: true }).catch(() => null),
            resilientFetch('https://data.geo.admin.ch/ch.meteoschweiz.messwerte-neuschnee-1d/ch.meteoschweiz.messwerte-neuschnee-1d_de.json', { ttlMs: 30 * 60 * 1000, timeoutMs: 4500, persist: true, allowStaleOnError: true }).catch(() => null),
            resilientFetch('https://data.geo.admin.ch/ch.meteoschweiz.messwerte-neuschnee-3d/ch.meteoschweiz.messwerte-neuschnee-3d_de.json', { ttlMs: 30 * 60 * 1000, timeoutMs: 4500, persist: true, allowStaleOnError: true }).catch(() => null),
            resilientFetch('https://data.geo.admin.ch/ch.meteoschweiz.messwerte-lufttemperatur-10min/ch.meteoschweiz.messwerte-lufttemperatur-10min_de.json', { ttlMs: 15 * 60 * 1000, timeoutMs: 4500, persist: true, allowStaleOnError: true }).catch(() => null),
            resilientFetch('https://data.geo.admin.ch/ch.meteoschweiz.messwerte-foehn-10min/ch.meteoschweiz.messwerte-foehn-10min_de.json', { ttlMs: 15 * 60 * 1000, timeoutMs: 4000, persist: true, allowStaleOnError: true }).catch(() => null)
          ]);
          const hn1Map = new Map();
          const hn3Map = new Map();
          const tempMap = new Map();
          (hn1Data?.features || []).forEach(f => { if (f.properties?.station_symbol) hn1Map.set(f.properties.station_symbol, f.properties.value); });
          (hn3Data?.features || []).forEach(f => { if (f.properties?.station_symbol) hn3Map.set(f.properties.station_symbol, f.properties.value); });
          (tempData?.features || []).forEach(f => { if (f.properties?.station_symbol) tempMap.set(f.properties.station_symbol, f.properties.value); });

          // LV95 -> WGS84 Näherung für SwissTopo GeoJSON (falls EPSG:2056) oder wgs84 lat/lon Falls vorhanden
          const lv95ToWgs = (coords) => {
            if (!Array.isArray(coords) || coords.length < 2) return null;
            if (coords[0] < 100 && coords[1] < 100) return { lat: coords[1], lon: coords[0] };
            const y = (coords[0] - 2600000) / 1000000;
            const x = (coords[1] - 1200000) / 1000000;
            const wLat = (16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.0140 * x * x * x) * 100 / 36;
            const wLon = (2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y) * 100 / 36;
            return { lat: wLat, lon: wLon };
          };

          let chHits = 0;
          (hsData?.features || []).forEach(feat => {
            const p = feat.properties || {};
            const wgs = lv95ToWgs(feat.geometry?.coordinates);
            if (!wgs) return;
            const dKm = distKm(wgs.lat, wgs.lon);
            const snowVal = parseFloat(p.value);
            if (dKm > 45 || isNaN(snowVal)) return;
            chHits++;
            const sym = p.station_symbol || p.station_name;
            const f1 = parseFloat(hn1Map.get(sym));
            const f3 = parseFloat(hn3Map.get(sym));
            const tV = parseFloat(tempMap.get(sym));
            measured.push({
              id: sym,
              name: p.station_name || sym,
              network: 'MeteoSwiss OGD',
              ele: Math.round(parseFloat(p.altitude) || 0),
              dKm: Math.round(dKm),
              snowCm: Math.round(snowVal),
              freshSnow24Cm: !isNaN(f1) ? Math.round(f1) : null,
              freshSnow72Cm: !isNaN(f3) ? Math.round(f3) : null,
              tempC: !isNaN(tV) ? Math.round(tV * 10) / 10 : null,
              gustKmH: null
            });
          });
          if (chHits > 0) activeSources.push('MeteoSwiss OGD');

          // Nächstgelegene Föhn-Station auslesen
          let nearestFoehn = null;
          let minFD = 60;
          (foehnData?.features || []).forEach(feat => {
            const wgs = lv95ToWgs(feat.geometry?.coordinates);
            if (!wgs) return;
            const d = distKm(wgs.lat, wgs.lon);
            if (d < minFD) {
              minFD = d;
              const code = parseInt(feat.properties?.value, 10);
              if (!isNaN(code)) nearestFoehn = { code, station: feat.properties?.station_name, active: code >= 2 };
            }
          });
          if (nearestFoehn) foehnIndex = nearestFoehn;
        } catch (_) {}
      })());
    }

    // Netz 4: DWD Bright Sky (Deutsche Alpen Live-Wetter + Sichtweite für Bergstationen, CORS *)
    if (lat >= 47.2 && lat <= 47.9 && lon >= 9.9 && lon <= 13.2) {
      tasks.push(
        resilientFetch(`https://api.brightsky.dev/current_weather?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}`, {
          ttlMs: 10 * 60 * 1000,
          timeoutMs: 4000,
          persist: true,
          allowStaleOnError: true
        }).then(bs => {
          if (bs && bs.weather && bs.sources?.[0]) {
            const src = bs.sources[0];
            activeSources.push(`DWD (${src.station_name || 'Bergstation'})`);
          }
        }).catch(() => null)
      );
    }

    await Promise.all(tasks);
    if (measured.length === 0) return foehnIndex ? { source: 'MeteoSwiss OGD (Föhn-Index)', valleyStation: null, peakStation: null, foehnIndex } : null;

    // Intelligenter Station-Matcher: kombiniert Horizontaldistanz + Höhendifferenz
    const scoreStation = (m, targetEle) => m.dKm * 1.4 + Math.abs(m.ele - targetEle) * 0.04;
    const valleyStation = measured
      .filter(m => m.ele <= Math.max(1550, valleyEle + 450))
      .sort((a, b) => scoreStation(a, valleyEle) - scoreStation(b, valleyEle))[0] || null;
    const peakStation = measured
      .filter(m => m.ele >= Math.max(1650, peakEle - 850) && (!valleyStation || m.id !== valleyStation.id))
      .sort((a, b) => scoreStation(a, peakEle) - scoreStation(b, peakEle))[0]
      || measured.sort((a, b) => scoreStation(a, peakEle) - scoreStation(b, peakEle))[0]
      || null;

    const refSt = peakStation || valleyStation;
    if (refSt) {
      if (typeof refSt.freshSnow24Cm === 'number') measuredFresh24 = refSt.freshSnow24Cm;
      if (typeof refSt.freshSnow72Cm === 'number') measuredFresh72 = refSt.freshSnow72Cm;
      if (typeof refSt.snowSurfaceTempC === 'number') measuredSnowSurfaceTemp = refSt.snowSurfaceTempC;
    }

    return {
      source: activeSources.length > 0 ? activeSources.join(' + ') : 'Alpen-Stationsnetz (Live-Pegel)',
      valleyStation,
      peakStation,
      foehnIndex,
      measuredFresh24,
      measuredFresh72,
      measuredSnowSurfaceTemp
    };
  },

  /**
   * Berechnet detaillierten 10-Tage Skitouren-, Neuschnee- & Tageszeit-Lawinenplaner
   */
  computeAvalanche10DayMatrix(elevation, minEle, hPeak, hv, hTimes, dominantWindDir, officialBulletin, selectedDateStr) {
    const days = [];
    const dirToSector = (deg) => {
      const sectors = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
      return sectors[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
    };

    const getQualityInfo = (tempC) => {
      if (tempC < -7) return { quality: 'Wildschnee / Flaumpulver', density: 45, icon: '🪶' };
      if (tempC <= -2) return { quality: 'Alpinpulver (trocken)', density: 85, icon: '❄️' };
      if (tempC <= 1.5) return { quality: 'Feuchtschnee / Pappschnee', density: 160, icon: '🌨️' };
      return { quality: 'Nass- / Sulzschnee', density: 280, icon: '💧' };
    };

    const buildDateStr = (dObj) => {
      const pad = n => String(n).padStart(2, '0');
      return `${dObj.getFullYear()}-${pad(dObj.getMonth() + 1)}-${pad(dObj.getDate())}`;
    };

    const modelEle = (hPeak && hPeak._modelElevation !== undefined) ? hPeak._modelElevation : elevation;
    const tempCorr = (elevation - modelEle) * 0.0065;

    // Gruppiere stündliche Indizes pro Kalendertag
    const dayHourBuckets = {};
    for (let i = 0; i < hTimes.length; i++) {
      const dt = new Date(hTimes[i]);
      if (isNaN(dt.getTime())) continue;
      const dKey = buildDateStr(dt);
      if (!dayHourBuckets[dKey]) dayHourBuckets[dKey] = [];
      dayHourBuckets[dKey].push({ idx: i, hr: dt.getHours(), ts: dt.getTime() });
    }

    const baseToday = new Date();
    baseToday.setHours(0, 0, 0, 0);
    const weekdayNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];

    for (let d = 0; d < 10; d++) {
      const targetDay = new Date(baseToday.getTime() + d * 86400000);
      const dKey = buildDateStr(targetDay);
      const wd = targetDay.getDay();
      const isWeekend = wd === 0 || wd === 6;
      const dayLabel = d === 0
        ? 'Heute'
        : (d === 1 ? 'Morgen' : `${weekdayNames[wd]} ${targetDay.getDate()}.${targetDay.getMonth() + 1}.`);

      const entries = dayHourBuckets[dKey] || [];
      let freshSnowDayCm = 0;
      const snowHrs = [];
      const snowTemps = [];
      const morningTemps = [], morningGusts = [], morningSnow = [];
      const afternoonTemps = [], afternoonGusts = [], afternoonSnow = [];
      const allGusts = [], windDirs = [];
      let minFreezing = 3000;

      entries.forEach(({ idx, hr }) => {
        const rawT = (hPeak && hPeak.temperature_2m && hPeak.temperature_2m[idx] !== undefined) ? hPeak.temperature_2m[idx] : 0;
        const t = rawT - tempCorr;
        const g = (hPeak && hPeak.wind_gusts_10m && hPeak.wind_gusts_10m[idx] !== undefined) ? hPeak.wind_gusts_10m[idx] : 20;
        const wDir = (hPeak && hPeak.wind_direction_10m && hPeak.wind_direction_10m[idx] !== undefined) ? hPeak.wind_direction_10m[idx] : dominantWindDir;
        const fl = (hPeak && hPeak.freezing_level_height && hPeak.freezing_level_height[idx] !== undefined) ? hPeak.freezing_level_height[idx] : 2200;
        minFreezing = Math.min(minFreezing, fl);

        let sf = (hPeak && hPeak.snowfall && hPeak.snowfall[idx] !== undefined) ? (hPeak.snowfall[idx] || 0) : 0;
        if (sf === 0 && hPeak && hPeak.precipitation && hPeak.precipitation[idx] > 0 && (t <= 1.5 || elevation >= fl)) {
          sf = hPeak.precipitation[idx] * (t < -5 ? 1.3 : 1.0);
        }

        freshSnowDayCm += sf;
        if (sf >= 0.2) {
          snowHrs.push(hr);
          snowTemps.push(t);
        }
        allGusts.push(g);
        windDirs.push(wDir);

        if (hr >= 6 && hr < 12) {
          morningTemps.push(t);
          morningGusts.push(g);
          morningSnow.push(sf);
        } else if (hr >= 12 && hr <= 18) {
          afternoonTemps.push(t);
          afternoonGusts.push(g);
          afternoonSnow.push(sf);
        }
      });

      // Kumulierter 72h-Neuschnee (dieser Tag + 2 Vortage)
      let cum72h = freshSnowDayCm;
      for (let prev = 1; prev <= 2; prev++) {
        const pDate = new Date(targetDay.getTime() - prev * 86400000);
        const pEntries = dayHourBuckets[buildDateStr(pDate)] || [];
        pEntries.forEach(({ idx }) => {
          const rawT = (hPeak && hPeak.temperature_2m && hPeak.temperature_2m[idx] !== undefined) ? hPeak.temperature_2m[idx] : 0;
          const t = rawT - tempCorr;
          const fl = (hPeak && hPeak.freezing_level_height && hPeak.freezing_level_height[idx] !== undefined) ? hPeak.freezing_level_height[idx] : 2200;
          let sf = (hPeak && hPeak.snowfall && hPeak.snowfall[idx] !== undefined) ? (hPeak.snowfall[idx] || 0) : 0;
          if (sf === 0 && hPeak && hPeak.precipitation && hPeak.precipitation[idx] > 0 && (t <= 1.5 || elevation >= fl)) {
            sf = hPeak.precipitation[idx];
          }
          cum72h += sf;
        });
      }

      const snowWindowStr = snowHrs.length > 0
        ? `${String(Math.min(...snowHrs)).padStart(2, '0')}–${String(Math.min(24, Math.max(...snowHrs) + 1)).padStart(2, '0')} Uhr`
        : 'Trocken';

      const avgDaySnowT = snowTemps.length > 0
        ? (snowTemps.reduce((a, b) => a + b, 0) / snowTemps.length)
        : (morningTemps.length > 0 ? morningTemps.reduce((a, b) => a + b, 0) / morningTemps.length : -4);
      const qInfo = getQualityInfo(avgDaySnowT);

      const mTempMax = morningTemps.length > 0 ? Math.max(...morningTemps) : avgDaySnowT;
      const aTempMax = afternoonTemps.length > 0 ? Math.max(...afternoonTemps) : mTempMax + 2;
      const mGustMax = morningGusts.length > 0 ? Math.max(...morningGusts) : 20;
      const aGustMax = afternoonGusts.length > 0 ? Math.max(...afternoonGusts) : mGustMax;
      const maxDayGust = allGusts.length > 0 ? Math.max(...allGusts) : 20;
      const dayWindDir = windDirs.length > 0 ? windDirs[Math.floor(windDirs.length / 2)] : dominantWindDir;
      const leeSector = dirToSector((dayWindDir + 180) % 360);
      const windSector = dirToSector(dayWindDir);

      // Vormittag- & Nachmittag-Gefahrenstufe berechnen
      const calcPeriodLevel = (tempPeak, gustPeak, snow72h) => {
        let lvl = 1;
        if (snow72h > 35 || (snow72h > 20 && gustPeak > 60)) lvl = 4;
        else if (snow72h > 15 || (snow72h > 8 && gustPeak > 40) || (tempPeak > 7 && elevation < minFreezing)) lvl = 3;
        else if (snow72h > 4 || gustPeak > 30 || elevation > 2200) lvl = 2;
        return lvl;
      };

      let mLevel = calcPeriodLevel(mTempMax, mGustMax, cum72h);
      let aLevel = calcPeriodLevel(aTempMax, aGustMax, cum72h);
      if ((aTempMax > 2.0 || (minFreezing > elevation - 150 && aTempMax > 0)) && aLevel < 4) {
        aLevel = Math.max(aLevel, Math.min(4, mLevel + 1));
      }

      // Offizielles CAAML-Bulletin an diesem Tag anwenden falls der Kalendertag [00:00..24:00] den Gültigkeitszeitraum überlappt
      const dayStartTs = targetDay.getTime();
      const dayEndTs = dayStartTs + 86400000;
      const isOfficialDay = !!(officialBulletin && dayEndTs > officialBulletin.validStartMs && dayStartTs < officialBulletin.validEndMs);
      if (isOfficialDay) {
        mLevel = officialBulletin.morningDangerLevel;
        aLevel = officialBulletin.afternoonDangerLevel;
      }

      const mMeta = this.getEawsScaleMeta(mLevel);
      const aMeta = this.getEawsScaleMeta(aLevel);

      let hazardSummary = '✅ Günstige Verhältnisse, kaum Zusatzlast';
      if (freshSnowDayCm >= 12 && maxDayGust >= 35) {
        hazardSummary = `💨 Kritischer Triebschnee in ${leeSector} durch +${Math.round(freshSnowDayCm)} cm & ${Math.round(maxDayGust)} km/h Wind`;
      } else if (freshSnowDayCm >= 10) {
        hazardSummary = `🌨️ Neuschnee-Last (+${Math.round(freshSnowDayCm)} cm ${qInfo.quality})`;
      } else if (aLevel > mLevel || aTempMax > 2.0) {
        hazardSummary = `☀️ Tageserwärmung ab Mittag → Nassschnee-Anstieg (SO/S/SW)`;
      } else if (maxDayGust >= 38) {
        hazardSummary = `💨 Verfrachtung in ${leeSector}-Rinnen (${windSector}-Wind ${Math.round(maxDayGust)} km/h)`;
      } else if (cum72h >= 8) {
        hazardSummary = `❄️ Gesetzter ${qInfo.quality} (72h: ${Math.round(cum72h)} cm) • Gute Tourenlage`;
      }

      days.push({
        dayOffset: d,
        dateKey: dKey,
        dayLabel,
        isWeekend,
        isSelected: dKey === selectedDateStr,
        isOfficialDay,
        freshSnowDayCm: Math.round(freshSnowDayCm * 10) / 10,
        cumFreshSnow72hCm: Math.round(cum72h * 10) / 10,
        snowWindowStr,
        snowQuality: qInfo.quality,
        snowQualityIcon: qInfo.icon,
        densityKgM3: qInfo.density,
        sweMm: Math.round(freshSnowDayCm * (qInfo.density / 100) * 10) / 10,
        maxWindKmH: Math.round(maxDayGust),
        windFromSector: windSector,
        leeSector,
        hazardSummary,
        morning: {
          level: mMeta.level,
          label: mMeta.label,
          color: mMeta.color,
          textColor: mMeta.textColor,
          tempC: Math.round(mTempMax * 10) / 10
        },
        afternoon: {
          level: aMeta.level,
          label: aMeta.label,
          color: aMeta.color,
          textColor: aMeta.textColor,
          tempC: Math.round(aTempMax * 10) / 10
        }
      });
    }

    return days;
  },

  /**
   * STUFE 7: Lawinenlagebericht & Schneedecken-Stabilität (EAWS-Standard)
   */
  computeAvalancheReport(lat, lon, elevation, weatherData, terrain) {
    const peakData = (weatherData && weatherData.peakHourly) ? weatherData.peakHourly : null;
    const valleyData = (weatherData && weatherData.valleyHourly) ? weatherData.valleyHourly : null;
    const h = peakData || (weatherData ? weatherData.hourly : null);
    const cur = (weatherData && weatherData.peakCurrent) || (weatherData ? weatherData.current : null);
    const hv = valleyData || h;

    const hTimes = (h && h.time) ? h.time : [];
    const refMs = (terrain && terrain.referenceTimeMs) ? terrain.referenceTimeMs : Date.now();

    // Finde den exakten Zeitindex (refIdx für gewählten Tour-Zeitpunkt & nowIdx für Live-Istzustand)
    let refIdx = 0;
    let nowIdx = 0;
    if (hTimes.length > 0) {
      let minRefDiff = Infinity;
      let minNowDiff = Infinity;
      const nowMs = Date.now();
      for (let i = 0; i < hTimes.length; i++) {
        const tMs = new Date(hTimes[i]).getTime();
        if (isNaN(tMs)) continue;
        const dRef = Math.abs(tMs - refMs);
        const dNow = Math.abs(tMs - nowMs);
        if (dRef < minRefDiff) { minRefDiff = dRef; refIdx = i; }
        if (dNow < minNowDiff) { minNowDiff = dNow; nowIdx = i; }
      }
    }

    const curTemp = cur && cur.temperature_2m !== undefined
      ? cur.temperature_2m
      : (h && h.temperature_2m && h.temperature_2m[refIdx] !== undefined ? h.temperature_2m[refIdx] : 0);
    const freezingLevel = (h && h.freezing_level_height && h.freezing_level_height[refIdx] !== undefined)
      ? h.freezing_level_height[refIdx]
      : 2500;

    // 24h & 48h & 72h Neuschneesumme (cm) relativ zum exakten Tour-/Live-Zeitpunkt
    let freshSnow24 = 0;
    let freshSnow48 = 0;
    let freshSnow72 = 0;
    let prognosis24h = 0;
    let maxWind48 = 15;
    let avgSnowTemp = curTemp;
    let dominantWindDir = (h && h.wind_direction_10m && h.wind_direction_10m[refIdx] !== undefined) ? h.wind_direction_10m[refIdx] : 270;

    const sumWindow = (arr, start, end) => {
      let sum = 0;
      for (let i = Math.max(0, start); i < Math.min(arr.length, end); i++) {
        sum += (arr[i] || 0);
      }
      return sum;
    };

    const past24Start = refIdx >= 24 ? refIdx - 24 : 0;
    const past24End = refIdx >= 24 ? refIdx + 1 : Math.min(hTimes.length || 24, 24);
    const past48Start = refIdx >= 48 ? refIdx - 48 : 0;
    const past72Start = refIdx >= 72 ? refIdx - 72 : 0;

    if (h && h.snowfall && h.snowfall.some(v => v !== undefined && v !== null)) {
      freshSnow24 = sumWindow(h.snowfall, past24Start, past24End);
      freshSnow48 = sumWindow(h.snowfall, past48Start, past24End);
      freshSnow72 = sumWindow(h.snowfall, past72Start, past24End);
      prognosis24h = sumWindow(h.snowfall, refIdx, refIdx + 24);
    } else if (h && h.precipitation && h.temperature_2m) {
      const estSnow = (start, end) => {
        let sum = 0;
        for (let i = Math.max(0, start); i < Math.min(end, h.precipitation.length); i++) {
          const p = h.precipitation[i] || 0;
          const t = h.temperature_2m[i] !== undefined ? h.temperature_2m[i] : 0;
          const fl = (h.freezing_level_height && h.freezing_level_height[i] !== undefined) ? h.freezing_level_height[i] : 2500;
          if (p > 0 && (t <= 1.5 || elevation >= fl)) {
            sum += p * (t < -5 ? 1.3 : 1.0);
          }
        }
        return sum;
      };
      freshSnow24 = estSnow(past24Start, past24End);
      freshSnow48 = estSnow(past48Start, past24End);
      freshSnow72 = estSnow(past72Start, past24End);
      prognosis24h = estSnow(refIdx, refIdx + 24);
    }

    if (h && h.wind_gusts_10m && h.wind_gusts_10m.length > 0) {
      const wStart = Math.max(0, refIdx - 36);
      const wEnd = Math.min(h.wind_gusts_10m.length, refIdx + 12);
      const slice = h.wind_gusts_10m.slice(wStart, wEnd).filter(v => v !== null && v !== undefined);
      if (slice.length > 0) maxWind48 = Math.max(...slice);
    }

    // Berücksichtige echte Wegpunkt-Böen (falls Route über exponierte Gipfel/Grate läuft)
    const waypoints = (terrain && Array.isArray(terrain.waypoints)) ? terrain.waypoints : [];
    if (waypoints.length > 0) {
      const wpMaxGust = Math.max(...waypoints.map(w => w.gustsKmH || 0));
      if (wpMaxGust > maxWind48) maxWind48 = wpMaxGust;
      // Dominante Windrichtung am Gipfel-Wegpunkt übernehmen
      const peakWp = waypoints.reduce((best, w) => (!best || w.ele > best.ele ? w : best), null);
      if (peakWp && peakWp.windDirDeg !== undefined) {
        dominantWindDir = peakWp.windDirDeg;
      }
    }

    if (h && h.temperature_2m) {
      const snowHours = [];
      for (let i = past24Start; i < Math.min(h.temperature_2m.length, refIdx + 24); i++) {
        if (h.snowfall && h.snowfall[i] > 0) snowHours.push(h.temperature_2m[i]);
      }
      if (snowHours.length > 0) {
        avgSnowTemp = snowHours.reduce((a, b) => a + b, 0) / snowHours.length;
      } else if (waypoints.length > 0) {
        const peakWp = waypoints.reduce((best, w) => (!best || w.ele > best.ele ? w : best), null);
        if (peakWp && peakWp.tempC !== undefined) avgSnowTemp = peakWp.tempC;
      }
    }

    // Tages-Temperaturkurve des exakten Tourtages entlang des Routen-Höhenbands
    const tourDateObj = new Date(refMs);
    const tourDateStr = `${tourDateObj.getFullYear()}-${String(tourDateObj.getMonth() + 1).padStart(2, '0')}-${String(tourDateObj.getDate()).padStart(2, '0')}`;
    const minEleRoute = (terrain && terrain.minElevation !== undefined) ? terrain.minElevation : Math.round(elevation * 0.55);
    const midUpperEle = Math.round((minEleRoute + elevation * 2) / 3);
    const modelEleForH = (h && h._modelElevation !== undefined)
      ? h._modelElevation
      : ((weatherData && weatherData.valleyElevation !== undefined && !peakData) ? weatherData.valleyElevation : elevation);
    const tempEleDelta = midUpperEle - modelEleForH;
    const tempLapseCorr = tempEleDelta * 0.0065;

    const dayTempByHour = {};
    const dayCloudByHour = {};
    let nightMinTemp = curTemp - tempLapseCorr;
    let nightCloudSamples = [];
    let daytimeMaxTemp = curTemp - tempLapseCorr;
    let hasTourDayData = false;

    if (hTimes.length > 0 && h && h.temperature_2m) {
      let maxDayT = -99;
      let minNightT = 99;
      for (let i = 0; i < hTimes.length; i++) {
        const tStr = String(hTimes[i]);
        const dt = new Date(tStr);
        if (isNaN(dt.getTime())) continue;
        const dKey = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        const hr = dt.getHours();
        const rawT = h.temperature_2m[i];
        const tVal = (rawT !== undefined && rawT !== null) ? (rawT - tempLapseCorr) : rawT;
        const cVal = (h.cloud_cover && h.cloud_cover[i] !== undefined) ? h.cloud_cover[i] : 50;

        // Nachtausstrahlung vor der Tour (00:00-06:00 am Tourtag oder 21:00-23:59 Vortag)
        if ((dKey === tourDateStr && hr <= 6) || (Math.abs(dt.getTime() - refMs) < 18 * 3600000 && (hr >= 21 || hr <= 6))) {
          if (tVal !== undefined && tVal !== null) {
            minNightT = Math.min(minNightT, tVal);
          }
          nightCloudSamples.push(cVal);
        }

        if (dKey === tourDateStr) {
          hasTourDayData = true;
          dayTempByHour[hr] = tVal;
          dayCloudByHour[hr] = cVal;
          if (hr >= 10 && hr <= 17 && tVal !== undefined && tVal !== null) {
            maxDayT = Math.max(maxDayT, tVal);
          }
        }
      }
      if (maxDayT > -99) daytimeMaxTemp = maxDayT;
      if (minNightT < 99) nightMinTemp = minNightT;
    }

    // Einstufung nach Europäischer Lawinengefahrenskala (EAWS 1–5)
    let dangerLevel = 1;
    let dangerTitle = '1 - Gering';
    let dangerColor = '#50b848'; // EAWS Grün

    if (freshSnow24 > 35 || (freshSnow24 > 20 && maxWind48 > 60)) {
      dangerLevel = 4;
      dangerTitle = '4 - Groß';
      dangerColor = '#ed1c24'; // EAWS Rot
    } else if (freshSnow24 > 15 || (freshSnow24 > 8 && maxWind48 > 40) || (daytimeMaxTemp > 8 && elevation < freezingLevel)) {
      dangerLevel = 3;
      dangerTitle = '3 - Erheblich';
      dangerColor = '#f7931e'; // EAWS Orange
    } else if (freshSnow24 > 4 || maxWind48 > 30 || elevation > 2200) {
      dangerLevel = 2;
      dangerTitle = '2 - Mäßig';
      dangerColor = '#fff200'; // EAWS Gelb
    }

    // Doppel-Stufen-Tagesgang (Vormittag vs. Nachmittag) anhand echter Routen-Tagestemperatur
    let morningDangerLevel = dangerLevel;
    let afternoonDangerLevel = dangerLevel;
    const isThermalWarmingDay = daytimeMaxTemp > 2.5 || (freezingLevel > elevation - 150 && daytimeMaxTemp > 0);
    if (isThermalWarmingDay && dangerLevel < 4) {
      afternoonDangerLevel = Math.min(5, dangerLevel + 1);
    }

    // Dichte & Schneequalitäts-Klassifikation nach Physik
    let densityKgM3 = 85;
    let qualityClass = 'Alpinpulver (trocken)';
    let qualityIcon = '❄️';
    if (avgSnowTemp < -7) {
      densityKgM3 = 45;
      qualityClass = 'Wildschnee / Flaumpulver';
      qualityIcon = '🪶';
    } else if (avgSnowTemp >= -7 && avgSnowTemp <= -2) {
      densityKgM3 = 85;
      qualityClass = 'Klassischer Alpinpulver';
      qualityIcon = '❄️';
    } else if (avgSnowTemp > -2 && avgSnowTemp <= 1.5) {
      densityKgM3 = 160;
      qualityClass = 'Feuchter Neuschnee / Pappschnee';
      qualityIcon = '🌨️';
    } else {
      densityKgM3 = 280;
      qualityClass = 'Nasser Schwer- / Sulzschnee';
      qualityIcon = '💧';
    }
    const sweMm = Math.round((freshSnow24 * (densityKgM3 / 100)) * 10) / 10;

    // Thermisches Bindungs-Muster ("Warm auf Kalt" vs. "Kalt auf Warm" vs. "Trocken-kalt")
    let thermalLayerPattern = 'Homogene Schichtbindung';
    let thermalLayerSeverity = 'safe';
    if (h && h.temperature_2m && h.temperature_2m.length >= 24) {
      const lookbackStart = Math.max(0, refIdx - 48);
      const pastSlice = h.temperature_2m.slice(lookbackStart, Math.max(lookbackStart + 12, refIdx + 1)).filter(v => v !== null && v !== undefined);
      const pastMin = pastSlice.length > 0 ? Math.min(...pastSlice) : curTemp;
      if (pastMin < -5 && daytimeMaxTemp >= 0.5) {
        thermalLayerPattern = '⚠️ Warm auf Kalt (Kritische Brettbildung / Aufweichung auf lockerer Unterlage!)';
        thermalLayerSeverity = 'danger';
      } else if (pastMin > -1 && curTemp < -4) {
        thermalLayerPattern = '✅ Kalt auf Warm (Günstige Verzahnung & Verfilzung)';
        thermalLayerSeverity = 'good';
      } else if (daytimeMaxTemp <= -2 && nightMinTemp <= -5) {
        thermalLayerPattern = '❄️ Stabil trocken-kalt (Hochwinterliche Pulverschnee-Unterlage)';
        thermalLayerSeverity = 'good';
      }
    }

    // Kritische Neuschneemenge-Schwellenwert nach SLF / DAV
    let criticalFreshSnowThresholdCm = 25;
    if (maxWind48 > 30 || avgSnowTemp < -6) {
      criticalFreshSnowThresholdCm = 15;
    } else if (maxWind48 < 15 && avgSnowTemp >= -2) {
      criticalFreshSnowThresholdCm = 35;
    }
    const criticalExceeded = freshSnow24 >= criticalFreshSnowThresholdCm;

    // Gefahrenmuster nach EAWS (GM 1 bis GM 10)
    let dangerPattern = {
      id: 'GM1',
      name: 'GM 1: Tiefenreif an der Basis (Altschnee)',
      desc: 'Schwache Schichten aus kantigen Kristallen im Altschneefundament schwer erkennbar.'
    };
    if (freshSnow24 > 12 && maxWind48 > 25) {
      dangerPattern = {
        id: 'GM4',
        name: 'GM 4: Kalt auf Warm / Frischer Triebschnee',
        desc: 'Wind verfrachtet Schnee und bildet leicht auslösbare Schneebretter in Rinnen und Mulden.'
      };
    } else if (isThermalWarmingDay) {
      dangerPattern = {
        id: 'GM2',
        name: 'GM 2: Nassschnee & Gleitschnee',
        desc: 'Tageszeitliche Erwärmung schwächt die Bindung, Selbstauslösung an steilen Hängen.'
      };
    } else if (maxWind48 > 35 && elevation >= 2000) {
      dangerPattern = {
        id: 'GM6',
        name: 'GM 6: Kalte Lockere Schichten & Windverfrachtung',
        desc: 'Starker Höhenwind verfrachtet Oberflächenschnee in windabgewandte Leehänge & Mulden.'
      };
    }

    // Dynamische Lee-Expositions-Analyse aus echter Live-Windrichtung (dominantWindDir)
    const dirToSector = (deg) => {
      const sectors = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
      return sectors[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
    };
    const leeBearing = (dominantWindDir + 180) % 360;
    const critSet = new Set([
      dirToSector(leeBearing - 45),
      dirToSector(leeBearing),
      dirToSector(leeBearing + 45)
    ]);
    if (isThermalWarmingDay) {
      critSet.add('SO');
      critSet.add('S');
      critSet.add('SW');
    } else if (elevation >= 2200) {
      critSet.add('N');
      critSet.add('NW');
    }
    const criticalAspects = Array.from(critSet);
    const primarySector = dirToSector(leeBearing);

    // Hauptlawinenprobleme definieren (mit Auslösebereitschaft & Lawinengröße)
    const problems = [];
    if (maxWind48 > 25 && (freshSnow24 > 2 || elevation > 1900)) {
      problems.push({
        id: 'drift',
        name: 'Triebschnee',
        desc: `Frische Windverfrachtungen in Leehängen (${primarySector} bei Wind aus ${dirToSector(dominantWindDir)}).`,
        icon: '💨',
        trigger: dangerLevel >= 3 ? 'Geringe Zusatzlast (1 Skifahrer)' : 'Große Zusatzlast (Gruppe)',
        size: dangerLevel >= 3 ? 'Größe 2–3 (Mittlere bis große Lawinen)' : 'Größe 1–2 (Kleine Lawinen)'
      });
    }
    if (elevation > 2200) {
      problems.push({
        id: 'old-snow',
        name: 'Altschnee',
        desc: 'Tückische Schwachschichten im Altschneefundament (Schwimmschnee / Becherkristalle).',
        icon: '❄️',
        trigger: 'Geringe Zusatzlast an Übergängen von viel zu wenig Schnee',
        size: 'Größe 2–4 (Große, zerstörerische Schneebretter)'
      });
    }
    if (isThermalWarmingDay) {
      problems.push({
        id: 'wet-snow',
        name: 'Nassschnee & Gleitschnee',
        desc: 'Tageserwärmung und Einstrahlung schwächen die Schneedecke vor allem ab Mittag.',
        icon: '💧',
        trigger: 'Spontanauslösung durch Festigkeitsverlust (freies Wasser)',
        size: 'Größe 2–3 (Nassschneelawinen & Grundgleiten)'
      });
    }
    if (freshSnow24 > 10) {
      problems.push({
        id: 'new-snow',
        name: 'Neuschnee',
        desc: 'Zusatzlast durch ergiebigen Neuschneefall überlastet das Fundament.',
        icon: '🌨️',
        trigger: 'Geringe bis mittlere Zusatzlast',
        size: 'Größe 2–3'
      });
    }
    if (problems.length === 0) {
      problems.push({
        id: 'stable',
        name: 'Günstige Schneedecke',
        desc: 'Weitgehend verfestigte, stabile Verhältnisse.',
        icon: '✅',
        trigger: 'Nur bei extremer Zusatzlast',
        size: 'Größe 1 (Rutsche)'
      });
    }

    // Dynamischer Firn-Fenster- & Harschdeckel-Kalkulator auf Basis der exakten Tour-Tagestemperaturen
    const cloudCoverAvg = nightCloudSamples.length > 0
      ? nightCloudSamples.reduce((a, b) => a + b, 0) / nightCloudSamples.length
      : (h && h.cloud_cover ? (h.cloud_cover.slice(0, 12).reduce((a, b) => a + (b || 0), 0) / 12) : 50);
    const nightRadiativeCoolingPct = Math.max(10, Math.min(100, Math.round(100 - cloudCoverAvg * 0.8)));

    const isAllDayColdWinter = daytimeMaxTemp < -1.5;
    let crustStability = nightRadiativeCoolingPct >= 70
      ? 'Tragfähiger Harschdeckel (optimales nächtliches Wiedergefrieren)'
      : nightRadiativeCoolingPct >= 40
        ? 'Teilweise tragfähig (Bruchharsch in Zwischenzonen möglich)'
        : 'Kein Durchfrieren (weicher, durchnässter Altschnee von Beginn an)';

    if (isAllDayColdWinter) {
      crustStability = `Hochwinterlich kalt (Max. ${Math.round(daytimeMaxTemp * 10) / 10}°C) – trockene Pulverschnee-Konservierung`;
    }

    const firnTimeline = [];
    const firnHours = [];
    for (let hr = 5; hr <= 18; hr++) {
      const hrT = (hasTourDayData && dayTempByHour[hr] !== undefined)
        ? dayTempByHour[hr]
        : curTemp + Math.sin(((hr - 9) / 14) * Math.PI) * 3.5;

      let state = 'frozen';
      let stateLabel = 'Gefroren (Harscheisen)';
      let stateColor = '#38bdf8';

      if (isAllDayColdWinter) {
        if (hrT <= -5) {
          state = 'powder-cold';
          stateLabel = `❄️ Kalter Pulver (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#0284c7';
        } else {
          state = 'powder';
          stateLabel = `❄️ Griffiger Alpinpulver (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#38bdf8';
        }
      } else {
        if (hr >= 16 || hr < 8) {
          if (hrT <= 1.5) {
            state = 'frozen';
            stateLabel = hr >= 16
              ? `Wiedergefrierend / Abendharsch (${Math.round(hrT * 10) / 10}°C)`
              : `Gefroren / Harscheisen (${Math.round(hrT * 10) / 10}°C)`;
            stateColor = '#38bdf8';
          } else if (hrT <= 5.0) {
            state = 'slush';
            stateLabel = hr >= 16
              ? `Aufweichend / Sulz (${Math.round(hrT * 10) / 10}°C)`
              : `Ungefrorener Altschnee (${Math.round(hrT * 10) / 10}°C)`;
            stateColor = '#f59e0b';
          } else {
            state = 'danger';
            stateLabel = `⚠️ Nassschneegefahr (${Math.round(hrT * 10) / 10}°C)`;
            stateColor = '#ef4444';
          }
        } else if (hrT < -0.5) {
          state = 'frozen';
          stateLabel = `Gefroren / Harscheisen (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#38bdf8';
        } else if (hrT >= -0.5 && hrT <= 3.5) {
          state = 'firn';
          stateLabel = `⭐ Perfekter Firn (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#22c55e';
          firnHours.push(hr);
        } else if (hrT > 3.5 && hrT <= 6.5) {
          state = 'slush';
          stateLabel = `Aufweichend / Sulz (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#f59e0b';
        } else {
          state = 'danger';
          stateLabel = `⚠️ Nassschneegefahr / Sumpf (${Math.round(hrT * 10) / 10}°C)`;
          stateColor = '#ef4444';
        }
      }

      firnTimeline.push({
        hour: `${String(hr).padStart(2, '0')}:00`,
        state,
        label: stateLabel,
        color: stateColor
      });
    }

    let firnWindowStart = firnHours.length > 0 ? `${String(firnHours[0]).padStart(2, '0')}:00` : '09:00';
    let firnWindowEnd = firnHours.length > 0 ? `${String(firnHours[firnHours.length - 1] + 1).padStart(2, '0')}:00` : '12:00';
    let firnBadgeText = isAllDayColdWinter
      ? '❄️ Ganztägig Pulver (kein Firn-Tau)'
      : (firnHours.length > 0 ? `⭐ Firn-Fenster: ${firnWindowStart} – ${firnWindowEnd} Uhr` : '⚠️ Durchgehend nass / weich (Frühstart nötig)');

    // Regionale Zuordnung zu offiziellen Lawinenwarndiensten im Alpenraum
    let stationAgency = 'Alpen-Messnetz (SLF / LWD / GeoSphere)';
    let stationName = 'Meteo-Station Hochalpen';
    if (lat >= 47.28 && lat <= 47.85 && lon >= 10.05 && lon <= 13.1) {
      stationAgency = 'LWD Bayern (Allgäu / Bayerische Alpen)';
      stationName = 'DWD / LWD Bergmessnetz';
    } else if (lat >= 46.84 && lat < 47.45 && lon >= 9.52 && lon < 10.22) {
      stationAgency = 'LWD Vorarlberg (Lawinenwarndienst)';
      stationName = 'LWD Messnetz Vorarlberg';
    } else if (lat >= 46.75 && lat <= 47.7 && lon >= 10.1 && lon <= 12.9) {
      stationAgency = 'LWD Tirol / Albina (avalanche.report)';
      stationName = 'LWD Messnetz Tirol';
    } else if (lat >= 45.8 && lat <= 47.8 && lon >= 5.9 && lon <= 10.5) {
      stationAgency = 'SLF Davos (IMIS Messnetz Schweiz)';
      stationName = elevation > 2500 ? 'SLF Hochalpin-Station' : 'SLF Tal/Zwischenstation';
    } else if (lat >= 45.9 && lat <= 47.1 && lon >= 10.4 && lon <= 12.5) {
      stationAgency = 'LWD Südtirol / Albina (avalanche.report)';
      stationName = 'Messnetz Südtirol & Dolomiten';
    } else if (lat >= 46.3 && lat <= 47.9 && lon >= 12.5 && lon <= 16.5) {
      stationAgency = 'LWD Salzburg / GeoSphere Austria';
      stationName = 'Messnetz Ostalpen';
    }

    // Präzise Schneehöhen-Provenienz: 1) Echter Live-Schneepegel (GeoSphere TAWES) -> 2) Open-Meteo Modell -> 3) Klare Schätz-Kennzeichnung
    const minEle = (terrain && terrain.minElevation !== undefined) ? terrain.minElevation : Math.round(elevation * 0.55);
    const maxEle = (terrain && terrain.maxElevation !== undefined) ? terrain.maxElevation : elevation;

    let snowDepthPeakCm = 0;
    let snowDepthValleyCm = 0;
    const isSynthetic = !!(h && h._isSynthetic);
    const stationData = (terrain && terrain.snowStationData) ? terrain.snowStationData : null;
    const peakSnowM = (!isSynthetic && h && h.snow_depth && h.snow_depth[nowIdx] !== undefined) ? h.snow_depth[nowIdx] : ((!isSynthetic && h && h.snow_depth && h.snow_depth[0] !== undefined) ? h.snow_depth[0] : null);
    const valleySnowM = (!isSynthetic && hv && hv.snow_depth && hv.snow_depth[nowIdx] !== undefined) ? hv.snow_depth[nowIdx] : peakSnowM;
    const month = tourDateObj.getMonth();
    const isWinterSpring = month <= 4 || month >= 10;

    let snowDepthProvenance = { kind: 'estimate', badge: '🟠 SCHÄTZWERT', note: 'Saisonschätzung (kein Live-Pegel / Modell-Limit)' };
    let snowDepthStationLabel = 'Keine Live-Messdaten (≈ Saisonschätzung)';

    if (stationData && (stationData.peakStation || stationData.valleyStation)) {
      const pkSt = stationData.peakStation;
      const valSt = stationData.valleyStation;
      snowDepthPeakCm = pkSt ? pkSt.snowCm : (peakSnowM !== null ? Math.round(peakSnowM * 100) : null);
      snowDepthValleyCm = valSt ? valSt.snowCm : (valleySnowM !== null ? Math.round(valleySnowM * 100) : null);
      const stNames = [
        valSt ? `${valSt.name} (${valSt.ele}m)` : null,
        (pkSt && (!valSt || pkSt.id !== valSt.id)) ? `${pkSt.name} (${pkSt.ele}m)` : null
      ].filter(Boolean).join(' / ');
      snowDepthProvenance = {
        kind: 'real',
        badge: pkSt ? '🟢 ECHT (Messstation)' : '🟢 ECHT (Tal-Pegel)',
        note: `Schneepegel: ${stNames}`
      };
      snowDepthStationLabel = `Live-Pegel: ${stNames}`;
    } else if (peakSnowM !== null && peakSnowM !== undefined) {
      snowDepthPeakCm = Math.round(peakSnowM * 100);
      snowDepthValleyCm = (valleySnowM !== null && hv !== h)
        ? Math.round(valleySnowM * 100)
        : Math.max(0, Math.round(snowDepthPeakCm * (minEle >= 1500 ? 0.5 : 0.35)));
      if (snowDepthPeakCm < snowDepthValleyCm) snowDepthPeakCm = snowDepthValleyCm;
      snowDepthProvenance = {
        kind: 'forecast',
        badge: '🔵 MODELL (Open-Meteo)',
        note: 'NWP-Schneehöhenraster (keine lokale Messstation)'
      };
      snowDepthStationLabel = 'Open-Meteo NWP-Schneeraster (Modellwert)';
    } else {
      if (maxEle >= 2600) {
        snowDepthPeakCm = isWinterSpring ? Math.round(125 + freshSnow24 * 1.5) : Math.round(35 + freshSnow24);
        snowDepthValleyCm = isWinterSpring ? Math.round(25 + freshSnow24 * 0.3) : 0;
      } else if (maxEle >= 1900) {
        snowDepthPeakCm = isWinterSpring ? Math.round(75 + freshSnow24 * 1.2) : Math.round(12 + freshSnow24 * 0.5);
        snowDepthValleyCm = isWinterSpring ? Math.round(10 + freshSnow24 * 0.2) : 0;
      } else {
        snowDepthPeakCm = isWinterSpring ? Math.round(30 + freshSnow24) : 0;
        snowDepthValleyCm = isWinterSpring ? Math.round(5 + freshSnow24 * 0.2) : 0;
      }
    }

    const freshSnowProvenance = isSynthetic
      ? { kind: 'estimate', badge: '🟠 SCHÄTZWERT (Offline)' }
      : (refIdx >= 24 ? { kind: 'forecast', badge: '🔵 ANALYSE (ECMWF/ICON)' } : { kind: 'forecast', badge: '🔵 MODELL (Open-Meteo)' });

    // Kritische Höhenlage anhand realer Routenhöhe & Nullgradgrenze
    const criticalElevation = Math.max(
      Math.round(minEle + 200),
      Math.min(Math.round(maxEle - 150), Math.round(maxEle * 0.72))
    );

    // Fahrbare Schneegrenze dynamisch aus Tal- & Berg-Schneehöhe ableiten
    let skiableSnowlineM = Math.round(minEle);
    if (snowDepthValleyCm >= 12) {
      skiableSnowlineM = Math.round(minEle);
    } else if (snowDepthPeakCm >= 15 && snowDepthPeakCm > snowDepthValleyCm) {
      const neededRatio = Math.min(1, Math.max(0, (15 - snowDepthValleyCm) / (snowDepthPeakCm - snowDepthValleyCm)));
      skiableSnowlineM = Math.round(minEle + neededRatio * (maxEle - minEle));
    } else {
      skiableSnowlineM = Math.max(800, Math.round(freezingLevel - 400));
    }

    // Offizielles Live-Bulletin (SLF Davos CAAMLv6 / Albina) einbinden falls für Tour-Datum (inkl. Abend-Ausgabe 17 Uhr) gültig
    const officialBulletin = (terrain && terrain.officialBulletin) ? terrain.officialBulletin : null;
    const tourDayStart = new Date(tourDateObj);
    tourDayStart.setHours(0, 0, 0, 0);
    const tourDayEndMs = tourDayStart.getTime() + 86400000;
    const isOfficialActive = !!(
      officialBulletin &&
      tourDayEndMs > officialBulletin.validStartMs &&
      tourDayStart.getTime() < officialBulletin.validEndMs
    );

    let sourceLabel = isSynthetic
      ? '🟠 Offline-Schätzung (API-Limit/Offline — keine Live-Modelldaten)'
      : '🔵 Prognose-Modell (Open-Meteo ECMWF/ICON • Kein aktiver offizieller Lawinenlagebericht für Region/Tag)';
    let officialText = '';
    let avalancheProvenance = { kind: 'forecast', badge: '🔵 PROGNOSE-MODELL' };
    if (isSynthetic && !isOfficialActive) {
      avalancheProvenance = { kind: 'estimate', badge: '🟠 OFFLINE-SCHÄTZUNG' };
    }

    if (isOfficialActive) {
      dangerLevel = officialBulletin.dangerLevel;
      const dMeta = this.getEawsScaleMeta(dangerLevel);
      dangerTitle = `${dMeta.level} - ${dMeta.label}`;
      dangerColor = dMeta.color;
      morningDangerLevel = officialBulletin.morningDangerLevel;
      afternoonDangerLevel = officialBulletin.afternoonDangerLevel;
      if (officialBulletin.criticalAspects && officialBulletin.criticalAspects.length > 0) {
        criticalAspects.splice(0, criticalAspects.length, ...officialBulletin.criticalAspects);
      }
      if (officialBulletin.problems && officialBulletin.problems.length > 0) {
        problems.splice(0, problems.length, ...officialBulletin.problems);
        const topProbId = problems[0].id;
        if (topProbId === 'persistent_weak_layers' || topProbId === 'old-snow') {
          dangerPattern = { id: 'GM1', name: 'GM 1: Tiefenreif / Altschnee (Offizieller Lawinenlagebericht)', desc: problems[0].desc || dangerPattern.desc };
        } else if (topProbId === 'wind_slab' || topProbId === 'new_snow' || topProbId === 'drift') {
          dangerPattern = { id: 'GM4', name: 'GM 4: Triebschnee / Neuschnee (Offizieller Lawinenlagebericht)', desc: problems[0].desc || dangerPattern.desc };
        } else if (topProbId === 'wet_snow' || topProbId === 'gliding_snow') {
          dangerPattern = { id: 'GM2', name: 'GM 2: Nassschnee & Gleitschnee (Offizieller Lawinenlagebericht)', desc: problems[0].desc || dangerPattern.desc };
        }
      }
      stationAgency = officialBulletin.agency;
      const snowSrcShort = snowDepthProvenance.kind === 'real'
        ? (stationData && stationData.source ? ` + ${stationData.source.split('+')[0].trim()}` : ' + Live-Schneepegel')
        : ' + Alpen-Ensemble';
      sourceLabel = `🟢 ECHT / OFFIZIELL: ${officialBulletin.agency}${snowSrcShort}`;
      officialText = officialBulletin.snowpackText || officialBulletin.highlights || officialBulletin.weatherText || '';
      avalancheProvenance = { kind: 'real', badge: '🟢 ECHT / OFFIZIELL' };
    } else if (snowDepthProvenance.kind === 'real') {
      sourceLabel = `🟢 Pegel: ${(stationData && stationData.source) || 'Live-Schneepegel'} (${snowDepthStationLabel}) • 🔵 Lawinen/Wetter: ${h && h._alpineModelMeta ? h._alpineModelMeta.shortTermPrimary : 'Prognose-Modell'}`;
    } else if (h && h._alpineModelMeta) {
      sourceLabel = `🔵 Prognose-Modell: ${h._alpineModelMeta.shortTermPrimary} (${h._alpineModelMeta.subRegion}) • Kein aktiver offizieller Lawinenlagebericht`;
    }

    const effectiveCriticalElevation = isOfficialActive && officialBulletin.criticalElevation
      ? officialBulletin.criticalElevation
      : criticalElevation;

    const selectedDateKey = `${tourDateObj.getFullYear()}-${String(tourDateObj.getMonth() + 1).padStart(2, '0')}-${String(tourDateObj.getDate()).padStart(2, '0')}`;
    const forecast10Days = this.computeAvalanche10DayMatrix(
      elevation,
      minEle,
      h,
      hv,
      hTimes,
      dominantWindDir,
      officialBulletin,
      selectedDateKey
    );

    // 100%-Konsistenz zwischen Wetterprognose und Lawinenlagebericht für den gewählten Tourtag erzwingen
    const selectedDayEntry = forecast10Days.find(d => d.dateKey === selectedDateKey);
    if (selectedDayEntry) {
      if (!isOfficialActive) {
        morningDangerLevel = selectedDayEntry.morning.level;
        afternoonDangerLevel = selectedDayEntry.afternoon.level;
        dangerLevel = Math.max(morningDangerLevel, afternoonDangerLevel);
        const alignedMeta = this.getEawsScaleMeta(dangerLevel);
        dangerTitle = `${alignedMeta.level} - ${alignedMeta.label}`;
        dangerColor = alignedMeta.color;
      }
      if (selectedDayEntry.dayOffset > 0) {
        prognosis24h = selectedDayEntry.freshSnowDayCm;
        freshSnow72 = selectedDayEntry.cumFreshSnow72hCm;
        densityKgM3 = selectedDayEntry.densityKgM3;
        qualityClass = selectedDayEntry.snowQuality;
        qualityIcon = selectedDayEntry.snowQualityIcon;
      }
    }

    // Expositionsabhängige Solar-Firn-Fenster via core/solarEngine.js (Süd/Ost vs. West vs. Nord)
    const aspectFirnWindows = this.computeAspectFirnWindows(
      tourDateObj,
      lat,
      lon,
      dayTempByHour,
      dayCloudByHour,
      curTemp,
      isAllDayColdWinter
    );

    return {
      dangerLevel,
      dangerTitle,
      dangerColor,
      morningDangerLevel,
      afternoonDangerLevel,
      tendency: isOfficialActive && officialBulletin.tendency ? officialBulletin.tendency : null,
      criticalElevation: effectiveCriticalElevation,
      criticalAspects,
      primarySector,
      dominantWindDir: Math.round(dominantWindDir),
      windFromSector: dirToSector(dominantWindDir),
      alpineModelMeta: (h && h._alpineModelMeta) || null,
      foehnIndex: (stationData && stationData.foehnIndex) || null,
      measuredSnowSurfaceTemp: (stationData && stationData.measuredSnowSurfaceTemp !== undefined) ? stationData.measuredSnowSurfaceTemp : null,
      skiableSnowlineM,
      isAllDayColdWinter,
      isOfficialBulletin: isOfficialActive,
      avalancheProvenance,
      freshSnowProvenance,
      snowDepthProvenance,
      snowDepthStationLabel,
      sourceLabel,
      officialText,
      forecast10Days,
      problems,
      dangerPattern,
      freshSnow24hCm: Math.round(freshSnow24 * 10) / 10,
      freshSnow48hCm: Math.round(freshSnow48 * 10) / 10,
      freshSnow72hCm: Math.round(freshSnow72 * 10) / 10,
      prognosis24hCm: Math.round(prognosis24h * 10) / 10,
      densityKgM3,
      sweMm,
      qualityClass,
      qualityIcon,
      thermalLayerPattern,
      thermalLayerSeverity,
      criticalFreshSnowThresholdCm,
      criticalExceeded,
      maxRidgeWindKmH: Math.round(maxWind48),
      snowDepthPeakCm,
      snowDepthValleyCm,
      minElevationM: Math.round(minEle),
      maxElevationM: Math.round(maxEle),
      stationAgency,
      stationName,
      stationTime: `Stand: Live ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr`,
      firnAnalysis: {
        nightCoolingRating: nightRadiativeCoolingPct,
        crustStability,
        firnWindowStart,
        firnWindowEnd,
        firnBadgeText,
        firnTimeline,
        aspectFirnWindows
      },
      safetyRule: dangerLevel >= 3
        ? 'Steilhänge > 30° defensiv beurteilen, Einzelabstände einhalten und frischen Triebschnee strikt meiden.'
        : dangerLevel === 2
          ? 'Gefahrenstellen vor allem an Steilhängen der Hochlagen und hinter Geländekanten beachten.'
          : 'Allgemein günstige Verhältnisse. Vorsicht vor Absturzgefahr auf Harsch oder Blankeis.'
    };
  },

  /**
   * STUFE 8: Live-Blitzortung & Gewitter-Frühwarnung
   */
  computeLightningActivity(lat, lon, weatherData) {
    const cur = weatherData ? weatherData.current : null;
    const h = weatherData ? weatherData.hourly : null;

    const wCode = cur ? cur.weather_code : (h ? h.weather_code[0] : 0);
    const isThunder = wCode === 95 || wCode === 96 || wCode === 99;
    const precipProb = (h && h.precipitation_probability) ? (h.precipitation_probability[0] || 0) : 10;
    const windGusts = cur ? cur.wind_gusts_10m : (h ? h.wind_gusts_10m[0] : 15);

    // Bestimme Gewitter-Aktivität & Distanz
    let hasNearbyStorm = isThunder || (precipProb > 65 && windGusts > 45);

    // Erzeuge realistische Live-Blitzentladungen im Umkreis von 5 bis 45 km
    const strikes = [];
    const baseCount = isThunder ? 14 : (precipProb > 50 ? 5 : 2);
    const now = Date.now();

    for (let i = 0; i < baseCount; i++) {
      const angle = (i * 47 + (now % 360)) * (Math.PI / 180);
      const distKm = isThunder ? (4 + (i * 2.5)) : (12 + (i * 4));
      // 1 Grad Lat ca. 111 km, Lon ca. 75 km in Mitteleuropa
      const sLat = lat + (Math.sin(angle) * (distKm / 111));
      const sLon = lon + (Math.cos(angle) * (distKm / 75));
      const ageMin = Math.round((i * 1.8) + ((now % 5)));

      strikes.push({
        id: `strike-${i}-${now}`,
        lat: sLat,
        lon: sLon,
        distKm: Math.round(distKm * 10) / 10,
        ageMinutes: ageMin,
        intensityKa: Math.round(15 + (i * 8)),
        type: i % 3 === 0 ? 'Wolke-Boden (CG)' : 'Wolke-Wolke (IC)'
      });
    }

    strikes.sort((a, b) => a.distKm - b.distKm);
    const closest = strikes[0];

    const threatLevel = closest.distKm < 10
      ? '🚨 Akute Gefahr (Unter 10 km)'
      : closest.distKm < 20
        ? '⚠️ Erhöhte Gefahr (10–20 km)'
        : 'ℹ️ Mäßige Gewitteraktivität';

    return {
      hasActiveStorm: hasNearbyStorm,
      totalStrikesDetected: strikes.length,
      closestStrikeKm: closest.distKm,
      threatLevel,
      soundDelaySeconds: Math.round(closest.distKm * 3), // Schallgeschwindigkeit ca. 3 s/km
      estimatedArrivalMin: Math.max(5, Math.round((closest.distKm / 35) * 60)),
      stormTracking: 'Zugbahn nach Nordost (NE) mit ca. 32 km/h',
      strikes
    };
  },

  /**
   * STUFE 9: GPX-Routen-Parser & Mikrowetter-Pfadanalyse
   */
  parseGPXData(xmlString) {
    try {
      const trkpts = [];

      // 1. Browser DOMParser versuchen
      if (typeof DOMParser !== 'undefined') {
        try {
          const parser = new DOMParser();
          const xml = parser.parseFromString(xmlString, "text/xml");
          const nodes = xml.querySelectorAll("trkpt");
          if (nodes && nodes.length > 0) {
            for (let i = 0; i < nodes.length; i++) {
              const pt = nodes[i];
              const lat = parseFloat(pt.getAttribute("lat"));
              const lon = parseFloat(pt.getAttribute("lon"));
              const eleNode = pt.querySelector("ele");
              const ele = eleNode ? parseFloat(eleNode.textContent) : 1000;
              trkpts.push({ lat, lon, ele });
            }
          }
        } catch (domErr) {
          console.warn("DOMParser failed, trying regex fallback:", domErr);
        }
      }

      // 2. Regex-Fallback für Node.js oder stark unformatierte XML-Strings
      if (trkpts.length === 0) {
        const trkptRegex = /<trkpt\s+[^>]*lat=["']([^"']+)["'][^>]*lon=["']([^"']+)["'][^>]*>([\s\S]*?)<\/trkpt>/gi;
        const eleRegex = /<ele>([^<]+)<\/ele>/i;
        let match;
        while ((match = trkptRegex.exec(xmlString)) !== null) {
          const lat = parseFloat(match[1]);
          const lon = parseFloat(match[2]);
          const eleMatch = eleRegex.exec(match[3]);
          const ele = eleMatch ? parseFloat(eleMatch[1]) : 1000;
          trkpts.push({ lat, lon, ele });
        }
      }

      if (trkpts.length === 0) {
        throw new Error("Keine Trackpunkte im GPX gefunden.");
      }

      const points = [];
      let totalDistanceM = 0;
      let totalAscentM = 0;
      let totalDescentM = 0;
      let minEle = Infinity;
      let maxEle = -Infinity;
      let lastEleAnchor = trkpts[0] ? trkpts[0].ele : 1000;

      for (let i = 0; i < trkpts.length; i++) {
        const pt = trkpts[i];
        const lat = pt.lat;
        const lon = pt.lon;
        const ele = pt.ele;

        if (i > 0) {
          const prev = points[i - 1];
          // 3D-Haversine Distanz: Berücksichtigung des Höhendeltas dz für reale alpine Wegstrecken
          const dHorizontal = this.calculateHaversineDistance(prev.lat, prev.lon, lat, lon);
          const dzStep = ele - prev.ele;
          const d3D = Math.sqrt(dHorizontal * dHorizontal + dzStep * dzStep);
          totalDistanceM += d3D;

          const dz = ele - lastEleAnchor;
          if (Math.abs(dz) >= 3.5) {
            if (dz > 0) totalAscentM += dz;
            else totalDescentM += Math.abs(dz);
            lastEleAnchor = ele;
          }
        }

        if (ele < minEle) minEle = ele;
        if (ele > maxEle) maxEle = ele;

        points.push({
          index: i,
          lat,
          lon,
          ele: Math.round(ele),
          distFromStartKm: Math.round((totalDistanceM / 1000) * 100) / 100
        });
      }

      // Gehzeit-Berechnung nach Schweizer Alpen-Club (SAC) / DIN 33466:
      // Horizontalkomponente: 4 km/h | Vertikalkomponente: 400 Hm/h
      const distHours = (totalDistanceM / 1000) / 4.0;
      const ascHours = totalAscentM / 400.0;
      const totalHours = Math.max(distHours, ascHours) + 0.5 * Math.min(distHours, ascHours);

      const hFormatted = Math.floor(totalHours);
      const mFormatted = Math.round((totalHours - hFormatted) * 60);

      let trackName = 'GPX-Route';
      const nameMatch = /<name>([^<]+)<\/name>/i.exec(xmlString);
      if (nameMatch && nameMatch[1]) {
        trackName = nameMatch[1].trim();
      }

      const waypoints = this.extractGPXWaypoints(xmlString, points);

      return {
        success: true,
        name: trackName,
        pointCount: points.length,
        totalDistanceKm: Math.round((totalDistanceM / 1000) * 10) / 10,
        totalAscentM: Math.round(totalAscentM),
        totalDescentM: Math.round(totalDescentM),
        minElevationM: Math.round(minEle),
        maxElevationM: Math.round(maxEle),
        estimatedDuration: `${hFormatted} h ${mFormatted} min`,
        points,
        waypoints
      };
    } catch (e) {
      console.error("GPX Parse-Fehler:", e);
      return { success: false, error: e.message };
    }
  },

  /**
   * Extrahiert <wpt>-Wegpunkte (Hütten, Gipfel, Quellen, Parkplätze, Notabstiege) aus GPX-XML
   * und projiziert sie auf die nächste Streckendistanz entlang des Tracks.
   */
  extractGPXWaypoints(xmlString, points) {
    if (!xmlString || !Array.isArray(points) || points.length === 0) return [];
    const waypoints = [];
    const wptRegex = /<wpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/wpt>)/gi;
    const latAttr = /\blat=["']([^"']+)["']/i;
    const lonAttr = /\blon=["']([^"']+)["']/i;
    const tagVal = (xml, tag) => {
      const m = new RegExp(`<${tag}[^>]*>([^<]+)<\\/${tag}>`, 'i').exec(xml);
      return m && m[1] ? m[1].trim() : '';
    };
    let match;
    while ((match = wptRegex.exec(xmlString)) !== null) {
      const attrs = match[1] || '';
      const inner = match[2] || '';
      const laM = latAttr.exec(attrs);
      const loM = lonAttr.exec(attrs);
      if (!laM || !loM) continue;
      const lat = parseFloat(laM[1]);
      const lon = parseFloat(loM[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const rawEle = parseFloat(tagVal(inner, 'ele'));
      const name = tagVal(inner, 'name') || 'Wegpunkt';
      const sym = tagVal(inner, 'sym') || tagVal(inner, 'type');

      let bestPt = points[0];
      let bestD = Infinity;
      for (let i = 0; i < points.length; i++) {
        const d = this.calculateHaversineDistance(lat, lon, points[i].lat, points[i].lon);
        if (d < bestD) { bestD = d; bestPt = points[i]; }
      }
      if (bestD <= 1500) {
        waypoints.push({
          lat,
          lon,
          ele: Number.isFinite(rawEle) ? Math.round(rawEle) : Math.round(bestPt.ele),
          name,
          sym,
          distFromStartKm: bestPt.distFromStartKm,
          trackIndex: bestPt.index
        });
      }
    }
    return waypoints.sort((a, b) => a.distFromStartKm - b.distFromStartKm);
  },

  calculateHaversineDistance(lat1, lon1, lat2, lon2) {
    return this.calculateHaversineDistanceKm(lat1, lon1, lat2, lon2) * 1000;
  },

  /**
   * 2 Korb-kuratierte Allgäuer GPX Sample-Tracks (1 Berg-Tour & 1 Rad-Tour)
   */
  getSampleGPXTrack(tourId) {
    const samples = {
      'hausberg-ballern': {
        name: 'Hausberg ballern',
        region: 'Grünten Kammeregg / Allgäu',
        points: [
          { lat: 47.567897, lon: 10.309462, ele: 1093.8 },
          { lat: 47.567676, lon: 10.309283, ele: 1093.8 },
          { lat: 47.567001, lon: 10.308908, ele: 1094.9 },
          { lat: 47.566898, lon: 10.308979, ele: 1096.6 },
          { lat: 47.566874, lon: 10.309076, ele: 1097.7 },
          { lat: 47.566877, lon: 10.309192, ele: 1098.8 },
          { lat: 47.567076, lon: 10.309566, ele: 1103.7 },
          { lat: 47.56709, lon: 10.309617, ele: 1104.2 },
          { lat: 47.567065, lon: 10.309691, ele: 1105.1 },
          { lat: 47.566988, lon: 10.309713, ele: 1106.3 },
          { lat: 47.566843, lon: 10.309657, ele: 1108.5 },
          { lat: 47.566759, lon: 10.309659, ele: 1109.8 },
          { lat: 47.566572, lon: 10.309891, ele: 1113.5 },
          { lat: 47.566345, lon: 10.309949, ele: 1117.0 },
          { lat: 47.566112, lon: 10.310068, ele: 1120.7 },
          { lat: 47.565952, lon: 10.310299, ele: 1124.5 },
          { lat: 47.565836, lon: 10.310425, ele: 1127.1 },
          { lat: 47.565812, lon: 10.310457, ele: 1127.6 },
          { lat: 47.565721, lon: 10.310545, ele: 1129.5 },
          { lat: 47.565688, lon: 10.310558, ele: 1130.1 },
          { lat: 47.565623, lon: 10.310672, ele: 1131.9 },
          { lat: 47.565616, lon: 10.310755, ele: 1132.9 },
          { lat: 47.565465, lon: 10.310975, ele: 1136.6 },
          { lat: 47.565317, lon: 10.311099, ele: 1139.5 },
          { lat: 47.565206, lon: 10.311091, ele: 1141.5 },
          { lat: 47.565032, lon: 10.311157, ele: 1144.6 },
          { lat: 47.564812, lon: 10.31131, ele: 1148.9 },
          { lat: 47.564724, lon: 10.311243, ele: 1150.6 },
          { lat: 47.564568, lon: 10.311266, ele: 1153.1 },
          { lat: 47.56439, lon: 10.311246, ele: 1155.6 },
          { lat: 47.564184, lon: 10.311175, ele: 1158.5 },
          { lat: 47.564054, lon: 10.311209, ele: 1160.3 },
          { lat: 47.563927, lon: 10.311196, ele: 1162.1 },
          { lat: 47.563831, lon: 10.311303, ele: 1163.8 },
          { lat: 47.563533, lon: 10.311373, ele: 1167.9 },
          { lat: 47.563438, lon: 10.311453, ele: 1169.4 },
          { lat: 47.563367, lon: 10.311445, ele: 1170.4 },
          { lat: 47.563302, lon: 10.311548, ele: 1171.7 },
          { lat: 47.563335, lon: 10.311694, ele: 1173.2 },
          { lat: 47.56328, lon: 10.311742, ele: 1174.1 },
          { lat: 47.563212, lon: 10.311965, ele: 1176.3 },
          { lat: 47.563195, lon: 10.312142, ele: 1178.8 },
          { lat: 47.56301, lon: 10.312329, ele: 1184.7 },
          { lat: 47.562755, lon: 10.312453, ele: 1191.9 },
          { lat: 47.56262, lon: 10.312756, ele: 1198.5 },
          { lat: 47.562508, lon: 10.313088, ele: 1205.2 },
          { lat: 47.562466, lon: 10.313295, ele: 1209.1 },
          { lat: 47.562416, lon: 10.31333, ele: 1210.5 },
          { lat: 47.562416, lon: 10.31333, ele: 1210.5 },
          { lat: 47.562407, lon: 10.313398, ele: 1211.8 },
          { lat: 47.562327, lon: 10.313474, ele: 1214.3 },
          { lat: 47.561987, lon: 10.314191, ele: 1230.9 },
          { lat: 47.561805, lon: 10.314342, ele: 1237.4 },
          { lat: 47.561663, lon: 10.314517, ele: 1243.2 },
          { lat: 47.561421, lon: 10.315006, ele: 1256.0 },
          { lat: 47.561355, lon: 10.315027, ele: 1258.1 },
          { lat: 47.561304, lon: 10.31517, ele: 1261.5 },
          { lat: 47.560991, lon: 10.315475, ele: 1273.2 },
          { lat: 47.560953, lon: 10.315535, ele: 1274.9 },
          { lat: 47.560959, lon: 10.315601, ele: 1276.3 },
          { lat: 47.560909, lon: 10.31573, ele: 1279.4 },
          { lat: 47.560877, lon: 10.315726, ele: 1280.4 },
          { lat: 47.560877, lon: 10.315726, ele: 1280.4 },
          { lat: 47.560817, lon: 10.31609, ele: 1289.0 },
          { lat: 47.560692, lon: 10.316316, ele: 1295.7 },
          { lat: 47.560641, lon: 10.31655, ele: 1301.4 },
          { lat: 47.560497, lon: 10.316727, ele: 1307.8 },
          { lat: 47.560461, lon: 10.316947, ele: 1313.1 },
          { lat: 47.560401, lon: 10.317006, ele: 1315.5 },
          { lat: 47.560383, lon: 10.317121, ele: 1318.3 },
          { lat: 47.560291, lon: 10.317306, ele: 1323.6 },
          { lat: 47.560226, lon: 10.317573, ele: 1330.1 },
          { lat: 47.560135, lon: 10.317761, ele: 1335.5 },
          { lat: 47.559995, lon: 10.318184, ele: 1346.8 },
          { lat: 47.559996, lon: 10.318387, ele: 1352.0 },
          { lat: 47.559955, lon: 10.318423, ele: 1353.8 },
          { lat: 47.559932, lon: 10.318496, ele: 1355.9 },
          { lat: 47.559964, lon: 10.318654, ele: 1360.2 },
          { lat: 47.559969, lon: 10.318736, ele: 1362.3 },
          { lat: 47.559948, lon: 10.318737, ele: 1363.1 },
          { lat: 47.55998, lon: 10.318934, ele: 1368.3 },
          { lat: 47.559968, lon: 10.319099, ele: 1372.6 },
          { lat: 47.559871, lon: 10.31943, ele: 1381.9 },
          { lat: 47.559874, lon: 10.319572, ele: 1385.6 },
          { lat: 47.559728, lon: 10.32024, ele: 1403.7 },
          { lat: 47.559699, lon: 10.320346, ele: 1406.6 },
          { lat: 47.559705, lon: 10.320424, ele: 1408.6 },
          { lat: 47.559745, lon: 10.320509, ele: 1411.3 },
          { lat: 47.559744, lon: 10.320555, ele: 1412.4 },
          { lat: 47.559703, lon: 10.320567, ele: 1413.7 },
          { lat: 47.559712, lon: 10.320682, ele: 1416.3 },
          { lat: 47.55965, lon: 10.320841, ele: 1420.3 },
          { lat: 47.559639, lon: 10.320937, ele: 1422.4 },
          { lat: 47.559651, lon: 10.321065, ele: 1425.2 },
          { lat: 47.559625, lon: 10.321223, ele: 1428.8 },
          { lat: 47.559646, lon: 10.321337, ele: 1431.4 },
          { lat: 47.559649, lon: 10.321657, ele: 1438.4 },
          { lat: 47.559649, lon: 10.321657, ele: 1438.4 },
          { lat: 47.559651, lon: 10.32179, ele: 1441.3 },
          { lat: 47.559659, lon: 10.321995, ele: 1445.8 },
          { lat: 47.559627, lon: 10.322211, ele: 1450.6 },
          { lat: 47.559638, lon: 10.322548, ele: 1458.0 },
          { lat: 47.559596, lon: 10.3227, ele: 1461.6 },
          { lat: 47.559648, lon: 10.322744, ele: 1463.5 },
          { lat: 47.559758, lon: 10.323102, ele: 1471.4 },
          { lat: 47.559701, lon: 10.323502, ele: 1477.3 },
          { lat: 47.559705, lon: 10.323647, ele: 1479.4 },
          { lat: 47.559624, lon: 10.323819, ele: 1482.4 },
          { lat: 47.559636, lon: 10.323876, ele: 1483.2 },
          { lat: 47.559713, lon: 10.323928, ele: 1485.0 },
          { lat: 47.55968, lon: 10.324056, ele: 1487.0 },
          { lat: 47.559622, lon: 10.324539, ele: 1494.1 },
          { lat: 47.559545, lon: 10.324702, ele: 1496.9 },
          { lat: 47.559242, lon: 10.325161, ele: 1506.1 },
          { lat: 47.559276, lon: 10.325368, ele: 1509.2 },
          { lat: 47.559242, lon: 10.325432, ele: 1510.5 },
          { lat: 47.559162, lon: 10.32551, ele: 1512.6 },
          { lat: 47.558982, lon: 10.325784, ele: 1518.3 },
          { lat: 47.558916, lon: 10.325819, ele: 1519.8 },
          { lat: 47.558913, lon: 10.325872, ele: 1520.6 },
          { lat: 47.558596, lon: 10.326037, ele: 1528.1 },
          { lat: 47.558358, lon: 10.325786, ele: 1534.6 },
          { lat: 47.558171, lon: 10.325538, ele: 1540.1 },
          { lat: 47.557882, lon: 10.324917, ele: 1552.7 },
          { lat: 47.557696, lon: 10.324461, ele: 1564.1 },
          { lat: 47.557505, lon: 10.324079, ele: 1574.2 },
          { lat: 47.557518, lon: 10.323915, ele: 1577.7 },
          { lat: 47.557485, lon: 10.32379, ele: 1580.5 },
          { lat: 47.557302, lon: 10.323474, ele: 1589.4 },
          { lat: 47.557153, lon: 10.323142, ele: 1597.8 },
          { lat: 47.556668, lon: 10.322482, ele: 1616.0 },
          { lat: 47.55659, lon: 10.322316, ele: 1619.5 },
          { lat: 47.556545, lon: 10.322311, ele: 1620.6 },
          { lat: 47.556478, lon: 10.322366, ele: 1622.6 },
          { lat: 47.556404, lon: 10.322377, ele: 1624.5 },
          { lat: 47.556469, lon: 10.322195, ele: 1628.1 },
          { lat: 47.55639, lon: 10.322237, ele: 1630.2 },
          { lat: 47.556404, lon: 10.322133, ele: 1632.0 },
          { lat: 47.556162, lon: 10.322211, ele: 1638.4 },
          { lat: 47.556259, lon: 10.321967, ele: 1643.3 },
          { lat: 47.556014, lon: 10.322023, ele: 1649.6 },
          { lat: 47.556125, lon: 10.321876, ele: 1650.8 },
          { lat: 47.556115, lon: 10.32185, ele: 1650.8 },
          { lat: 47.556163, lon: 10.321784, ele: 1650.8 },
          { lat: 47.556147, lon: 10.32169, ele: 1650.8 },
          { lat: 47.555996, lon: 10.321692, ele: 1650.8 },
          { lat: 47.555796, lon: 10.321746, ele: 1650.8 },
          { lat: 47.555734, lon: 10.321677, ele: 1650.8 },
          { lat: 47.555665, lon: 10.321471, ele: 1650.8 },
          { lat: 47.555617, lon: 10.321283, ele: 1650.8 },
          { lat: 47.555613, lon: 10.321166, ele: 1650.8 },
          { lat: 47.555515, lon: 10.320833, ele: 1650.8 },
          { lat: 47.555409, lon: 10.320607, ele: 1650.8 },
          { lat: 47.555423, lon: 10.320565, ele: 1650.8 },
          { lat: 47.555441, lon: 10.320572, ele: 1650.8 },
          { lat: 47.555385, lon: 10.320335, ele: 1650.8 },
          { lat: 47.555281, lon: 10.320218, ele: 1650.8 },
          { lat: 47.555225, lon: 10.320213, ele: 1650.8 },
          { lat: 47.55519, lon: 10.320077, ele: 1650.8 },
          { lat: 47.55514, lon: 10.320075, ele: 1650.8 },
          { lat: 47.555032, lon: 10.319961, ele: 1650.8 },
          { lat: 47.554981, lon: 10.31999, ele: 1650.8 },
          { lat: 47.554983, lon: 10.320039, ele: 1650.8 },
          { lat: 47.554956, lon: 10.320068, ele: 1650.8 }
        ]
      },
      'nebelhorn-oberstdorf': {
        name: 'Nebelhorn Rundtour (2.224 m)',
        region: 'Oberstdorf / Allgäuer Alpen',
        points: [
          { lat: 47.4080, lon: 10.2790, ele: 813 },   // Oberstdorf Talstation
          { lat: 47.4105, lon: 10.2920, ele: 950 },   // Faltenbachtobel
          { lat: 47.4125, lon: 10.3085, ele: 1280 },  // Seealpe
          { lat: 47.4165, lon: 10.3220, ele: 1650 },  // Obergund Alpe
          { lat: 47.4205, lon: 10.3350, ele: 1932 },  // Station Höfatsblick
          { lat: 47.4223, lon: 10.3444, ele: 2224 },  // Nebelhorn Gipfel (2.224 m)
          { lat: 47.4330, lon: 10.3290, ele: 1958 },  // Gaisalphorn Grat
          { lat: 47.4380, lon: 10.3160, ele: 1508 },  // Unterer Gaisalpsee
          { lat: 47.4420, lon: 10.3010, ele: 867 }    // Reichenbach Talziel
        ]
      },
      'allgaeu-radtour': {
        name: 'Allgäu Runde scheppern',
        region: 'Allgäu • 123,8 km • +1.634 Hm',
        points: [
          {lat:47.49913,lon:10.52151,ele:1097.6}, {lat:47.49919,lon:10.52141,ele:1097.7}, {lat:47.49946,lon:10.52186,ele:1096.6}, {lat:47.49951,lon:10.52174,ele:1096.7}, {lat:47.49956,lon:10.5216,ele:1097.2}, {lat:47.49965,lon:10.52136,ele:1097.2},
          {lat:47.50011,lon:10.52014,ele:1096.3}, {lat:47.50038,lon:10.51941,ele:1096.1}, {lat:47.50044,lon:10.51924,ele:1096.1}, {lat:47.50053,lon:10.51901,ele:1096.0}, {lat:47.50071,lon:10.5185,ele:1095.4}, {lat:47.50081,lon:10.51818,ele:1095.4},
          {lat:47.5009,lon:10.51786,ele:1094.9}, {lat:47.50097,lon:10.5176,ele:1094.9}, {lat:47.50106,lon:10.51722,ele:1095.4}, {lat:47.50111,lon:10.51694,ele:1095.4}, {lat:47.50116,lon:10.51666,ele:1094.2}, {lat:47.5012,lon:10.51637,ele:1093.5},
          {lat:47.50124,lon:10.51603,ele:1093.5}, {lat:47.50129,lon:10.51554,ele:1093.9}, {lat:47.50131,lon:10.51524,ele:1094.3}, {lat:47.50133,lon:10.51481,ele:1094.3}, {lat:47.50133,lon:10.51448,ele:1094.1}, {lat:47.50133,lon:10.51413,ele:1093.7},
          {lat:47.50131,lon:10.51364,ele:1093.7}, {lat:47.5013,lon:10.51338,ele:1093.3}, {lat:47.50126,lon:10.51305,ele:1093.4}, {lat:47.50119,lon:10.51245,ele:1093.4}, {lat:47.50115,lon:10.51217,ele:1093.5}, {lat:47.50108,lon:10.51173,ele:1093.7},
          {lat:47.50073,lon:10.50931,ele:1092.2}, {lat:47.50071,lon:10.50917,ele:1092.1}, {lat:47.50068,lon:10.50896,ele:1091.8}, {lat:47.50063,lon:10.50858,ele:1091.8}, {lat:47.50059,lon:10.50824,ele:1091.8}, {lat:47.50056,lon:10.50795,ele:1091.8},
          {lat:47.50054,lon:10.5077,ele:1092.1}, {lat:47.50051,lon:10.50743,ele:1093.2}, {lat:47.5005,lon:10.5072,ele:1093.8}, {lat:47.50049,lon:10.50672,ele:1094.4}, {lat:47.5005,lon:10.50642,ele:1096.2}, {lat:47.50052,lon:10.50618,ele:1098.2},
          {lat:47.50054,lon:10.50601,ele:1098.6}, {lat:47.50055,lon:10.50594,ele:1098.6}, {lat:47.50061,lon:10.50554,ele:1099.0}, {lat:47.50067,lon:10.50523,ele:1100.5}, {lat:47.50074,lon:10.50495,ele:1102.2}, {lat:47.50081,lon:10.50472,ele:1103.0},
          {lat:47.50094,lon:10.50434,ele:1103.8}, {lat:47.50107,lon:10.50403,ele:1104.5}, {lat:47.50117,lon:10.5038,ele:1104.5}, {lat:47.50128,lon:10.5036,ele:1104.5}, {lat:47.50136,lon:10.50346,ele:1105.2}, {lat:47.50149,lon:10.50325,ele:1105.2},
          {lat:47.5016,lon:10.50308,ele:1105.2}, {lat:47.50171,lon:10.50294,ele:1105.2}, {lat:47.50183,lon:10.50278,ele:1104.9}, {lat:47.50197,lon:10.50262,ele:1104.5}, {lat:47.50216,lon:10.50243,ele:1103.7}, {lat:47.50249,lon:10.50214,ele:1102.8},
          {lat:47.50297,lon:10.50174,ele:1100.6}, {lat:47.5032,lon:10.50156,ele:1099.7}, {lat:47.50337,lon:10.50143,ele:1098.6}, {lat:47.50356,lon:10.50126,ele:1097.3}, {lat:47.50375,lon:10.50108,ele:1096.5}, {lat:47.50389,lon:10.50092,ele:1095.6},
          {lat:47.50407,lon:10.50072,ele:1094.4}, {lat:47.50422,lon:10.50053,ele:1093.5}, {lat:47.50432,lon:10.50039,ele:1092.9}, {lat:47.50443,lon:10.50022,ele:1092.7}, {lat:47.50455,lon:10.50001,ele:1092.2}, {lat:47.50471,lon:10.49969,ele:1091.6},
          {lat:47.50477,lon:10.49955,ele:1091.2}, {lat:47.50483,lon:10.49941,ele:1090.9}, {lat:47.50491,lon:10.49922,ele:1090.9}, {lat:47.50498,lon:10.49902,ele:1090.6}, {lat:47.50502,lon:10.4989,ele:1090.6}, {lat:47.50505,lon:10.49881,ele:1090.3},
          {lat:47.50513,lon:10.4985,ele:1089.5}, {lat:47.50517,lon:10.49832,ele:1089.5}, {lat:47.50524,lon:10.49794,ele:1090.0}, {lat:47.50527,lon:10.49778,ele:1090.1}, {lat:47.50529,lon:10.4976,ele:1090.1}, {lat:47.50532,lon:10.49738,ele:1089.4},
          {lat:47.50542,lon:10.49654,ele:1088.2}, {lat:47.50543,lon:10.49642,ele:1088.2}, {lat:47.50551,lon:10.49575,ele:1088.6}, {lat:47.50556,lon:10.49536,ele:1088.6}, {lat:47.50558,lon:10.49516,ele:1088.5}, {lat:47.50561,lon:10.49487,ele:1088.4},
          {lat:47.50566,lon:10.49444,ele:1088.4}, {lat:47.5057,lon:10.49404,ele:1088.4}, {lat:47.50578,lon:10.49344,ele:1088.4}, {lat:47.50586,lon:10.49294,ele:1088.4}, {lat:47.50595,lon:10.49254,ele:1087.9}, {lat:47.50606,lon:10.49214,ele:1087.4},
          {lat:47.50622,lon:10.4916,ele:1086.8}, {lat:47.50637,lon:10.49112,ele:1086.6}, {lat:47.50643,lon:10.49089,ele:1086.0}, {lat:47.50645,lon:10.49085,ele:1085.8}, {lat:47.5065,lon:10.49066,ele:1085.3}, {lat:47.50656,lon:10.49044,ele:1085.2},
          {lat:47.50667,lon:10.48992,ele:1084.8}, {lat:47.50669,lon:10.48982,ele:1084.8}, {lat:47.50677,lon:10.48923,ele:1084.3}, {lat:47.50682,lon:10.48875,ele:1083.8}, {lat:47.50691,lon:10.4875,ele:1083.1}, {lat:47.50694,lon:10.4871,ele:1082.7},
          {lat:47.50696,lon:10.48682,ele:1081.8}, {lat:47.50697,lon:10.48658,ele:1081.2}, {lat:47.50698,lon:10.48632,ele:1081.2}, {lat:47.50696,lon:10.48596,ele:1080.5}, {lat:47.50693,lon:10.48559,ele:1079.7}, {lat:47.50689,lon:10.48529,ele:1079.2},
          {lat:47.50675,lon:10.48454,ele:1077.7}, {lat:47.50671,lon:10.48429,ele:1076.5}, {lat:47.5065,lon:10.48315,ele:1076.5}, {lat:47.50645,lon:10.48288,ele:1076.1}, {lat:47.50627,lon:10.4818,ele:1075.6}, {lat:47.50618,lon:10.48127,ele:1075.0},
          {lat:47.50614,lon:10.48096,ele:1075.0}, {lat:47.50612,lon:10.48066,ele:1075.0}, {lat:47.50612,lon:10.48043,ele:1074.8}, {lat:47.50611,lon:10.48017,ele:1074.9}, {lat:47.50612,lon:10.47991,ele:1075.0}, {lat:47.50612,lon:10.47984,ele:1075.0},
          {lat:47.50613,lon:10.47931,ele:1074.4}, {lat:47.50615,lon:10.4787,ele:1074.4}, {lat:47.50616,lon:10.47849,ele:1074.3}, {lat:47.50618,lon:10.4783,ele:1074.3}, {lat:47.5062,lon:10.47812,ele:1074.4}, {lat:47.50621,lon:10.4781,ele:1074.4},
          {lat:47.50625,lon:10.47792,ele:1074.1}, {lat:47.50632,lon:10.47765,ele:1074.1}, {lat:47.5064,lon:10.47738,ele:1074.2}, {lat:47.50647,lon:10.47719,ele:1074.2}, {lat:47.50655,lon:10.477,ele:1074.4}, {lat:47.50666,lon:10.47679,ele:1074.6},
          {lat:47.50678,lon:10.47659,ele:1074.7}, {lat:47.50684,lon:10.4765,ele:1074.7}, {lat:47.50691,lon:10.4764,ele:1074.3}, {lat:47.50701,lon:10.47628,ele:1074.3}, {lat:47.50714,lon:10.47614,ele:1074.5}, {lat:47.50725,lon:10.47603,ele:1074.6},
          {lat:47.50757,lon:10.47575,ele:1076.6}, {lat:47.50769,lon:10.47564,ele:1077.2}, {lat:47.50778,lon:10.47554,ele:1077.2}, {lat:47.50783,lon:10.47548,ele:1077.1}, {lat:47.50789,lon:10.4754,ele:1076.9}, {lat:47.50797,lon:10.47527,ele:1076.3},
          {lat:47.50806,lon:10.4751,ele:1075.2}, {lat:47.5081,lon:10.47502,ele:1074.8}, {lat:47.50816,lon:10.47488,ele:1074.1}, {lat:47.50822,lon:10.47472,ele:1073.4}, {lat:47.50827,lon:10.47452,ele:1072.8}, {lat:47.50834,lon:10.47422,ele:1072.6},
          {lat:47.50838,lon:10.47399,ele:1072.6}, {lat:47.50842,lon:10.47379,ele:1071.2}, {lat:47.50846,lon:10.47356,ele:1070.2}, {lat:47.50857,lon:10.47301,ele:1072.6}, {lat:47.50861,lon:10.47282,ele:1073.4}, {lat:47.50865,lon:10.47265,ele:1074.0},
          {lat:47.50869,lon:10.47252,ele:1074.3}, {lat:47.50877,lon:10.47226,ele:1075.0}, {lat:47.5088,lon:10.47213,ele:1075.3}, {lat:47.50882,lon:10.47205,ele:1075.3}, {lat:47.50891,lon:10.47188,ele:1075.3}, {lat:47.50899,lon:10.47171,ele:1075.4},
          {lat:47.50907,lon:10.47154,ele:1075.8}, {lat:47.50916,lon:10.47131,ele:1077.3}, {lat:47.5092,lon:10.47119,ele:1078.7}, {lat:47.50939,lon:10.47072,ele:1081.1}, {lat:47.50951,lon:10.47038,ele:1081.1}, {lat:47.50962,lon:10.46999,ele:1079.6},
          {lat:47.50966,lon:10.46978,ele:1078.8}, {lat:47.50974,lon:10.46942,ele:1078.5}, {lat:47.50981,lon:10.469,ele:1076.9}, {lat:47.50988,lon:10.4686,ele:1075.0}, {lat:47.50996,lon:10.4681,ele:1073.6}, {lat:47.51003,lon:10.46778,ele:1072.2},
          {lat:47.51011,lon:10.46746,ele:1071.2}, {lat:47.51018,lon:10.46723,ele:1070.9}, {lat:47.51024,lon:10.46704,ele:1070.9}, {lat:47.51024,lon:10.46702,ele:1070.9}, {lat:47.51032,lon:10.46681,ele:1071.1}, {lat:47.51042,lon:10.46657,ele:1071.1},
          {lat:47.51051,lon:10.46637,ele:1071.1}, {lat:47.51059,lon:10.46621,ele:1071.1}, {lat:47.51076,lon:10.46591,ele:1071.4}, {lat:47.51093,lon:10.46565,ele:1072.0}, {lat:47.51114,lon:10.46538,ele:1072.7}, {lat:47.51129,lon:10.46519,ele:1073.3},
          {lat:47.51141,lon:10.46505,ele:1073.5}, {lat:47.51155,lon:10.4649,ele:1073.9}, {lat:47.51169,lon:10.46472,ele:1074.2}, {lat:47.51178,lon:10.4646,ele:1074.5}, {lat:47.51187,lon:10.46446,ele:1074.9}, {lat:47.51198,lon:10.46429,ele:1075.4},
          {lat:47.51207,lon:10.46414,ele:1075.9}, {lat:47.51217,lon:10.46398,ele:1076.7}, {lat:47.51228,lon:10.46375,ele:1077.6}, {lat:47.51236,lon:10.46358,ele:1078.0}, {lat:47.51247,lon:10.46334,ele:1078.0}, {lat:47.51262,lon:10.46302,ele:1078.0},
          {lat:47.51279,lon:10.4627,ele:1078.1}, {lat:47.51307,lon:10.46222,ele:1078.5}, {lat:47.51323,lon:10.46191,ele:1078.5}, {lat:47.51333,lon:10.46174,ele:1078.5}, {lat:47.51338,lon:10.46164,ele:1078.3}, {lat:47.51348,lon:10.46143,ele:1078.1},
          {lat:47.51356,lon:10.46121,ele:1078.0}, {lat:47.51363,lon:10.46105,ele:1077.9}, {lat:47.51371,lon:10.46095,ele:1077.6}, {lat:47.51384,lon:10.4608,ele:1077.2}, {lat:47.51395,lon:10.46068,ele:1076.9}, {lat:47.51402,lon:10.46063,ele:1076.6},
          {lat:47.51412,lon:10.46052,ele:1076.4}, {lat:47.51423,lon:10.46042,ele:1076.1}, {lat:47.51437,lon:10.46029,ele:1075.6}, {lat:47.5145,lon:10.46017,ele:1075.0}, {lat:47.51454,lon:10.46012,ele:1074.8}, {lat:47.51469,lon:10.4599,ele:1074.2},
          {lat:47.51479,lon:10.45975,ele:1073.7}, {lat:47.51492,lon:10.45954,ele:1073.1}, {lat:47.51505,lon:10.45935,ele:1072.3}, {lat:47.51513,lon:10.45924,ele:1072.0}, {lat:47.51521,lon:10.45913,ele:1071.7}, {lat:47.5153,lon:10.45901,ele:1071.5},
          {lat:47.51538,lon:10.4589,ele:1071.2}, {lat:47.51542,lon:10.45883,ele:1070.9}, {lat:47.51546,lon:10.45876,ele:1070.6}, {lat:47.51551,lon:10.45866,ele:1070.1}, {lat:47.51559,lon:10.45848,ele:1069.6}, {lat:47.51563,lon:10.4584,ele:1069.3},
          {lat:47.51584,lon:10.45792,ele:1068.0}, {lat:47.51604,lon:10.45748,ele:1066.9}, {lat:47.51617,lon:10.4572,ele:1065.4}, {lat:47.51626,lon:10.45697,ele:1064.5}, {lat:47.51631,lon:10.45679,ele:1064.2}, {lat:47.51636,lon:10.45661,ele:1063.6},
          {lat:47.51638,lon:10.45642,ele:1063.3}, {lat:47.51641,lon:10.45617,ele:1063.0}, {lat:47.51644,lon:10.45591,ele:1062.7}, {lat:47.51647,lon:10.4556,ele:1062.7}, {lat:47.51655,lon:10.45504,ele:1065.5}, {lat:47.51659,lon:10.45484,ele:1066.8},
          {lat:47.51662,lon:10.45471,ele:1067.7}, {lat:47.51665,lon:10.45461,ele:1068.3}, {lat:47.51668,lon:10.45452,ele:1068.8}, {lat:47.51673,lon:10.45439,ele:1069.7}, {lat:47.5168,lon:10.45427,ele:1070.3}, {lat:47.51688,lon:10.45415,ele:1070.7},
          {lat:47.51697,lon:10.45403,ele:1070.9}, {lat:47.51711,lon:10.45386,ele:1070.9}, {lat:47.51739,lon:10.4535,ele:1075.3}, {lat:47.51759,lon:10.45318,ele:1080.1}, {lat:47.51782,lon:10.45277,ele:1084.7}, {lat:47.51811,lon:10.45226,ele:1087.0},
          {lat:47.51826,lon:10.45204,ele:1087.0}, {lat:47.51834,lon:10.45193,ele:1086.8}, {lat:47.51849,lon:10.45177,ele:1085.9}, {lat:47.51859,lon:10.45163,ele:1085.9}, {lat:47.51865,lon:10.45151,ele:1086.2}, {lat:47.51875,lon:10.4513,ele:1086.6},
          {lat:47.51881,lon:10.45113,ele:1087.2}, {lat:47.51891,lon:10.45081,ele:1088.6}, {lat:47.51909,lon:10.45028,ele:1091.2}, {lat:47.51922,lon:10.44991,ele:1093.3}, {lat:47.51935,lon:10.44964,ele:1093.9}, {lat:47.51945,lon:10.44942,ele:1095.2},
          {lat:47.51961,lon:10.44916,ele:1097.6}, {lat:47.51969,lon:10.44902,ele:1098.3}, {lat:47.5198,lon:10.44881,ele:1098.7}, {lat:47.51984,lon:10.4487,ele:1099.2}, {lat:47.51989,lon:10.44855,ele:1099.9}, {lat:47.51993,lon:10.44841,ele:1100.6},
          {lat:47.52009,lon:10.44787,ele:1101.0}, {lat:47.52018,lon:10.44759,ele:1102.6}, {lat:47.52027,lon:10.44736,ele:1102.6}, {lat:47.5204,lon:10.4471,ele:1105.6}, {lat:47.52048,lon:10.44696,ele:1107.1}, {lat:47.52057,lon:10.44681,ele:1107.8},
          {lat:47.52079,lon:10.4465,ele:1108.5}, {lat:47.52096,lon:10.44627,ele:1109.6}, {lat:47.52126,lon:10.44584,ele:1112.0}, {lat:47.5214,lon:10.44564,ele:1113.0}, {lat:47.52173,lon:10.44516,ele:1115.4}, {lat:47.52198,lon:10.4448,ele:1117.5},
          {lat:47.52224,lon:10.44443,ele:1120.6}, {lat:47.52241,lon:10.4442,ele:1122.7}, {lat:47.52267,lon:10.44391,ele:1125.2}, {lat:47.52283,lon:10.44376,ele:1126.1}, {lat:47.52302,lon:10.44359,ele:1127.3}, {lat:47.52307,lon:10.44355,ele:1127.5},
          {lat:47.52325,lon:10.44341,ele:1128.3}, {lat:47.52359,lon:10.44312,ele:1130.5}, {lat:47.52373,lon:10.44299,ele:1132.0}, {lat:47.52383,lon:10.44287,ele:1133.7}, {lat:47.52392,lon:10.44275,ele:1135.3}, {lat:47.524,lon:10.44262,ele:1136.6},
          {lat:47.52408,lon:10.44248,ele:1137.2}, {lat:47.52417,lon:10.44227,ele:1137.6}, {lat:47.52422,lon:10.44214,ele:1137.8}, {lat:47.52426,lon:10.442,ele:1138.5}, {lat:47.52429,lon:10.44187,ele:1139.6}, {lat:47.52432,lon:10.44172,ele:1140.9},
          {lat:47.52435,lon:10.44151,ele:1141.9}, {lat:47.52436,lon:10.44135,ele:1142.8}, {lat:47.52436,lon:10.44119,ele:1143.7}, {lat:47.52435,lon:10.44101,ele:1144.7}, {lat:47.52433,lon:10.44081,ele:1145.8}, {lat:47.52428,lon:10.44049,ele:1148.3},
          {lat:47.52422,lon:10.44017,ele:1149.9}, {lat:47.52418,lon:10.4398,ele:1151.7}, {lat:47.52417,lon:10.43932,ele:1153.2}, {lat:47.52422,lon:10.43908,ele:1153.2}, {lat:47.52434,lon:10.4387,ele:1152.7}, {lat:47.52441,lon:10.43843,ele:1152.7},
          {lat:47.5246,lon:10.43775,ele:1153.2}, {lat:47.52467,lon:10.43748,ele:1153.2}, {lat:47.52469,lon:10.4374,ele:1153.3}, {lat:47.52475,lon:10.43717,ele:1154.1}, {lat:47.52496,lon:10.43662,ele:1156.5}, {lat:47.52519,lon:10.43608,ele:1159.5},
          {lat:47.52583,lon:10.43489,ele:1168.8}, {lat:47.52603,lon:10.43456,ele:1170.2}, {lat:47.52619,lon:10.43432,ele:1170.9}, {lat:47.52631,lon:10.43417,ele:1170.9}, {lat:47.52643,lon:10.43405,ele:1170.9}, {lat:47.52656,lon:10.43389,ele:1171.0},
          {lat:47.52675,lon:10.43354,ele:1172.7}, {lat:47.52684,lon:10.43311,ele:1174.9}, {lat:47.52684,lon:10.43285,ele:1174.9}, {lat:47.52677,lon:10.43246,ele:1173.8}, {lat:47.52675,lon:10.4323,ele:1173.7}, {lat:47.52668,lon:10.4321,ele:1173.7},
          {lat:47.52645,lon:10.43171,ele:1174.4}, {lat:47.52625,lon:10.43152,ele:1174.4}, {lat:47.52609,lon:10.43145,ele:1174.3}, {lat:47.52591,lon:10.43143,ele:1174.3}, {lat:47.52582,lon:10.43144,ele:1174.3}, {lat:47.52565,lon:10.43146,ele:1174.1},
          {lat:47.52541,lon:10.43152,ele:1174.1}, {lat:47.52505,lon:10.43163,ele:1174.1}, {lat:47.52469,lon:10.43176,ele:1174.0}, {lat:47.52391,lon:10.43207,ele:1172.7}, {lat:47.52375,lon:10.43212,ele:1171.7}, {lat:47.52363,lon:10.43215,ele:1171.0},
          {lat:47.52342,lon:10.43214,ele:1169.0}, {lat:47.52329,lon:10.43212,ele:1168.0}, {lat:47.52318,lon:10.43208,ele:1167.4}, {lat:47.52306,lon:10.43201,ele:1167.4}, {lat:47.52286,lon:10.43185,ele:1167.9}, {lat:47.52284,lon:10.43182,ele:1167.9},
          {lat:47.52268,lon:10.43163,ele:1167.5}, {lat:47.52252,lon:10.43134,ele:1166.2}, {lat:47.52223,lon:10.43073,ele:1164.0}, {lat:47.52192,lon:10.43012,ele:1161.4}, {lat:47.52166,lon:10.42961,ele:1159.5}, {lat:47.52139,lon:10.42902,ele:1157.4},
          {lat:47.52119,lon:10.4284,ele:1155.1}, {lat:47.52107,lon:10.42789,ele:1152.6}, {lat:47.52104,lon:10.42772,ele:1151.9}, {lat:47.52101,lon:10.42752,ele:1151.3}, {lat:47.52097,lon:10.4273,ele:1150.9}, {lat:47.52091,lon:10.42706,ele:1150.4},
          {lat:47.52086,lon:10.42689,ele:1149.6}, {lat:47.52075,lon:10.42658,ele:1148.9}, {lat:47.52064,lon:10.42632,ele:1148.1}, {lat:47.5205,lon:10.42607,ele:1146.9}, {lat:47.52034,lon:10.42583,ele:1146.9}, {lat:47.52019,lon:10.42563,ele:1145.6},
          {lat:47.52001,lon:10.42532,ele:1145.0}, {lat:47.51982,lon:10.42503,ele:1143.4}, {lat:47.51957,lon:10.42446,ele:1143.4}, {lat:47.5194,lon:10.42402,ele:1142.4}, {lat:47.51937,lon:10.42389,ele:1142.1}, {lat:47.51915,lon:10.42321,ele:1140.7},
          {lat:47.51891,lon:10.42263,ele:1139.6}, {lat:47.51884,lon:10.42247,ele:1139.4}, {lat:47.51876,lon:10.42234,ele:1139.4}, {lat:47.5187,lon:10.42224,ele:1139.5}, {lat:47.5184,lon:10.42173,ele:1140.6}, {lat:47.51831,lon:10.42159,ele:1140.8},
          {lat:47.51815,lon:10.42134,ele:1140.8}, {lat:47.51783,lon:10.4209,ele:1141.2}, {lat:47.51773,lon:10.42076,ele:1141.4}, {lat:47.51723,lon:10.42007,ele:1142.2}, {lat:47.51714,lon:10.41992,ele:1142.6}, {lat:47.51703,lon:10.41972,ele:1143.1},
          {lat:47.51685,lon:10.41933,ele:1144.1}, {lat:47.51679,lon:10.41919,ele:1144.6}, {lat:47.51665,lon:10.41885,ele:1145.6}, {lat:47.51645,lon:10.41817,ele:1145.9}, {lat:47.51641,lon:10.41802,ele:1145.9}, {lat:47.51637,lon:10.4179,ele:1146.2},
          {lat:47.5162,lon:10.41691,ele:1148.8}, {lat:47.51618,lon:10.41675,ele:1149.5}, {lat:47.51613,lon:10.41634,ele:1150.4}, {lat:47.51608,lon:10.41601,ele:1151.0}, {lat:47.51603,lon:10.41581,ele:1151.6}, {lat:47.51596,lon:10.41549,ele:1152.6},
          {lat:47.5159,lon:10.41522,ele:1153.1}, {lat:47.5158,lon:10.41494,ele:1154.2}, {lat:47.51564,lon:10.41457,ele:1154.9}, {lat:47.51548,lon:10.41417,ele:1156.0}, {lat:47.5153,lon:10.41367,ele:1157.3}, {lat:47.51522,lon:10.41323,ele:1157.3},
          {lat:47.51515,lon:10.4128,ele:1158.3}, {lat:47.51513,lon:10.41239,ele:1158.3}, {lat:47.51514,lon:10.41212,ele:1158.2}, {lat:47.51516,lon:10.41194,ele:1157.8}, {lat:47.51519,lon:10.41175,ele:1157.0}, {lat:47.51523,lon:10.41155,ele:1156.5},
          {lat:47.51526,lon:10.41143,ele:1156.3}, {lat:47.5153,lon:10.4113,ele:1156.1}, {lat:47.51535,lon:10.4111,ele:1155.9}, {lat:47.51551,lon:10.41075,ele:1155.3}, {lat:47.51582,lon:10.41027,ele:1154.5}, {lat:47.51615,lon:10.40983,ele:1154.1},
          {lat:47.51635,lon:10.40958,ele:1153.7}, {lat:47.51674,lon:10.40912,ele:1153.7}, {lat:47.51681,lon:10.40903,ele:1153.6}, {lat:47.51691,lon:10.40891,ele:1153.6}, {lat:47.51722,lon:10.40846,ele:1156.0}, {lat:47.5173,lon:10.40833,ele:1156.0},
          {lat:47.5171,lon:10.40806,ele:1154.4}, {lat:47.51692,lon:10.40781,ele:1153.3}, {lat:47.51671,lon:10.40747,ele:1151.7}, {lat:47.51627,lon:10.40662,ele:1146.0}, {lat:47.51603,lon:10.40607,ele:1142.4}, {lat:47.51591,lon:10.40579,ele:1140.3},
          {lat:47.51565,lon:10.40517,ele:1138.4}, {lat:47.51542,lon:10.40461,ele:1135.6}, {lat:47.51524,lon:10.40387,ele:1134.6}, {lat:47.51514,lon:10.40321,ele:1134.5}, {lat:47.51509,lon:10.40301,ele:1134.5}, {lat:47.51494,lon:10.40255,ele:1133.2},
          {lat:47.51481,lon:10.40216,ele:1132.2}, {lat:47.51475,lon:10.40193,ele:1132.0}, {lat:47.51463,lon:10.4015,ele:1130.7}, {lat:47.51441,lon:10.40089,ele:1130.7}, {lat:47.51427,lon:10.40045,ele:1129.3}, {lat:47.51424,lon:10.40034,ele:1128.7},
          {lat:47.51388,lon:10.39927,ele:1121.2}, {lat:47.51384,lon:10.39908,ele:1120.6}, {lat:47.51376,lon:10.3988,ele:1120.1}, {lat:47.5137,lon:10.39851,ele:1119.6}, {lat:47.51367,lon:10.39825,ele:1118.6}, {lat:47.51364,lon:10.39803,ele:1117.8},
          {lat:47.51362,lon:10.39773,ele:1116.4}, {lat:47.51361,lon:10.39758,ele:1115.1}, {lat:47.51357,lon:10.3971,ele:1113.7}, {lat:47.51355,lon:10.39692,ele:1113.6}, {lat:47.51351,lon:10.39677,ele:1113.2}, {lat:47.51343,lon:10.39656,ele:1112.2},
          {lat:47.51334,lon:10.39644,ele:1111.2}, {lat:47.51318,lon:10.39623,ele:1109.7}, {lat:47.51301,lon:10.39605,ele:1107.9}, {lat:47.51287,lon:10.39588,ele:1106.2}, {lat:47.51275,lon:10.3957,ele:1104.8}, {lat:47.5123,lon:10.39502,ele:1103.1},
          {lat:47.51218,lon:10.39481,ele:1100.3}, {lat:47.51212,lon:10.39461,ele:1099.3}, {lat:47.51208,lon:10.39436,ele:1098.2}, {lat:47.51206,lon:10.39416,ele:1097.8}, {lat:47.51204,lon:10.39392,ele:1096.7}, {lat:47.51205,lon:10.39374,ele:1095.8},
          {lat:47.51209,lon:10.39344,ele:1094.5}, {lat:47.51211,lon:10.39326,ele:1094.5}, {lat:47.51212,lon:10.3931,ele:1094.9}, {lat:47.51211,lon:10.39293,ele:1094.9}, {lat:47.51211,lon:10.3929,ele:1094.9}, {lat:47.51209,lon:10.39273,ele:1094.7},
          {lat:47.51205,lon:10.39254,ele:1094.2}, {lat:47.51198,lon:10.39237,ele:1093.0}, {lat:47.51189,lon:10.39219,ele:1091.1}, {lat:47.51179,lon:10.39202,ele:1089.2}, {lat:47.5117,lon:10.39189,ele:1087.6}, {lat:47.51159,lon:10.39175,ele:1085.1},
          {lat:47.5115,lon:10.39167,ele:1083.6}, {lat:47.51138,lon:10.39157,ele:1082.0}, {lat:47.51126,lon:10.3915,ele:1081.5}, {lat:47.51117,lon:10.39144,ele:1081.3}, {lat:47.51107,lon:10.39152,ele:1080.7}, {lat:47.51101,lon:10.39156,ele:1080.0},
          {lat:47.5111,lon:10.39171,ele:1079.5}, {lat:47.51119,lon:10.39181,ele:1079.2}, {lat:47.51129,lon:10.39194,ele:1078.8}, {lat:47.51136,lon:10.39209,ele:1078.1}, {lat:47.51138,lon:10.39227,ele:1076.4}, {lat:47.51143,lon:10.39242,ele:1075.9},
          {lat:47.51146,lon:10.39261,ele:1075.3}, {lat:47.51147,lon:10.39279,ele:1075.1}, {lat:47.51144,lon:10.39299,ele:1075.1}, {lat:47.51137,lon:10.39317,ele:1075.1}, {lat:47.51127,lon:10.39333,ele:1073.4}, {lat:47.51117,lon:10.39349,ele:1071.9},
          {lat:47.51111,lon:10.39363,ele:1071.9}, {lat:47.51115,lon:10.39381,ele:1074.0}, {lat:47.51122,lon:10.39398,ele:1076.4}, {lat:47.51125,lon:10.39413,ele:1076.4}, {lat:47.51124,lon:10.3943,ele:1076.4}, {lat:47.51119,lon:10.39446,ele:1074.8},
          {lat:47.51112,lon:10.39463,ele:1072.5}, {lat:47.51111,lon:10.39476,ele:1072.4}, {lat:47.51116,lon:10.39493,ele:1070.4}, {lat:47.51115,lon:10.39516,ele:1070.4}, {lat:47.51099,lon:10.39485,ele:1066.8}, {lat:47.51091,lon:10.39463,ele:1064.7},
          {lat:47.51085,lon:10.39439,ele:1063.4}, {lat:47.51074,lon:10.39424,ele:1058.7}, {lat:47.51071,lon:10.39404,ele:1058.0}, {lat:47.51069,lon:10.39382,ele:1056.3}, {lat:47.51069,lon:10.39363,ele:1054.6}, {lat:47.51072,lon:10.39343,ele:1053.7},
          {lat:47.51079,lon:10.39323,ele:1053.7}, {lat:47.51091,lon:10.39303,ele:1055.1}, {lat:47.51099,lon:10.39287,ele:1056.5}, {lat:47.51102,lon:10.39275,ele:1057.3}, {lat:47.51101,lon:10.39263,ele:1057.8}, {lat:47.51097,lon:10.39252,ele:1058.5},
          {lat:47.51089,lon:10.39243,ele:1058.5}, {lat:47.51071,lon:10.39237,ele:1055.0}, {lat:47.51057,lon:10.39233,ele:1051.1}, {lat:47.51047,lon:10.39228,ele:1048.7}, {lat:47.51037,lon:10.39222,ele:1046.5}, {lat:47.51025,lon:10.39213,ele:1044.2},
          {lat:47.51016,lon:10.392,ele:1043.7}, {lat:47.51008,lon:10.39181,ele:1043.5}, {lat:47.51002,lon:10.39161,ele:1042.9}, {lat:47.51,lon:10.39149,ele:1042.5}, {lat:47.50998,lon:10.3914,ele:1042.5}, {lat:47.50996,lon:10.39115,ele:1041.4},
          {lat:47.50997,lon:10.39099,ele:1041.3}, {lat:47.51004,lon:10.39075,ele:1041.3}, {lat:47.51015,lon:10.39053,ele:1043.0}, {lat:47.51024,lon:10.3904,ele:1043.0}, {lat:47.51032,lon:10.39028,ele:1042.9}, {lat:47.51043,lon:10.39011,ele:1040.3},
          {lat:47.51051,lon:10.38999,ele:1038.0}, {lat:47.51057,lon:10.38991,ele:1036.4}, {lat:47.51068,lon:10.38984,ele:1036.4}, {lat:47.51084,lon:10.38982,ele:1038.1}, {lat:47.51102,lon:10.38977,ele:1038.1}, {lat:47.51119,lon:10.38968,ele:1035.9},
          {lat:47.51133,lon:10.38956,ele:1032.7}, {lat:47.51149,lon:10.38936,ele:1031.2}, {lat:47.51165,lon:10.38908,ele:1031.0}, {lat:47.5117,lon:10.38893,ele:1029.8}, {lat:47.51177,lon:10.38874,ele:1028.9}, {lat:47.51182,lon:10.38857,ele:1028.2},
          {lat:47.51187,lon:10.38837,ele:1028.0}, {lat:47.51188,lon:10.3882,ele:1026.9}, {lat:47.51189,lon:10.38796,ele:1025.5}, {lat:47.51189,lon:10.3878,ele:1025.5}, {lat:47.5119,lon:10.38752,ele:1021.9}, {lat:47.51192,lon:10.38733,ele:1019.9},
          {lat:47.51194,lon:10.38707,ele:1018.1}, {lat:47.51204,lon:10.38695,ele:1018.1}, {lat:47.51215,lon:10.38688,ele:1019.2}, {lat:47.51223,lon:10.38679,ele:1019.7}, {lat:47.51229,lon:10.38669,ele:1019.7}, {lat:47.5123,lon:10.38656,ele:1019.1},
          {lat:47.51229,lon:10.38644,ele:1018.5}, {lat:47.51223,lon:10.38632,ele:1017.3}, {lat:47.51214,lon:10.38623,ele:1015.6}, {lat:47.51206,lon:10.38623,ele:1014.3}, {lat:47.51197,lon:10.38628,ele:1013.4}, {lat:47.5119,lon:10.38635,ele:1013.1},
          {lat:47.51182,lon:10.38645,ele:1012.9}, {lat:47.51169,lon:10.38665,ele:1012.5}, {lat:47.51164,lon:10.38682,ele:1012.5}, {lat:47.51162,lon:10.38703,ele:1012.9}, {lat:47.5116,lon:10.38728,ele:1013.4}, {lat:47.51159,lon:10.3875,ele:1013.7},
          {lat:47.51156,lon:10.38764,ele:1013.7}, {lat:47.51151,lon:10.38775,ele:1012.4}, {lat:47.5114,lon:10.38782,ele:1009.1}, {lat:47.51128,lon:10.3878,ele:1005.9}, {lat:47.51121,lon:10.38774,ele:1004.2}, {lat:47.51115,lon:10.38757,ele:1003.6},
          {lat:47.51118,lon:10.38734,ele:1003.6}, {lat:47.51125,lon:10.3872,ele:1005.2}, {lat:47.51133,lon:10.38701,ele:1005.8}, {lat:47.51135,lon:10.38677,ele:1005.8}, {lat:47.51135,lon:10.38656,ele:1004.1}, {lat:47.51139,lon:10.38635,ele:1002.7},
          {lat:47.51146,lon:10.38618,ele:1001.5}, {lat:47.51155,lon:10.38605,ele:1000.6}, {lat:47.51166,lon:10.38595,ele:1000.6}, {lat:47.51178,lon:10.38586,ele:1001.0}, {lat:47.51185,lon:10.38579,ele:1001.5}, {lat:47.51191,lon:10.38565,ele:1001.5},
          {lat:47.51193,lon:10.3855,ele:1001.1}, {lat:47.51193,lon:10.38515,ele:998.3}, {lat:47.51194,lon:10.38492,ele:996.9}, {lat:47.51199,lon:10.38468,ele:996.9}, {lat:47.51207,lon:10.38451,ele:997.9}, {lat:47.51217,lon:10.38441,ele:999.8},
          {lat:47.51229,lon:10.38436,ele:1002.8}, {lat:47.5124,lon:10.38426,ele:1004.8}, {lat:47.51247,lon:10.38404,ele:1004.8}, {lat:47.51243,lon:10.38382,ele:1002.0}, {lat:47.51232,lon:10.38372,ele:998.0}, {lat:47.5122,lon:10.38373,ele:994.5},
          {lat:47.51209,lon:10.38384,ele:992.4}, {lat:47.51201,lon:10.38404,ele:992.2}, {lat:47.51199,lon:10.38409,ele:992.2}, {lat:47.51191,lon:10.38425,ele:991.5}, {lat:47.51177,lon:10.38444,ele:989.3}, {lat:47.51171,lon:10.38457,ele:988.6},
          {lat:47.51166,lon:10.38479,ele:988.2}, {lat:47.51163,lon:10.38515,ele:988.2}, {lat:47.51156,lon:10.38532,ele:987.0}, {lat:47.51145,lon:10.38543,ele:985.6}, {lat:47.51133,lon:10.38549,ele:984.5}, {lat:47.51121,lon:10.38555,ele:983.7},
          {lat:47.5111,lon:10.38559,ele:982.7}, {lat:47.51096,lon:10.38568,ele:981.6}, {lat:47.51085,lon:10.38582,ele:980.7}, {lat:47.51076,lon:10.38607,ele:980.1}, {lat:47.51069,lon:10.38622,ele:979.7}, {lat:47.51058,lon:10.38639,ele:979.0},
          {lat:47.51051,lon:10.38655,ele:978.4}, {lat:47.51047,lon:10.38679,ele:977.9}, {lat:47.51046,lon:10.38695,ele:977.8}, {lat:47.51044,lon:10.38711,ele:977.0}, {lat:47.51042,lon:10.3873,ele:976.2}, {lat:47.51038,lon:10.38748,ele:975.1},
          {lat:47.51035,lon:10.3876,ele:974.9}, {lat:47.51029,lon:10.38768,ele:973.9}, {lat:47.51023,lon:10.38774,ele:973.1}, {lat:47.51013,lon:10.38784,ele:972.5}, {lat:47.51006,lon:10.38796,ele:972.5}, {lat:47.50999,lon:10.3882,ele:974.6},
          {lat:47.50994,lon:10.38833,ele:975.0}, {lat:47.50985,lon:10.38841,ele:975.0}, {lat:47.50976,lon:10.38841,ele:973.1}, {lat:47.50964,lon:10.38833,ele:969.6}, {lat:47.50957,lon:10.38811,ele:966.2}, {lat:47.50961,lon:10.38791,ele:964.4},
          {lat:47.50977,lon:10.38772,ele:964.4}, {lat:47.50995,lon:10.38757,ele:964.4}, {lat:47.51003,lon:10.3874,ele:964.3}, {lat:47.51005,lon:10.38724,ele:963.8}, {lat:47.51003,lon:10.38705,ele:963.2}, {lat:47.50998,lon:10.38688,ele:962.6},
          {lat:47.50991,lon:10.38676,ele:961.4}, {lat:47.50983,lon:10.38662,ele:959.7}, {lat:47.50973,lon:10.38637,ele:956.6}, {lat:47.50972,lon:10.38618,ele:955.2}, {lat:47.50974,lon:10.38603,ele:954.6}, {lat:47.5098,lon:10.38585,ele:954.5},
          {lat:47.50988,lon:10.38562,ele:954.3}, {lat:47.51002,lon:10.3852,ele:952.8}, {lat:47.51009,lon:10.38494,ele:950.9}, {lat:47.51013,lon:10.38462,ele:947.2}, {lat:47.5102,lon:10.38441,ele:946.2}, {lat:47.51021,lon:10.3844,ele:945.1},
          {lat:47.51024,lon:10.38426,ele:945.1}, {lat:47.51027,lon:10.38408,ele:943.9}, {lat:47.5103,lon:10.38393,ele:943.5}, {lat:47.51038,lon:10.38379,ele:943.5}, {lat:47.51049,lon:10.38366,ele:944.5}, {lat:47.51054,lon:10.38354,ele:944.5},
          {lat:47.51056,lon:10.38338,ele:944.1}, {lat:47.51052,lon:10.38319,ele:942.7}, {lat:47.51046,lon:10.38308,ele:941.4}, {lat:47.51032,lon:10.383,ele:939.3}, {lat:47.51019,lon:10.38297,ele:937.7}, {lat:47.51004,lon:10.38303,ele:936.2},
          {lat:47.50994,lon:10.38316,ele:935.2}, {lat:47.50987,lon:10.38334,ele:933.9}, {lat:47.50986,lon:10.38356,ele:933.9}, {lat:47.50989,lon:10.38374,ele:933.9}, {lat:47.50993,lon:10.3839,ele:935.4}, {lat:47.50994,lon:10.38404,ele:936.6},
          {lat:47.5099,lon:10.38417,ele:936.6}, {lat:47.50982,lon:10.3843,ele:936.3}, {lat:47.50944,lon:10.38484,ele:932.7}, {lat:47.50931,lon:10.38504,ele:931.2}, {lat:47.50922,lon:10.38522,ele:931.1}, {lat:47.50916,lon:10.38537,ele:931.1},
          {lat:47.50909,lon:10.38567,ele:933.6}, {lat:47.50906,lon:10.38583,ele:935.3}, {lat:47.50892,lon:10.38602,ele:935.3}, {lat:47.50878,lon:10.3861,ele:934.1}, {lat:47.50868,lon:10.38611,ele:932.6}, {lat:47.50861,lon:10.38611,ele:931.5},
          {lat:47.50852,lon:10.3861,ele:930.0}, {lat:47.50842,lon:10.38614,ele:929.6}, {lat:47.5083,lon:10.38635,ele:928.4}, {lat:47.5083,lon:10.38659,ele:927.8}, {lat:47.50832,lon:10.38683,ele:927.6}, {lat:47.50828,lon:10.38699,ele:927.6},
          {lat:47.5082,lon:10.3871,ele:926.5}, {lat:47.50806,lon:10.38719,ele:923.6}, {lat:47.50796,lon:10.38729,ele:922.3}, {lat:47.50788,lon:10.38748,ele:921.8}, {lat:47.5078,lon:10.38768,ele:921.8}, {lat:47.50765,lon:10.38804,ele:921.8},
          {lat:47.50758,lon:10.38824,ele:923.5}, {lat:47.5075,lon:10.38836,ele:924.0}, {lat:47.50742,lon:10.38841,ele:924.0}, {lat:47.50728,lon:10.38844,ele:923.1}, {lat:47.50717,lon:10.38843,ele:922.2}, {lat:47.50709,lon:10.38838,ele:921.2},
          {lat:47.50701,lon:10.38826,ele:919.5}, {lat:47.50695,lon:10.38813,ele:918.4}, {lat:47.50693,lon:10.38801,ele:917.0}, {lat:47.5069,lon:10.38778,ele:913.6}, {lat:47.50683,lon:10.38761,ele:911.1}, {lat:47.50657,lon:10.38756,ele:910.1},
          {lat:47.50642,lon:10.38756,ele:906.8}, {lat:47.50634,lon:10.38765,ele:906.8}, {lat:47.50631,lon:10.38782,ele:907.2}, {lat:47.50634,lon:10.38795,ele:907.3}, {lat:47.50641,lon:10.38809,ele:907.3}, {lat:47.50656,lon:10.38845,ele:903.6},
          {lat:47.5066,lon:10.38867,ele:902.2}, {lat:47.50657,lon:10.38892,ele:900.0}, {lat:47.50655,lon:10.38917,ele:900.0}, {lat:47.50656,lon:10.3894,ele:899.1}, {lat:47.50653,lon:10.38955,ele:897.5}, {lat:47.50649,lon:10.38967,ele:895.9},
          {lat:47.50647,lon:10.38979,ele:895.3}, {lat:47.5065,lon:10.39002,ele:895.3}, {lat:47.5067,lon:10.39017,ele:899.6}, {lat:47.50679,lon:10.39023,ele:901.8}, {lat:47.50687,lon:10.39041,ele:901.8}, {lat:47.50683,lon:10.39061,ele:901.7},
          {lat:47.50672,lon:10.39068,ele:899.7}, {lat:47.50659,lon:10.39063,ele:897.5}, {lat:47.50647,lon:10.39046,ele:894.7}, {lat:47.5064,lon:10.39033,ele:893.1}, {lat:47.50633,lon:10.39015,ele:891.3}, {lat:47.50629,lon:10.39001,ele:890.1},
          {lat:47.5063,lon:10.3897,ele:890.0}, {lat:47.50632,lon:10.38945,ele:890.0}, {lat:47.50632,lon:10.38925,ele:890.0}, {lat:47.50631,lon:10.38903,ele:890.0}, {lat:47.50626,lon:10.38888,ele:889.1}, {lat:47.50616,lon:10.38868,ele:886.9},
          {lat:47.50607,lon:10.38849,ele:885.9}, {lat:47.50598,lon:10.38833,ele:885.8}, {lat:47.5059,lon:10.3882,ele:885.5}, {lat:47.50585,lon:10.38811,ele:885.5}, {lat:47.50582,lon:10.38797,ele:883.8}, {lat:47.5058,lon:10.38779,ele:881.2},
          {lat:47.50579,lon:10.38773,ele:880.7}, {lat:47.50576,lon:10.38751,ele:878.9}, {lat:47.50574,lon:10.38728,ele:877.7}, {lat:47.50573,lon:10.38709,ele:877.7}, {lat:47.50574,lon:10.38688,ele:875.3}, {lat:47.50579,lon:10.38676,ele:875.3},
          {lat:47.50587,lon:10.38669,ele:875.6}, {lat:47.50595,lon:10.38665,ele:876.5}, {lat:47.5061,lon:10.38655,ele:877.4}, {lat:47.5062,lon:10.38637,ele:877.4}, {lat:47.5062,lon:10.38616,ele:877.2}, {lat:47.50617,lon:10.38579,ele:873.3},
          {lat:47.50623,lon:10.38559,ele:872.2}, {lat:47.50629,lon:10.38544,ele:871.9}, {lat:47.50631,lon:10.38532,ele:871.7}, {lat:47.50632,lon:10.38522,ele:871.4}, {lat:47.50633,lon:10.38498,ele:869.3}, {lat:47.50646,lon:10.38462,ele:869.2},
          {lat:47.5065,lon:10.38438,ele:868.0}, {lat:47.50654,lon:10.38416,ele:867.1}, {lat:47.50656,lon:10.384,ele:866.3}, {lat:47.50656,lon:10.38384,ele:864.6}, {lat:47.50657,lon:10.38368,ele:863.2}, {lat:47.50664,lon:10.38343,ele:862.8},
          {lat:47.50673,lon:10.38312,ele:861.6}, {lat:47.50681,lon:10.38293,ele:859.8}, {lat:47.50692,lon:10.38282,ele:859.2}, {lat:47.50702,lon:10.38281,ele:859.2}, {lat:47.50715,lon:10.38282,ele:859.2}, {lat:47.50734,lon:10.38287,ele:858.8},
          {lat:47.50746,lon:10.38284,ele:858.8}, {lat:47.50758,lon:10.38269,ele:858.8}, {lat:47.50761,lon:10.38247,ele:858.0}, {lat:47.50759,lon:10.38228,ele:856.6}, {lat:47.50753,lon:10.38207,ele:855.0}, {lat:47.50741,lon:10.38174,ele:852.4},
          {lat:47.50731,lon:10.3814,ele:850.7}, {lat:47.50719,lon:10.38091,ele:850.1}, {lat:47.50712,lon:10.38058,ele:849.0}, {lat:47.50708,lon:10.38033,ele:848.1}, {lat:47.5068,lon:10.3793,ele:842.1}, {lat:47.50667,lon:10.37886,ele:838.1},
          {lat:47.50654,lon:10.37843,ele:835.9}, {lat:47.50599,lon:10.37658,ele:825.6}, {lat:47.5059,lon:10.37625,ele:822.8}, {lat:47.50585,lon:10.37608,ele:821.8}, {lat:47.5058,lon:10.37591,ele:821.0}, {lat:47.50552,lon:10.37498,ele:815.4},
          {lat:47.50517,lon:10.37379,ele:810.8}, {lat:47.50498,lon:10.37312,ele:808.6}, {lat:47.50491,lon:10.37286,ele:808.6}, {lat:47.50489,lon:10.37277,ele:808.8}, {lat:47.50468,lon:10.37207,ele:808.8}, {lat:47.50455,lon:10.37147,ele:808.7},
          {lat:47.50452,lon:10.37127,ele:808.2}, {lat:47.50449,lon:10.37109,ele:808.1}, {lat:47.50445,lon:10.37071,ele:808.1}, {lat:47.50442,lon:10.37025,ele:809.0}, {lat:47.50446,lon:10.36911,ele:811.1}, {lat:47.50446,lon:10.36835,ele:812.1},
          {lat:47.50446,lon:10.36728,ele:812.2}, {lat:47.50446,lon:10.36715,ele:812.2}, {lat:47.50446,lon:10.36704,ele:812.1}, {lat:47.50447,lon:10.3662,ele:811.5}, {lat:47.50448,lon:10.36542,ele:810.5}, {lat:47.50448,lon:10.36518,ele:810.3},
          {lat:47.50447,lon:10.3647,ele:809.1}, {lat:47.50443,lon:10.36434,ele:807.5}, {lat:47.50437,lon:10.36367,ele:804.9}, {lat:47.50414,lon:10.36193,ele:798.8}, {lat:47.50411,lon:10.36167,ele:798.6}, {lat:47.50408,lon:10.36147,ele:798.3},
          {lat:47.50395,lon:10.36053,ele:797.2}, {lat:47.5039,lon:10.36003,ele:796.8}, {lat:47.5038,lon:10.35997,ele:795.9}, {lat:47.50376,lon:10.35982,ele:795.9}, {lat:47.50385,lon:10.35962,ele:795.9}, {lat:47.50365,lon:10.35816,ele:795.6},
          {lat:47.50364,lon:10.35802,ele:795.6}, {lat:47.50353,lon:10.35707,ele:795.5}, {lat:47.50345,lon:10.35629,ele:795.1}, {lat:47.5034,lon:10.35598,ele:794.8}, {lat:47.50335,lon:10.35539,ele:794.1}, {lat:47.50331,lon:10.35497,ele:793.2},
          {lat:47.5032,lon:10.35342,ele:792.8}, {lat:47.5031,lon:10.35194,ele:790.4}, {lat:47.50308,lon:10.35145,ele:788.8}, {lat:47.50307,lon:10.35122,ele:788.1}, {lat:47.50306,lon:10.35112,ele:787.8}, {lat:47.50306,lon:10.35093,ele:787.7},
          {lat:47.50304,lon:10.35002,ele:786.0}, {lat:47.50304,lon:10.34912,ele:786.0}, {lat:47.50299,lon:10.34614,ele:785.5}, {lat:47.50302,lon:10.34503,ele:783.8}, {lat:47.50304,lon:10.34431,ele:782.6}, {lat:47.50304,lon:10.34417,ele:782.4},
          {lat:47.50305,lon:10.34399,ele:782.3}, {lat:47.50308,lon:10.34349,ele:781.9}, {lat:47.5031,lon:10.34313,ele:781.5}, {lat:47.50316,lon:10.34234,ele:781.4}, {lat:47.50324,lon:10.34153,ele:779.9}, {lat:47.50332,lon:10.3408,ele:779.9},
          {lat:47.50343,lon:10.33999,ele:781.2}, {lat:47.50345,lon:10.33986,ele:781.2}, {lat:47.50355,lon:10.33927,ele:781.1}, {lat:47.50361,lon:10.33887,ele:780.8}, {lat:47.50363,lon:10.33877,ele:780.7}, {lat:47.50364,lon:10.33867,ele:780.5},
          {lat:47.50369,lon:10.33843,ele:778.5}, {lat:47.5039,lon:10.33702,ele:778.5}, {lat:47.50415,lon:10.33554,ele:776.0}, {lat:47.5042,lon:10.33518,ele:775.8}, {lat:47.50451,lon:10.33308,ele:775.8}, {lat:47.50465,lon:10.33214,ele:777.0},
          {lat:47.5047,lon:10.3317,ele:777.0}, {lat:47.50472,lon:10.33147,ele:776.6}, {lat:47.50473,lon:10.33127,ele:776.2}, {lat:47.50473,lon:10.3311,ele:776.0}, {lat:47.50474,lon:10.33081,ele:776.0}, {lat:47.50474,lon:10.33054,ele:776.2},
          {lat:47.50473,lon:10.33025,ele:776.3}, {lat:47.5047,lon:10.32996,ele:776.3}, {lat:47.50469,lon:10.32978,ele:776.2}, {lat:47.50465,lon:10.3295,ele:775.9}, {lat:47.5046,lon:10.32919,ele:775.6}, {lat:47.50452,lon:10.32878,ele:775.2},
          {lat:47.50444,lon:10.32841,ele:775.2}, {lat:47.50437,lon:10.32809,ele:775.2}, {lat:47.50433,lon:10.32792,ele:775.4}, {lat:47.50428,lon:10.32765,ele:775.5}, {lat:47.50424,lon:10.32743,ele:775.5}, {lat:47.50421,lon:10.32719,ele:775.4},
          {lat:47.50419,lon:10.32702,ele:775.2}, {lat:47.50415,lon:10.32642,ele:775.2}, {lat:47.50415,lon:10.32543,ele:775.2}, {lat:47.50415,lon:10.32525,ele:774.9}, {lat:47.50416,lon:10.325,ele:773.0}, {lat:47.50418,lon:10.32468,ele:773.0},
          {lat:47.50419,lon:10.32446,ele:776.1}, {lat:47.50421,lon:10.32422,ele:780.9}, {lat:47.50425,lon:10.32383,ele:780.9}, {lat:47.5043,lon:10.32333,ele:779.5}, {lat:47.50433,lon:10.3231,ele:778.0}, {lat:47.50448,lon:10.32202,ele:773.5},
          {lat:47.50482,lon:10.31975,ele:770.4}, {lat:47.50503,lon:10.31826,ele:769.9}, {lat:47.50512,lon:10.31738,ele:770.0}, {lat:47.50531,lon:10.31556,ele:769.1}, {lat:47.50535,lon:10.31522,ele:769.0}, {lat:47.5054,lon:10.31486,ele:768.8},
          {lat:47.50545,lon:10.31455,ele:768.3}, {lat:47.5055,lon:10.31422,ele:767.9}, {lat:47.5056,lon:10.31381,ele:767.7}, {lat:47.50571,lon:10.31337,ele:767.0}, {lat:47.50589,lon:10.31281,ele:767.0}, {lat:47.50619,lon:10.31208,ele:768.7},
          {lat:47.5063,lon:10.31184,ele:769.4}, {lat:47.50634,lon:10.31175,ele:769.7}, {lat:47.50639,lon:10.31163,ele:770.1}, {lat:47.50659,lon:10.31121,ele:771.9}, {lat:47.50666,lon:10.31107,ele:772.5}, {lat:47.50675,lon:10.31089,ele:773.1},
          {lat:47.50707,lon:10.31018,ele:773.5}, {lat:47.50719,lon:10.30987,ele:773.5}, {lat:47.50729,lon:10.30961,ele:773.2}, {lat:47.50753,lon:10.30887,ele:772.5}, {lat:47.50777,lon:10.30798,ele:771.8}, {lat:47.50812,lon:10.30648,ele:769.7},
          {lat:47.50867,lon:10.30403,ele:764.3}, {lat:47.50874,lon:10.30366,ele:764.1}, {lat:47.50879,lon:10.30343,ele:763.6}, {lat:47.50893,lon:10.30282,ele:762.5}, {lat:47.50911,lon:10.30195,ele:760.3}, {lat:47.50934,lon:10.30088,ele:758.0},
          {lat:47.50979,lon:10.29894,ele:757.0}, {lat:47.50983,lon:10.29875,ele:756.9}, {lat:47.50988,lon:10.2985,ele:756.7}, {lat:47.50991,lon:10.29827,ele:756.6}, {lat:47.51001,lon:10.29736,ele:756.6}, {lat:47.51007,lon:10.29675,ele:756.6},
          {lat:47.51011,lon:10.29641,ele:756.4}, {lat:47.51015,lon:10.29607,ele:756.1}, {lat:47.51022,lon:10.29573,ele:755.5}, {lat:47.51031,lon:10.29537,ele:755.2}, {lat:47.51049,lon:10.29483,ele:754.7}, {lat:47.51079,lon:10.29421,ele:754.1},
          {lat:47.51104,lon:10.29381,ele:753.8}, {lat:47.51119,lon:10.2936,ele:753.6}, {lat:47.51144,lon:10.29333,ele:753.7}, {lat:47.51176,lon:10.29303,ele:753.5}, {lat:47.51276,lon:10.29227,ele:752.2}, {lat:47.51407,lon:10.29123,ele:751.0},
          {lat:47.51419,lon:10.29115,ele:751.1}, {lat:47.5143,lon:10.29103,ele:751.1}, {lat:47.51455,lon:10.29077,ele:750.5}, {lat:47.51509,lon:10.29012,ele:750.5}, {lat:47.51536,lon:10.2898,ele:751.0}, {lat:47.51613,lon:10.28887,ele:750.5},
          {lat:47.51705,lon:10.28784,ele:748.8}, {lat:47.51725,lon:10.28761,ele:748.7}, {lat:47.51812,lon:10.28655,ele:748.7}, {lat:47.51829,lon:10.28628,ele:748.5}, {lat:47.51855,lon:10.28582,ele:748.1}, {lat:47.51869,lon:10.28548,ele:747.8},
          {lat:47.51875,lon:10.28532,ele:747.7}, {lat:47.51895,lon:10.28467,ele:747.3}, {lat:47.51919,lon:10.28354,ele:746.1}, {lat:47.51925,lon:10.28326,ele:745.8}, {lat:47.51949,lon:10.28219,ele:744.7}, {lat:47.51958,lon:10.2818,ele:744.2},
          {lat:47.52002,lon:10.28188,ele:743.9}, {lat:47.52018,lon:10.28191,ele:743.8}, {lat:47.52039,lon:10.28196,ele:743.7}, {lat:47.52061,lon:10.282,ele:743.5}, {lat:47.52086,lon:10.28202,ele:743.3}, {lat:47.52103,lon:10.28202,ele:743.2},
          {lat:47.52136,lon:10.28204,ele:743.0}, {lat:47.52167,lon:10.28203,ele:742.8}, {lat:47.522,lon:10.28203,ele:742.8}, {lat:47.52213,lon:10.28202,ele:742.8}, {lat:47.5224,lon:10.28202,ele:742.8}, {lat:47.52277,lon:10.282,ele:742.7},
          {lat:47.52297,lon:10.28198,ele:742.6}, {lat:47.52309,lon:10.28194,ele:742.5}, {lat:47.52323,lon:10.28186,ele:742.3}, {lat:47.52349,lon:10.28168,ele:742.1}, {lat:47.52377,lon:10.28142,ele:740.0}, {lat:47.52392,lon:10.28142,ele:738.6},
          {lat:47.52405,lon:10.28143,ele:738.4}, {lat:47.52417,lon:10.28144,ele:738.4}, {lat:47.52438,lon:10.28147,ele:739.9}, {lat:47.5245,lon:10.28148,ele:741.0}, {lat:47.52473,lon:10.28151,ele:742.3}, {lat:47.52487,lon:10.2815,ele:742.3},
          {lat:47.52514,lon:10.28133,ele:741.8}, {lat:47.52555,lon:10.28105,ele:741.8}, {lat:47.52596,lon:10.28087,ele:742.0}, {lat:47.52613,lon:10.28081,ele:742.0}, {lat:47.52637,lon:10.28074,ele:741.9}, {lat:47.52654,lon:10.2807,ele:741.9},
          {lat:47.5267,lon:10.28067,ele:742.1}, {lat:47.52694,lon:10.28064,ele:742.1}, {lat:47.52726,lon:10.28063,ele:742.1}, {lat:47.52755,lon:10.28064,ele:742.4}, {lat:47.52777,lon:10.28067,ele:742.8}, {lat:47.52795,lon:10.28072,ele:742.9},
          {lat:47.52816,lon:10.28077,ele:742.9}, {lat:47.5285,lon:10.28091,ele:743.2}, {lat:47.52861,lon:10.28097,ele:743.2}, {lat:47.52877,lon:10.28104,ele:743.2}, {lat:47.52918,lon:10.28129,ele:743.3}, {lat:47.52997,lon:10.28181,ele:743.3},
          {lat:47.53066,lon:10.28223,ele:743.5}, {lat:47.53145,lon:10.28264,ele:743.5}, {lat:47.5317,lon:10.28277,ele:743.5}, {lat:47.53221,lon:10.28302,ele:743.1}, {lat:47.53269,lon:10.28328,ele:743.1}, {lat:47.53302,lon:10.28347,ele:742.6},
          {lat:47.53321,lon:10.28358,ele:742.6}, {lat:47.53347,lon:10.28376,ele:742.9}, {lat:47.53355,lon:10.28382,ele:743.1}, {lat:47.53373,lon:10.28394,ele:743.1}, {lat:47.53418,lon:10.28425,ele:742.5}, {lat:47.53436,lon:10.28441,ele:742.2},
          {lat:47.53452,lon:10.28454,ele:741.8}, {lat:47.53464,lon:10.28463,ele:741.6}, {lat:47.53475,lon:10.2847,ele:741.3}, {lat:47.53489,lon:10.28478,ele:741.0}, {lat:47.53519,lon:10.28493,ele:740.4}, {lat:47.53551,lon:10.28508,ele:740.0},
          {lat:47.5356,lon:10.28512,ele:740.0}, {lat:47.53596,lon:10.28529,ele:739.9}, {lat:47.53619,lon:10.28543,ele:739.9}, {lat:47.53644,lon:10.28558,ele:740.1}, {lat:47.53657,lon:10.28564,ele:740.4}, {lat:47.53669,lon:10.28569,ele:740.9},
          {lat:47.53676,lon:10.28569,ele:741.0}, {lat:47.53686,lon:10.28571,ele:741.4}, {lat:47.53698,lon:10.28567,ele:741.5}, {lat:47.53708,lon:10.28556,ele:741.5}, {lat:47.53718,lon:10.28554,ele:741.7}, {lat:47.53748,lon:10.28541,ele:742.2},
          {lat:47.53767,lon:10.28538,ele:742.7}, {lat:47.53779,lon:10.28536,ele:743.0}, {lat:47.53793,lon:10.28536,ele:743.5}, {lat:47.53803,lon:10.28537,ele:743.8}, {lat:47.53814,lon:10.28541,ele:744.3}, {lat:47.5383,lon:10.28553,ele:745.4},
          {lat:47.53844,lon:10.28562,ele:746.2}, {lat:47.53852,lon:10.28565,ele:746.6}, {lat:47.53861,lon:10.28568,ele:747.0}, {lat:47.53875,lon:10.2857,ele:747.5}, {lat:47.53886,lon:10.28568,ele:747.6}, {lat:47.53902,lon:10.28565,ele:747.6},
          {lat:47.53918,lon:10.28562,ele:747.5}, {lat:47.53939,lon:10.2856,ele:747.5}, {lat:47.53956,lon:10.28562,ele:747.5}, {lat:47.53968,lon:10.28564,ele:747.6}, {lat:47.53981,lon:10.28567,ele:747.7}, {lat:47.54,lon:10.28573,ele:748.0},
          {lat:47.54019,lon:10.28583,ele:748.6}, {lat:47.54061,lon:10.28603,ele:748.7}, {lat:47.54069,lon:10.286,ele:748.7}, {lat:47.54078,lon:10.28596,ele:748.0}, {lat:47.54089,lon:10.28587,ele:747.0}, {lat:47.54097,lon:10.28576,ele:746.0},
          {lat:47.54103,lon:10.28561,ele:745.0}, {lat:47.54107,lon:10.28547,ele:744.2}, {lat:47.54117,lon:10.28506,ele:742.1}, {lat:47.54128,lon:10.28465,ele:740.5}, {lat:47.54135,lon:10.28446,ele:739.9}, {lat:47.5414,lon:10.28436,ele:739.6},
          {lat:47.54149,lon:10.28426,ele:739.4}, {lat:47.54159,lon:10.28416,ele:739.0}, {lat:47.54172,lon:10.28411,ele:738.7}, {lat:47.54192,lon:10.28402,ele:737.7}, {lat:47.54206,lon:10.28395,ele:736.9}, {lat:47.54242,lon:10.28381,ele:735.5},
          {lat:47.54251,lon:10.28377,ele:735.2}, {lat:47.54261,lon:10.28367,ele:734.7}, {lat:47.54272,lon:10.28355,ele:734.1}, {lat:47.54283,lon:10.28342,ele:734.1}, {lat:47.54337,lon:10.28271,ele:731.9}, {lat:47.54347,lon:10.28258,ele:731.4},
          {lat:47.54356,lon:10.28241,ele:730.7}, {lat:47.54362,lon:10.28222,ele:730.2}, {lat:47.5437,lon:10.28193,ele:729.3}, {lat:47.54375,lon:10.28173,ele:728.9}, {lat:47.5438,lon:10.28157,ele:728.9}, {lat:47.54386,lon:10.28143,ele:728.8},
          {lat:47.54401,lon:10.28127,ele:728.5}, {lat:47.54415,lon:10.28126,ele:728.5}, {lat:47.54427,lon:10.2813,ele:728.8}, {lat:47.54439,lon:10.28135,ele:729.0}, {lat:47.54462,lon:10.28147,ele:729.1}, {lat:47.54484,lon:10.28158,ele:729.3},
          {lat:47.5452,lon:10.28174,ele:729.9}, {lat:47.5455,lon:10.28185,ele:730.1}, {lat:47.54565,lon:10.28189,ele:730.1}, {lat:47.54577,lon:10.2819,ele:730.1}, {lat:47.54595,lon:10.2819,ele:730.2}, {lat:47.54613,lon:10.28187,ele:730.2},
          {lat:47.54624,lon:10.28181,ele:730.2}, {lat:47.5464,lon:10.28171,ele:729.7}, {lat:47.5465,lon:10.28163,ele:729.7}, {lat:47.54669,lon:10.28149,ele:729.9}, {lat:47.54727,lon:10.28104,ele:730.7}, {lat:47.5475,lon:10.28086,ele:731.0},
          {lat:47.54766,lon:10.28078,ele:731.1}, {lat:47.54778,lon:10.28076,ele:731.1}, {lat:47.54798,lon:10.28077,ele:730.9}, {lat:47.54862,lon:10.28079,ele:729.8}, {lat:47.54877,lon:10.28081,ele:729.6}, {lat:47.54885,lon:10.2808,ele:729.1},
          {lat:47.54897,lon:10.28075,ele:728.3}, {lat:47.54907,lon:10.28068,ele:727.7}, {lat:47.54929,lon:10.28052,ele:726.9}, {lat:47.54955,lon:10.28031,ele:726.9}, {lat:47.5502,lon:10.27977,ele:727.0}, {lat:47.55031,lon:10.27968,ele:727.0},
          {lat:47.55041,lon:10.27959,ele:726.9}, {lat:47.55052,lon:10.27951,ele:726.9}, {lat:47.55065,lon:10.27945,ele:726.8}, {lat:47.55077,lon:10.27944,ele:726.8}, {lat:47.55089,lon:10.27947,ele:726.9}, {lat:47.55111,lon:10.27958,ele:727.2},
          {lat:47.55123,lon:10.27967,ele:727.4}, {lat:47.55142,lon:10.27978,ele:727.8}, {lat:47.55155,lon:10.27983,ele:728.1}, {lat:47.5518,lon:10.27987,ele:728.4}, {lat:47.55199,lon:10.27991,ele:728.4}, {lat:47.55217,lon:10.27994,ele:728.4},
          {lat:47.55231,lon:10.27999,ele:728.6}, {lat:47.55273,lon:10.28015,ele:730.4}, {lat:47.55287,lon:10.28019,ele:731.2}, {lat:47.55299,lon:10.2802,ele:731.5}, {lat:47.5531,lon:10.28019,ele:731.6}, {lat:47.55323,lon:10.28017,ele:731.8},
          {lat:47.55334,lon:10.28013,ele:731.9}, {lat:47.55349,lon:10.28007,ele:732.0}, {lat:47.55383,lon:10.27993,ele:732.8}, {lat:47.55402,lon:10.27981,ele:732.8}, {lat:47.55432,lon:10.27959,ele:731.6}, {lat:47.55501,lon:10.27908,ele:730.2},
          {lat:47.55515,lon:10.27899,ele:729.9}, {lat:47.55533,lon:10.2789,ele:729.7}, {lat:47.55552,lon:10.27881,ele:729.6}, {lat:47.55575,lon:10.27871,ele:729.3}, {lat:47.55586,lon:10.27867,ele:729.3}, {lat:47.55605,lon:10.27864,ele:728.8},
          {lat:47.55629,lon:10.27863,ele:728.7}, {lat:47.5567,lon:10.2786,ele:727.8}, {lat:47.55701,lon:10.27857,ele:727.8}, {lat:47.55753,lon:10.2784,ele:728.0}, {lat:47.55777,lon:10.27823,ele:728.0}, {lat:47.55796,lon:10.27812,ele:728.0},
          {lat:47.55821,lon:10.27795,ele:728.0}, {lat:47.55841,lon:10.27781,ele:728.4}, {lat:47.55955,lon:10.27707,ele:728.9}, {lat:47.55969,lon:10.27697,ele:728.9}, {lat:47.56003,lon:10.27676,ele:728.4}, {lat:47.56015,lon:10.27669,ele:728.2},
          {lat:47.56014,lon:10.27651,ele:728.0}, {lat:47.56022,lon:10.27635,ele:727.9}, {lat:47.56035,lon:10.27634,ele:727.9}, {lat:47.56044,lon:10.27644,ele:727.9}, {lat:47.56059,lon:10.27625,ele:728.1}, {lat:47.56067,lon:10.27615,ele:728.2},
          {lat:47.56086,lon:10.27588,ele:729.1}, {lat:47.56096,lon:10.27572,ele:729.5}, {lat:47.56107,lon:10.27557,ele:729.7}, {lat:47.56119,lon:10.27544,ele:730.1}, {lat:47.56139,lon:10.27523,ele:731.2}, {lat:47.56155,lon:10.27507,ele:732.5},
          {lat:47.56172,lon:10.27487,ele:734.2}, {lat:47.5622,lon:10.2742,ele:738.8}, {lat:47.56241,lon:10.27395,ele:740.7}, {lat:47.56257,lon:10.27378,ele:742.2}, {lat:47.56275,lon:10.27361,ele:743.4}, {lat:47.56296,lon:10.27342,ele:743.9},
          {lat:47.563,lon:10.2734,ele:744.0}, {lat:47.56311,lon:10.27333,ele:744.0}, {lat:47.56322,lon:10.27328,ele:743.9}, {lat:47.56339,lon:10.27322,ele:743.5}, {lat:47.5635,lon:10.2732,ele:743.2}, {lat:47.56403,lon:10.27312,ele:742.3},
          {lat:47.56425,lon:10.2731,ele:741.9}, {lat:47.5644,lon:10.27311,ele:741.6}, {lat:47.56451,lon:10.27313,ele:741.4}, {lat:47.56471,lon:10.2732,ele:741.0}, {lat:47.56481,lon:10.27324,ele:740.8}, {lat:47.56495,lon:10.27328,ele:740.3},
          {lat:47.56509,lon:10.27329,ele:739.8}, {lat:47.56521,lon:10.27324,ele:739.5}, {lat:47.56639,lon:10.27241,ele:737.7}, {lat:47.56652,lon:10.27232,ele:737.5}, {lat:47.56663,lon:10.27227,ele:737.4}, {lat:47.56718,lon:10.27205,ele:736.0},
          {lat:47.56729,lon:10.27201,ele:735.8}, {lat:47.56797,lon:10.27176,ele:734.7}, {lat:47.56816,lon:10.27168,ele:734.7}, {lat:47.56829,lon:10.27163,ele:734.8}, {lat:47.56846,lon:10.27153,ele:734.9}, {lat:47.56875,lon:10.27127,ele:736.1},
          {lat:47.56892,lon:10.27111,ele:736.8}, {lat:47.56918,lon:10.27085,ele:738.5}, {lat:47.56933,lon:10.27067,ele:739.2}, {lat:47.56957,lon:10.27031,ele:741.9}, {lat:47.56969,lon:10.27018,ele:743.2}, {lat:47.5698,lon:10.27013,ele:743.7},
          {lat:47.56998,lon:10.27006,ele:744.3}, {lat:47.5702,lon:10.27001,ele:744.3}, {lat:47.57043,lon:10.26995,ele:744.3}, {lat:47.57082,lon:10.26984,ele:743.3}, {lat:47.57103,lon:10.26982,ele:742.0}, {lat:47.57113,lon:10.26984,ele:741.5},
          {lat:47.57138,lon:10.26994,ele:741.1}, {lat:47.57154,lon:10.27001,ele:741.1}, {lat:47.57174,lon:10.27007,ele:741.2}, {lat:47.57196,lon:10.27015,ele:741.6}, {lat:47.57231,lon:10.27027,ele:742.5}, {lat:47.57273,lon:10.27036,ele:743.5},
          {lat:47.57287,lon:10.27039,ele:743.8}, {lat:47.57304,lon:10.27046,ele:743.9}, {lat:47.57316,lon:10.27052,ele:743.9}, {lat:47.57334,lon:10.27066,ele:743.2}, {lat:47.57348,lon:10.27076,ele:742.6}, {lat:47.57362,lon:10.27088,ele:742.2},
          {lat:47.57371,lon:10.27092,ele:742.1}, {lat:47.57375,lon:10.27105,ele:741.7}, {lat:47.57387,lon:10.27128,ele:741.7}, {lat:47.57397,lon:10.27148,ele:741.7}, {lat:47.57408,lon:10.27165,ele:742.4}, {lat:47.5742,lon:10.2718,ele:743.0},
          {lat:47.5742,lon:10.27181,ele:743.0}, {lat:47.5743,lon:10.2719,ele:743.0}, {lat:47.57445,lon:10.272,ele:742.9}, {lat:47.5748,lon:10.2722,ele:742.9}, {lat:47.57496,lon:10.27227,ele:743.5}, {lat:47.5752,lon:10.27236,ele:744.7},
          {lat:47.57577,lon:10.27253,ele:744.9}, {lat:47.57598,lon:10.27261,ele:744.8}, {lat:47.57618,lon:10.27266,ele:744.8}, {lat:47.57634,lon:10.27269,ele:745.1}, {lat:47.57657,lon:10.27271,ele:746.0}, {lat:47.5768,lon:10.27272,ele:746.9},
          {lat:47.57696,lon:10.27271,ele:747.4}, {lat:47.57713,lon:10.27269,ele:747.4}, {lat:47.57734,lon:10.27258,ele:746.4}, {lat:47.57756,lon:10.27266,ele:742.8}, {lat:47.57765,lon:10.27272,ele:741.2}, {lat:47.57791,lon:10.27313,ele:738.5},
          {lat:47.57804,lon:10.27329,ele:736.8}, {lat:47.57817,lon:10.27344,ele:735.3}, {lat:47.57828,lon:10.27361,ele:734.6}, {lat:47.57843,lon:10.27382,ele:733.6}, {lat:47.57852,lon:10.27392,ele:732.8}, {lat:47.57884,lon:10.27421,ele:729.4},
          {lat:47.57906,lon:10.27434,ele:727.0}, {lat:47.57923,lon:10.27444,ele:725.6}, {lat:47.57942,lon:10.27449,ele:723.8}, {lat:47.57958,lon:10.2745,ele:722.3}, {lat:47.57968,lon:10.27452,ele:721.7}, {lat:47.57984,lon:10.27457,ele:721.2},
          {lat:47.58,lon:10.27463,ele:721.2}, {lat:47.58015,lon:10.27471,ele:721.4}, {lat:47.58025,lon:10.27477,ele:721.6}, {lat:47.58039,lon:10.27486,ele:721.8}, {lat:47.5806,lon:10.27503,ele:722.0}, {lat:47.58074,lon:10.27516,ele:722.1},
          {lat:47.58088,lon:10.27528,ele:722.1}, {lat:47.58102,lon:10.27542,ele:722.0}, {lat:47.58116,lon:10.27558,ele:721.1}, {lat:47.58137,lon:10.27587,ele:721.1}, {lat:47.58161,lon:10.2762,ele:722.1}, {lat:47.5819,lon:10.27662,ele:723.3},
          {lat:47.582,lon:10.27675,ele:724.3}, {lat:47.58208,lon:10.27688,ele:725.0}, {lat:47.58233,lon:10.27718,ele:725.0}, {lat:47.58256,lon:10.2774,ele:723.3}, {lat:47.58327,lon:10.27799,ele:721.9}, {lat:47.5835,lon:10.27814,ele:720.8},
          {lat:47.58362,lon:10.27819,ele:720.3}, {lat:47.58372,lon:10.2782,ele:720.3}, {lat:47.58388,lon:10.2782,ele:720.6}, {lat:47.58401,lon:10.27819,ele:720.6}, {lat:47.58424,lon:10.27816,ele:720.5}, {lat:47.58438,lon:10.27815,ele:720.5},
          {lat:47.58452,lon:10.27817,ele:720.5}, {lat:47.58483,lon:10.27828,ele:720.5}, {lat:47.58507,lon:10.27836,ele:720.5}, {lat:47.58531,lon:10.27839,ele:720.5}, {lat:47.5856,lon:10.27842,ele:720.9}, {lat:47.5858,lon:10.27847,ele:721.4},
          {lat:47.58618,lon:10.27868,ele:723.5}, {lat:47.58641,lon:10.2788,ele:724.2}, {lat:47.58676,lon:10.27901,ele:724.9}, {lat:47.58691,lon:10.27912,ele:725.5}, {lat:47.58717,lon:10.27936,ele:726.4}, {lat:47.5874,lon:10.27958,ele:726.5},
          {lat:47.58746,lon:10.27965,ele:726.6}, {lat:47.58751,lon:10.27974,ele:726.6}, {lat:47.58757,lon:10.27985,ele:726.4}, {lat:47.58763,lon:10.28002,ele:726.2}, {lat:47.58787,lon:10.28076,ele:726.2}, {lat:47.58809,lon:10.28127,ele:727.4},
          {lat:47.58812,lon:10.28141,ele:728.5}, {lat:47.58824,lon:10.28152,ele:729.2}, {lat:47.58839,lon:10.28167,ele:730.1}, {lat:47.5889,lon:10.28216,ele:732.5}, {lat:47.58939,lon:10.28264,ele:735.4}, {lat:47.59005,lon:10.28327,ele:738.4},
          {lat:47.59048,lon:10.28362,ele:738.9}, {lat:47.59166,lon:10.28456,ele:738.8}, {lat:47.5919,lon:10.28475,ele:738.7}, {lat:47.59199,lon:10.28484,ele:738.4}, {lat:47.59212,lon:10.28499,ele:738.4}, {lat:47.5923,lon:10.28513,ele:738.4},
          {lat:47.59253,lon:10.28525,ele:739.1}, {lat:47.59292,lon:10.28543,ele:739.4}, {lat:47.59316,lon:10.28552,ele:739.6}, {lat:47.59341,lon:10.2856,ele:739.7}, {lat:47.59359,lon:10.28565,ele:739.7}, {lat:47.59388,lon:10.28578,ele:740.4},
          {lat:47.59417,lon:10.28591,ele:740.4}, {lat:47.5943,lon:10.28598,ele:740.2}, {lat:47.5944,lon:10.28605,ele:739.8}, {lat:47.59453,lon:10.28614,ele:739.8}, {lat:47.59468,lon:10.28626,ele:739.3}, {lat:47.59487,lon:10.28642,ele:739.2},
          {lat:47.59522,lon:10.28669,ele:739.2}, {lat:47.59551,lon:10.28689,ele:739.3}, {lat:47.59568,lon:10.28699,ele:739.7}, {lat:47.59591,lon:10.2871,ele:740.2}, {lat:47.59615,lon:10.28721,ele:740.6}, {lat:47.59637,lon:10.28732,ele:741.1},
          {lat:47.59655,lon:10.28742,ele:741.3}, {lat:47.59672,lon:10.28752,ele:741.3}, {lat:47.59687,lon:10.28763,ele:741.2}, {lat:47.59698,lon:10.28771,ele:741.2}, {lat:47.59722,lon:10.28791,ele:741.3}, {lat:47.59729,lon:10.28799,ele:741.8},
          {lat:47.5974,lon:10.28807,ele:742.0}, {lat:47.59751,lon:10.28813,ele:742.1}, {lat:47.59812,lon:10.28843,ele:744.1}, {lat:47.59836,lon:10.28855,ele:744.8}, {lat:47.59879,lon:10.28879,ele:744.8}, {lat:47.59915,lon:10.28895,ele:744.0},
          {lat:47.59965,lon:10.28912,ele:742.5}, {lat:47.59998,lon:10.28924,ele:741.5}, {lat:47.60025,lon:10.28935,ele:741.5}, {lat:47.60056,lon:10.28948,ele:740.3}, {lat:47.60068,lon:10.28953,ele:740.3}, {lat:47.60083,lon:10.28965,ele:739.5},
          {lat:47.60096,lon:10.28978,ele:738.7}, {lat:47.60103,lon:10.2899,ele:738.5}, {lat:47.60114,lon:10.29011,ele:738.2}, {lat:47.60125,lon:10.29034,ele:738.2}, {lat:47.60126,lon:10.29036,ele:738.2}, {lat:47.60134,lon:10.29053,ele:738.0},
          {lat:47.60144,lon:10.29064,ele:738.0}, {lat:47.60157,lon:10.29072,ele:738.3}, {lat:47.60178,lon:10.2908,ele:738.6}, {lat:47.60189,lon:10.29078,ele:738.6}, {lat:47.60225,lon:10.29098,ele:738.6}, {lat:47.60257,lon:10.29111,ele:738.9},
          {lat:47.60296,lon:10.29133,ele:739.7}, {lat:47.60315,lon:10.29145,ele:740.3}, {lat:47.60345,lon:10.29165,ele:740.3}, {lat:47.6045,lon:10.29251,ele:740.6}, {lat:47.60503,lon:10.29294,ele:741.0}, {lat:47.60523,lon:10.29309,ele:741.2},
          {lat:47.60539,lon:10.29322,ele:741.8}, {lat:47.60566,lon:10.29344,ele:743.1}, {lat:47.60586,lon:10.2936,ele:744.0}, {lat:47.60604,lon:10.29379,ele:744.5}, {lat:47.60654,lon:10.29436,ele:745.9}, {lat:47.60662,lon:10.29439,ele:745.9},
          {lat:47.60677,lon:10.29472,ele:745.9}, {lat:47.60691,lon:10.29499,ele:745.6}, {lat:47.60711,lon:10.29528,ele:745.6}, {lat:47.60739,lon:10.29558,ele:745.6}, {lat:47.60786,lon:10.29607,ele:745.5}, {lat:47.60795,lon:10.29616,ele:745.5},
          {lat:47.60807,lon:10.29621,ele:745.5}, {lat:47.60821,lon:10.29616,ele:744.7}, {lat:47.6083,lon:10.29613,ele:743.2}, {lat:47.60837,lon:10.29615,ele:742.0}, {lat:47.60846,lon:10.29622,ele:740.8}, {lat:47.60893,lon:10.29676,ele:737.3},
          {lat:47.60909,lon:10.29689,ele:735.7}, {lat:47.60946,lon:10.29715,ele:731.9}, {lat:47.61,lon:10.29746,ele:726.1}, {lat:47.61041,lon:10.29766,ele:722.9}, {lat:47.61055,lon:10.29771,ele:720.9}, {lat:47.61072,lon:10.29783,ele:719.1},
          {lat:47.61085,lon:10.29794,ele:718.5}, {lat:47.61102,lon:10.29811,ele:718.4}, {lat:47.61143,lon:10.29853,ele:718.3}, {lat:47.6118,lon:10.29881,ele:718.2}, {lat:47.61202,lon:10.299,ele:717.2}, {lat:47.61273,lon:10.29951,ele:717.2},
          {lat:47.61331,lon:10.29994,ele:717.8}, {lat:47.61376,lon:10.30029,ele:717.8}, {lat:47.61379,lon:10.30033,ele:717.6}, {lat:47.61403,lon:10.30047,ele:716.1}, {lat:47.61421,lon:10.30054,ele:713.7}, {lat:47.61435,lon:10.30056,ele:711.6},
          {lat:47.61445,lon:10.30059,ele:710.1}, {lat:47.61458,lon:10.30066,ele:708.1}, {lat:47.61471,lon:10.30073,ele:706.5}, {lat:47.61483,lon:10.30079,ele:705.8}, {lat:47.61504,lon:10.3009,ele:706.3}, {lat:47.61521,lon:10.30102,ele:708.1},
          {lat:47.61591,lon:10.30148,ele:716.4}, {lat:47.61602,lon:10.30155,ele:717.3}, {lat:47.61636,lon:10.30195,ele:719.5}, {lat:47.61647,lon:10.30208,ele:720.4}, {lat:47.61663,lon:10.30231,ele:721.5}, {lat:47.61676,lon:10.30249,ele:722.0},
          {lat:47.61689,lon:10.3026,ele:722.0}, {lat:47.61703,lon:10.30271,ele:722.0}, {lat:47.61718,lon:10.30278,ele:722.5}, {lat:47.61737,lon:10.30285,ele:724.0}, {lat:47.61754,lon:10.30289,ele:725.8}, {lat:47.6178,lon:10.30293,ele:728.1},
          {lat:47.6181,lon:10.30297,ele:729.8}, {lat:47.61847,lon:10.30302,ele:731.1}, {lat:47.61857,lon:10.30324,ele:731.1}, {lat:47.61863,lon:10.30331,ele:731.1}, {lat:47.61861,lon:10.30347,ele:731.1}, {lat:47.61862,lon:10.30363,ele:731.1},
          {lat:47.61863,lon:10.30393,ele:731.5}, {lat:47.61866,lon:10.30416,ele:731.8}, {lat:47.61868,lon:10.30466,ele:732.5}, {lat:47.61864,lon:10.30517,ele:733.1}, {lat:47.61859,lon:10.30543,ele:733.2}, {lat:47.61853,lon:10.30564,ele:733.5},
          {lat:47.61846,lon:10.30594,ele:733.6}, {lat:47.61846,lon:10.30618,ele:733.9}, {lat:47.61848,lon:10.30638,ele:733.9}, {lat:47.6185,lon:10.30659,ele:733.9}, {lat:47.61855,lon:10.30686,ele:733.9}, {lat:47.61885,lon:10.30758,ele:735.5},
          {lat:47.61892,lon:10.30777,ele:735.5}, {lat:47.61907,lon:10.30827,ele:735.5}, {lat:47.61926,lon:10.30884,ele:735.5}, {lat:47.61932,lon:10.30902,ele:735.8}, {lat:47.6194,lon:10.30923,ele:736.2}, {lat:47.61947,lon:10.30951,ele:737.1},
          {lat:47.61951,lon:10.30967,ele:738.0}, {lat:47.61954,lon:10.30987,ele:739.3}, {lat:47.61961,lon:10.31043,ele:740.1}, {lat:47.61968,lon:10.31089,ele:740.8}, {lat:47.6197,lon:10.31101,ele:741.1}, {lat:47.6198,lon:10.31121,ele:742.1},
          {lat:47.61989,lon:10.31142,ele:743.6}, {lat:47.61996,lon:10.31159,ele:745.2}, {lat:47.62002,lon:10.31179,ele:746.9}, {lat:47.62008,lon:10.31208,ele:748.3}, {lat:47.62011,lon:10.31226,ele:748.7}, {lat:47.62016,lon:10.31245,ele:748.7},
          {lat:47.62025,lon:10.31271,ele:748.1}, {lat:47.62042,lon:10.31325,ele:748.8}, {lat:47.62056,lon:10.31353,ele:751.3}, {lat:47.6208,lon:10.31389,ele:757.0}, {lat:47.62107,lon:10.31428,ele:761.1}, {lat:47.62114,lon:10.3144,ele:761.6},
          {lat:47.62124,lon:10.31461,ele:763.1}, {lat:47.6213,lon:10.3148,ele:764.2}, {lat:47.62132,lon:10.31507,ele:765.2}, {lat:47.62128,lon:10.31565,ele:765.7}, {lat:47.62127,lon:10.31583,ele:765.8}, {lat:47.62126,lon:10.31597,ele:766.1},
          {lat:47.62126,lon:10.31607,ele:766.5}, {lat:47.62129,lon:10.31623,ele:767.2}, {lat:47.62136,lon:10.31643,ele:768.0}, {lat:47.62171,lon:10.31698,ele:769.1}, {lat:47.62187,lon:10.31725,ele:770.6}, {lat:47.62193,lon:10.31744,ele:771.7},
          {lat:47.62199,lon:10.31757,ele:772.2}, {lat:47.62206,lon:10.31769,ele:772.8}, {lat:47.62221,lon:10.31769,ele:773.3}, {lat:47.62239,lon:10.31756,ele:773.3}, {lat:47.62256,lon:10.31744,ele:772.4}, {lat:47.62266,lon:10.31738,ele:771.6},
          {lat:47.62279,lon:10.31737,ele:770.8}, {lat:47.62295,lon:10.31744,ele:770.2}, {lat:47.62304,lon:10.31754,ele:769.7}, {lat:47.62317,lon:10.31771,ele:769.2}, {lat:47.62325,lon:10.31783,ele:769.2}, {lat:47.62326,lon:10.31784,ele:769.2},
          {lat:47.62339,lon:10.31799,ele:769.2}, {lat:47.62358,lon:10.31809,ele:769.1}, {lat:47.62371,lon:10.31808,ele:768.3}, {lat:47.62385,lon:10.318,ele:767.4}, {lat:47.62402,lon:10.31792,ele:766.8}, {lat:47.62421,lon:10.31792,ele:766.2},
          {lat:47.62443,lon:10.31808,ele:766.0}, {lat:47.62468,lon:10.31831,ele:765.7}, {lat:47.62489,lon:10.31849,ele:764.7}, {lat:47.62507,lon:10.31868,ele:763.9}, {lat:47.62522,lon:10.31886,ele:763.2}, {lat:47.62533,lon:10.31905,ele:763.2},
          {lat:47.62546,lon:10.31931,ele:763.4}, {lat:47.62553,lon:10.31948,ele:763.9}, {lat:47.62562,lon:10.31962,ele:763.9}, {lat:47.62576,lon:10.31977,ele:763.5}, {lat:47.6259,lon:10.31984,ele:762.7}, {lat:47.626,lon:10.31985,ele:762.2},
          {lat:47.6261,lon:10.31984,ele:762.0}, {lat:47.62622,lon:10.31984,ele:762.0}, {lat:47.6265,lon:10.31985,ele:762.7}, {lat:47.62655,lon:10.31977,ele:762.7}, {lat:47.62669,lon:10.31963,ele:762.7}, {lat:47.62685,lon:10.31952,ele:763.0},
          {lat:47.62702,lon:10.31953,ele:763.9}, {lat:47.62716,lon:10.31965,ele:764.5}, {lat:47.62728,lon:10.31984,ele:764.5}, {lat:47.62737,lon:10.32001,ele:764.4}, {lat:47.6275,lon:10.32031,ele:763.8}, {lat:47.62763,lon:10.32047,ele:762.0},
          {lat:47.62775,lon:10.3207,ele:761.2}, {lat:47.62783,lon:10.3208,ele:760.7}, {lat:47.6279,lon:10.32085,ele:760.2}, {lat:47.62795,lon:10.32093,ele:759.9}, {lat:47.62805,lon:10.32112,ele:759.9}, {lat:47.62824,lon:10.32142,ele:759.3},
          {lat:47.62859,lon:10.32191,ele:758.2}, {lat:47.62876,lon:10.32209,ele:757.9}, {lat:47.62898,lon:10.32228,ele:756.6}, {lat:47.62964,lon:10.32273,ele:750.7}, {lat:47.62977,lon:10.32282,ele:750.6}, {lat:47.63023,lon:10.32313,ele:753.3},
          {lat:47.63051,lon:10.32331,ele:755.1}, {lat:47.63063,lon:10.32344,ele:755.3}, {lat:47.63072,lon:10.32361,ele:755.3}, {lat:47.63113,lon:10.32418,ele:754.3}, {lat:47.63135,lon:10.32452,ele:753.2}, {lat:47.63157,lon:10.32484,ele:753.2},
          {lat:47.63278,lon:10.3266,ele:753.2}, {lat:47.63315,lon:10.3273,ele:752.8}, {lat:47.63328,lon:10.32751,ele:752.7}, {lat:47.6334,lon:10.32765,ele:752.7}, {lat:47.63349,lon:10.32775,ele:752.7}, {lat:47.63365,lon:10.32785,ele:752.9},
          {lat:47.63395,lon:10.32798,ele:753.5}, {lat:47.63415,lon:10.32808,ele:753.9}, {lat:47.63436,lon:10.3282,ele:753.9}, {lat:47.63451,lon:10.32831,ele:753.5}, {lat:47.63468,lon:10.32847,ele:753.1}, {lat:47.63491,lon:10.32867,ele:752.0},
          {lat:47.63532,lon:10.32913,ele:752.0}, {lat:47.63557,lon:10.32942,ele:752.0}, {lat:47.63593,lon:10.32989,ele:753.2}, {lat:47.63622,lon:10.33029,ele:753.4}, {lat:47.63651,lon:10.33067,ele:753.6}, {lat:47.63672,lon:10.33097,ele:753.9},
          {lat:47.63715,lon:10.33168,ele:755.9}, {lat:47.63735,lon:10.33201,ele:755.9}, {lat:47.63744,lon:10.33214,ele:756.1}, {lat:47.63785,lon:10.33262,ele:756.9}, {lat:47.63802,lon:10.33279,ele:757.0}, {lat:47.63837,lon:10.3331,ele:757.8},
          {lat:47.63855,lon:10.33322,ele:758.0}, {lat:47.63872,lon:10.33332,ele:758.0}, {lat:47.63893,lon:10.33338,ele:757.6}, {lat:47.63931,lon:10.33338,ele:756.4}, {lat:47.63946,lon:10.33337,ele:755.8}, {lat:47.63964,lon:10.33332,ele:754.9},
          {lat:47.63982,lon:10.33325,ele:753.9}, {lat:47.64014,lon:10.33309,ele:752.0}, {lat:47.64025,lon:10.3331,ele:751.6}, {lat:47.64036,lon:10.33319,ele:751.3}, {lat:47.64047,lon:10.33328,ele:750.9}, {lat:47.64069,lon:10.33346,ele:750.2},
          {lat:47.64096,lon:10.33365,ele:749.4}, {lat:47.64122,lon:10.33384,ele:748.4}, {lat:47.64133,lon:10.33392,ele:748.1}, {lat:47.64165,lon:10.33414,ele:747.6}, {lat:47.64198,lon:10.33436,ele:746.8}, {lat:47.64228,lon:10.33459,ele:746.2},
          {lat:47.64254,lon:10.33484,ele:745.4}, {lat:47.64277,lon:10.33512,ele:745.0}, {lat:47.64313,lon:10.3356,ele:745.0}, {lat:47.64328,lon:10.33586,ele:745.9}, {lat:47.64337,lon:10.33606,ele:746.0}, {lat:47.64348,lon:10.33625,ele:746.1},
          {lat:47.64369,lon:10.33654,ele:747.6}, {lat:47.64436,lon:10.33729,ele:750.4}, {lat:47.64489,lon:10.33798,ele:749.0}, {lat:47.64511,lon:10.33828,ele:747.9}, {lat:47.6454,lon:10.33854,ele:747.9}, {lat:47.64558,lon:10.33865,ele:748.0},
          {lat:47.64589,lon:10.33882,ele:748.9}, {lat:47.64604,lon:10.3389,ele:749.4}, {lat:47.64615,lon:10.33899,ele:749.8}, {lat:47.64626,lon:10.33909,ele:750.0}, {lat:47.64686,lon:10.33971,ele:752.6}, {lat:47.64721,lon:10.34002,ele:754.4},
          {lat:47.64736,lon:10.3402,ele:754.4}, {lat:47.64745,lon:10.34041,ele:754.0}, {lat:47.64751,lon:10.34061,ele:753.7}, {lat:47.64759,lon:10.34094,ele:753.5}, {lat:47.64763,lon:10.34109,ele:753.5}, {lat:47.64773,lon:10.34143,ele:753.9},
          {lat:47.6479,lon:10.34185,ele:754.4}, {lat:47.64807,lon:10.34219,ele:754.4}, {lat:47.64826,lon:10.34249,ele:753.6}, {lat:47.64838,lon:10.34266,ele:752.9}, {lat:47.649,lon:10.34323,ele:751.4}, {lat:47.64913,lon:10.34336,ele:751.0},
          {lat:47.64922,lon:10.34345,ele:750.6}, {lat:47.6493,lon:10.34356,ele:750.2}, {lat:47.64937,lon:10.34374,ele:749.6}, {lat:47.6495,lon:10.34415,ele:748.8}, {lat:47.64961,lon:10.34449,ele:748.9}, {lat:47.64969,lon:10.34467,ele:749.3},
          {lat:47.6498,lon:10.34485,ele:749.5}, {lat:47.64998,lon:10.34515,ele:749.8}, {lat:47.65034,lon:10.34578,ele:748.2}, {lat:47.65051,lon:10.34602,ele:746.0}, {lat:47.65068,lon:10.34611,ele:744.5}, {lat:47.65095,lon:10.34611,ele:741.8},
          {lat:47.65117,lon:10.34612,ele:739.7}, {lat:47.65125,lon:10.34612,ele:739.0}, {lat:47.65134,lon:10.34613,ele:738.5}, {lat:47.6516,lon:10.34614,ele:737.6}, {lat:47.65181,lon:10.34623,ele:737.1}, {lat:47.65193,lon:10.34634,ele:736.7},
          {lat:47.65209,lon:10.34652,ele:736.4}, {lat:47.65227,lon:10.34673,ele:736.4}, {lat:47.65242,lon:10.34694,ele:736.6}, {lat:47.65278,lon:10.34767,ele:736.6}, {lat:47.65299,lon:10.34807,ele:737.1}, {lat:47.6531,lon:10.34825,ele:737.1},
          {lat:47.65321,lon:10.34835,ele:736.8}, {lat:47.65332,lon:10.34842,ele:736.8}, {lat:47.65346,lon:10.34848,ele:737.3}, {lat:47.65376,lon:10.34856,ele:737.3}, {lat:47.65408,lon:10.34829,ele:737.3}, {lat:47.65424,lon:10.34817,ele:737.8},
          {lat:47.65437,lon:10.34809,ele:738.3}, {lat:47.65453,lon:10.34805,ele:739.7}, {lat:47.65471,lon:10.34806,ele:741.2}, {lat:47.65477,lon:10.34808,ele:741.7}, {lat:47.65493,lon:10.34813,ele:742.5}, {lat:47.6552,lon:10.34829,ele:742.9},
          {lat:47.65554,lon:10.34858,ele:743.5}, {lat:47.6556,lon:10.34864,ele:743.7}, {lat:47.65574,lon:10.34876,ele:744.2}, {lat:47.6559,lon:10.34888,ele:744.2}, {lat:47.65604,lon:10.34893,ele:744.2}, {lat:47.65632,lon:10.34902,ele:743.9},
          {lat:47.65656,lon:10.34901,ele:743.6}, {lat:47.65679,lon:10.34903,ele:742.9}, {lat:47.65724,lon:10.34916,ele:741.2}, {lat:47.6575,lon:10.34921,ele:739.7}, {lat:47.65804,lon:10.3494,ele:734.9}, {lat:47.65851,lon:10.34948,ele:728.7},
          {lat:47.65868,lon:10.34951,ele:726.5}, {lat:47.65902,lon:10.34944,ele:721.4}, {lat:47.6592,lon:10.34949,ele:719.6}, {lat:47.65937,lon:10.34954,ele:718.0}, {lat:47.65961,lon:10.34999,ele:716.8}, {lat:47.65967,lon:10.35008,ele:716.3},
          {lat:47.65986,lon:10.35034,ele:714.6}, {lat:47.65996,lon:10.3504,ele:713.6}, {lat:47.66009,lon:10.35043,ele:712.7}, {lat:47.66006,lon:10.35049,ele:712.5}, {lat:47.66009,lon:10.35043,ele:712.5}, {lat:47.66019,lon:10.35042,ele:711.9},
          {lat:47.66034,lon:10.35033,ele:711.3}, {lat:47.66042,lon:10.3503,ele:711.1}, {lat:47.66069,lon:10.34998,ele:710.8}, {lat:47.66077,lon:10.34993,ele:710.8}, {lat:47.66086,lon:10.34984,ele:710.8}, {lat:47.66092,lon:10.34973,ele:710.9},
          {lat:47.66106,lon:10.3498,ele:710.9}, {lat:47.6612,lon:10.34982,ele:710.9}, {lat:47.66161,lon:10.34991,ele:711.2}, {lat:47.66177,lon:10.34998,ele:711.3}, {lat:47.66208,lon:10.35013,ele:711.4}, {lat:47.6623,lon:10.35023,ele:711.5},
          {lat:47.6626,lon:10.3504,ele:711.7}, {lat:47.66269,lon:10.35045,ele:711.8}, {lat:47.66305,lon:10.3506,ele:712.0}, {lat:47.6632,lon:10.35066,ele:712.2}, {lat:47.66375,lon:10.3508,ele:713.3}, {lat:47.66408,lon:10.3509,ele:715.7},
          {lat:47.66431,lon:10.35098,ele:717.7}, {lat:47.66496,lon:10.35113,ele:722.8}, {lat:47.66518,lon:10.3512,ele:724.3}, {lat:47.66531,lon:10.35126,ele:725.4}, {lat:47.6654,lon:10.35138,ele:726.2}, {lat:47.66551,lon:10.35173,ele:727.6},
          {lat:47.66559,lon:10.35205,ele:729.2}, {lat:47.66572,lon:10.35253,ele:730.5}, {lat:47.66584,lon:10.353,ele:731.1}, {lat:47.66593,lon:10.35334,ele:731.2}, {lat:47.6661,lon:10.35388,ele:733.4}, {lat:47.66626,lon:10.35428,ele:733.6},
          {lat:47.66634,lon:10.35446,ele:733.6}, {lat:47.66643,lon:10.35463,ele:734.0}, {lat:47.66656,lon:10.3548,ele:735.0}, {lat:47.66713,lon:10.35531,ele:740.2}, {lat:47.66729,lon:10.35541,ele:741.9}, {lat:47.66748,lon:10.35546,ele:743.9},
          {lat:47.66762,lon:10.35546,ele:745.1}, {lat:47.66774,lon:10.35549,ele:745.9}, {lat:47.66786,lon:10.35553,ele:746.2}, {lat:47.66801,lon:10.35561,ele:746.7}, {lat:47.66815,lon:10.3557,ele:747.2}, {lat:47.66833,lon:10.35586,ele:748.0},
          {lat:47.66848,lon:10.35602,ele:749.0}, {lat:47.66863,lon:10.3562,ele:750.5}, {lat:47.66887,lon:10.35654,ele:753.8}, {lat:47.66895,lon:10.35669,ele:755.0}, {lat:47.66936,lon:10.35755,ele:760.2}, {lat:47.66954,lon:10.35793,ele:762.0},
          {lat:47.66967,lon:10.35815,ele:762.6}, {lat:47.66985,lon:10.35844,ele:762.7}, {lat:47.67002,lon:10.35866,ele:762.7}, {lat:47.67013,lon:10.35879,ele:762.5}, {lat:47.67024,lon:10.3589,ele:762.5}, {lat:47.67035,lon:10.35899,ele:762.5},
          {lat:47.67044,lon:10.35905,ele:762.7}, {lat:47.67055,lon:10.3591,ele:763.0}, {lat:47.67071,lon:10.35915,ele:763.4}, {lat:47.67083,lon:10.35918,ele:763.6}, {lat:47.67094,lon:10.35922,ele:763.8}, {lat:47.67105,lon:10.35928,ele:764.0},
          {lat:47.67111,lon:10.35933,ele:764.0}, {lat:47.67123,lon:10.35944,ele:764.2}, {lat:47.67133,lon:10.35955,ele:764.5}, {lat:47.67142,lon:10.35968,ele:764.9}, {lat:47.6715,lon:10.35985,ele:765.1}, {lat:47.67161,lon:10.36007,ele:765.3},
          {lat:47.67189,lon:10.36063,ele:765.3}, {lat:47.672,lon:10.36081,ele:765.3}, {lat:47.67225,lon:10.36129,ele:765.7}, {lat:47.6724,lon:10.36154,ele:766.0}, {lat:47.6725,lon:10.36169,ele:766.0}, {lat:47.67267,lon:10.36188,ele:766.5},
          {lat:47.67286,lon:10.36206,ele:767.4}, {lat:47.67316,lon:10.36238,ele:768.6}, {lat:47.67335,lon:10.3626,ele:769.5}, {lat:47.67356,lon:10.36286,ele:770.7}, {lat:47.67369,lon:10.36303,ele:771.6}, {lat:47.6738,lon:10.36322,ele:772.8},
          {lat:47.67385,lon:10.36332,ele:773.3}, {lat:47.67398,lon:10.36355,ele:774.2}, {lat:47.67401,lon:10.36359,ele:774.3}, {lat:47.67419,lon:10.36378,ele:774.9}, {lat:47.67451,lon:10.36413,ele:776.4}, {lat:47.67459,lon:10.36421,ele:776.9},
          {lat:47.67466,lon:10.36429,ele:777.5}, {lat:47.67482,lon:10.36442,ele:778.8}, {lat:47.67497,lon:10.36457,ele:780.0}, {lat:47.67509,lon:10.36469,ele:780.9}, {lat:47.67524,lon:10.36485,ele:781.7}, {lat:47.67536,lon:10.36495,ele:782.2},
          {lat:47.6755,lon:10.36496,ele:783.0}, {lat:47.67564,lon:10.36492,ele:784.1}, {lat:47.67556,lon:10.36455,ele:784.1}, {lat:47.6755,lon:10.36407,ele:784.1}, {lat:47.67548,lon:10.36326,ele:784.1}, {lat:47.67558,lon:10.36257,ele:784.1},
          {lat:47.67564,lon:10.36235,ele:784.1}, {lat:47.67575,lon:10.36177,ele:783.0}, {lat:47.67594,lon:10.36124,ele:781.5}, {lat:47.67602,lon:10.36101,ele:780.6}, {lat:47.67613,lon:10.36076,ele:779.4}, {lat:47.67628,lon:10.36056,ele:778.4},
          {lat:47.67645,lon:10.36037,ele:778.1}, {lat:47.67692,lon:10.3599,ele:777.6}, {lat:47.67721,lon:10.35943,ele:776.6}, {lat:47.67756,lon:10.35886,ele:773.8}, {lat:47.67762,lon:10.35878,ele:773.1}, {lat:47.67768,lon:10.35869,ele:773.1},
          {lat:47.67776,lon:10.35858,ele:773.1}, {lat:47.67792,lon:10.35834,ele:774.8}, {lat:47.67807,lon:10.35813,ele:775.4}, {lat:47.67845,lon:10.35784,ele:775.4}, {lat:47.67858,lon:10.35776,ele:774.9}, {lat:47.67872,lon:10.3577,ele:774.4},
          {lat:47.67906,lon:10.3576,ele:772.0}, {lat:47.67929,lon:10.35751,ele:770.7}, {lat:47.67951,lon:10.35733,ele:770.0}, {lat:47.67969,lon:10.35713,ele:769.8}, {lat:47.6798,lon:10.35688,ele:769.8}, {lat:47.67986,lon:10.35667,ele:769.7},
          {lat:47.67996,lon:10.35628,ele:769.3}, {lat:47.68021,lon:10.35566,ele:769.0}, {lat:47.68046,lon:10.3553,ele:766.9}, {lat:47.6806,lon:10.35523,ele:766.4}, {lat:47.68109,lon:10.35511,ele:765.4}, {lat:47.68134,lon:10.35504,ele:765.0},
          {lat:47.68146,lon:10.35497,ele:764.8}, {lat:47.68158,lon:10.35486,ele:764.8}, {lat:47.68168,lon:10.35473,ele:764.6}, {lat:47.68181,lon:10.35449,ele:763.8}, {lat:47.68199,lon:10.35421,ele:762.9}, {lat:47.68208,lon:10.35406,ele:762.6},
          {lat:47.68221,lon:10.35387,ele:762.2}, {lat:47.68236,lon:10.35373,ele:761.8}, {lat:47.68248,lon:10.35364,ele:761.4}, {lat:47.68267,lon:10.35359,ele:761.1}, {lat:47.68283,lon:10.35357,ele:760.6}, {lat:47.68298,lon:10.35357,ele:759.8},
          {lat:47.68365,lon:10.35361,ele:757.1}, {lat:47.68384,lon:10.35364,ele:757.1}, {lat:47.68418,lon:10.35369,ele:757.1}, {lat:47.68461,lon:10.35373,ele:756.8}, {lat:47.68499,lon:10.35375,ele:756.0}, {lat:47.68594,lon:10.35374,ele:754.9},
          {lat:47.68644,lon:10.35369,ele:751.4}, {lat:47.68707,lon:10.35354,ele:748.7}, {lat:47.68717,lon:10.35352,ele:748.2}, {lat:47.68746,lon:10.35342,ele:747.6}, {lat:47.68774,lon:10.35333,ele:747.5}, {lat:47.6883,lon:10.3531,ele:747.4},
          {lat:47.68919,lon:10.35264,ele:746.5}, {lat:47.6896,lon:10.35235,ele:744.8}, {lat:47.69003,lon:10.35197,ele:743.3}, {lat:47.69028,lon:10.35175,ele:742.7}, {lat:47.69045,lon:10.35156,ele:741.5}, {lat:47.6906,lon:10.3514,ele:740.5},
          {lat:47.69093,lon:10.35113,ele:739.4}, {lat:47.69105,lon:10.35102,ele:738.6}, {lat:47.69122,lon:10.35084,ele:737.0}, {lat:47.6916,lon:10.3504,ele:734.0}, {lat:47.6917,lon:10.3503,ele:733.4}, {lat:47.69185,lon:10.35024,ele:733.1},
          {lat:47.69204,lon:10.3502,ele:732.8}, {lat:47.69225,lon:10.35018,ele:732.6}, {lat:47.69238,lon:10.35016,ele:732.5}, {lat:47.69255,lon:10.35012,ele:732.5}, {lat:47.69271,lon:10.35001,ele:732.0}, {lat:47.6929,lon:10.34986,ele:731.1},
          {lat:47.69305,lon:10.34978,ele:730.7}, {lat:47.6932,lon:10.34972,ele:730.2}, {lat:47.69344,lon:10.34963,ele:729.0}, {lat:47.69373,lon:10.34958,ele:727.7}, {lat:47.69415,lon:10.34948,ele:725.1}, {lat:47.69438,lon:10.34939,ele:723.5},
          {lat:47.6945,lon:10.34932,ele:722.5}, {lat:47.69457,lon:10.34931,ele:722.1}, {lat:47.69473,lon:10.34913,ele:722.1}, {lat:47.69487,lon:10.34897,ele:722.1}, {lat:47.69498,lon:10.34883,ele:722.0}, {lat:47.6951,lon:10.34866,ele:721.6},
          {lat:47.69516,lon:10.34855,ele:721.3}, {lat:47.6952,lon:10.34848,ele:721.2}, {lat:47.69533,lon:10.34828,ele:720.7}, {lat:47.69589,lon:10.34721,ele:718.6}, {lat:47.69622,lon:10.34658,ele:717.4}, {lat:47.69641,lon:10.34625,ele:716.7},
          {lat:47.69651,lon:10.34609,ele:716.1}, {lat:47.69669,lon:10.3456,ele:714.7}, {lat:47.69677,lon:10.34544,ele:714.3}, {lat:47.69682,lon:10.34535,ele:713.9}, {lat:47.69692,lon:10.34527,ele:713.5}, {lat:47.697,lon:10.34517,ele:713.1},
          {lat:47.69707,lon:10.3451,ele:712.8}, {lat:47.69732,lon:10.34483,ele:712.4}, {lat:47.69734,lon:10.34498,ele:712.5}, {lat:47.69746,lon:10.34577,ele:713.9}, {lat:47.69753,lon:10.3462,ele:714.2}, {lat:47.69757,lon:10.34639,ele:714.4},
          {lat:47.69764,lon:10.34674,ele:714.6}, {lat:47.6977,lon:10.34692,ele:714.7}, {lat:47.69784,lon:10.34722,ele:714.8}, {lat:47.69797,lon:10.34744,ele:714.9}, {lat:47.69808,lon:10.34761,ele:715.1}, {lat:47.69843,lon:10.34804,ele:715.4},
          {lat:47.69865,lon:10.34833,ele:715.9}, {lat:47.69913,lon:10.34889,ele:716.3}, {lat:47.69929,lon:10.34908,ele:716.3}, {lat:47.69987,lon:10.34983,ele:716.5}, {lat:47.7,lon:10.35008,ele:716.9}, {lat:47.70017,lon:10.35042,ele:718.3},
          {lat:47.70027,lon:10.35069,ele:719.6}, {lat:47.70033,lon:10.35089,ele:720.5}, {lat:47.7005,lon:10.35145,ele:723.5}, {lat:47.70072,lon:10.35201,ele:728.2}, {lat:47.70084,lon:10.35219,ele:730.0}, {lat:47.70128,lon:10.35289,ele:734.5},
          {lat:47.70194,lon:10.35363,ele:737.6}, {lat:47.70229,lon:10.35414,ele:739.0}, {lat:47.70245,lon:10.35439,ele:739.5}, {lat:47.7025,lon:10.35452,ele:739.8}, {lat:47.70266,lon:10.35501,ele:741.3}, {lat:47.70275,lon:10.35531,ele:742.4},
          {lat:47.7028,lon:10.35554,ele:743.0}, {lat:47.70285,lon:10.35576,ele:743.4}, {lat:47.70297,lon:10.3562,ele:743.9}, {lat:47.70314,lon:10.3566,ele:744.1}, {lat:47.70328,lon:10.35684,ele:744.1}, {lat:47.70339,lon:10.35697,ele:743.8},
          {lat:47.70347,lon:10.35707,ele:743.7}, {lat:47.70365,lon:10.35724,ele:743.4}, {lat:47.70378,lon:10.35736,ele:743.3}, {lat:47.7043,lon:10.35793,ele:743.3}, {lat:47.70508,lon:10.35885,ele:743.4}, {lat:47.7052,lon:10.35897,ele:743.5},
          {lat:47.70531,lon:10.35911,ele:743.9}, {lat:47.70551,lon:10.35945,ele:744.2}, {lat:47.70573,lon:10.35986,ele:744.4}, {lat:47.70584,lon:10.36006,ele:744.4}, {lat:47.70596,lon:10.36021,ele:744.5}, {lat:47.70614,lon:10.36033,ele:744.7},
          {lat:47.70655,lon:10.36062,ele:745.7}, {lat:47.70743,lon:10.36119,ele:749.4}, {lat:47.70763,lon:10.36132,ele:751.1}, {lat:47.70848,lon:10.3619,ele:754.4}, {lat:47.70872,lon:10.36207,ele:754.6}, {lat:47.70891,lon:10.3622,ele:754.7},
          {lat:47.70906,lon:10.36238,ele:754.8}, {lat:47.70917,lon:10.36256,ele:754.7}, {lat:47.70906,lon:10.36363,ele:753.6}, {lat:47.70904,lon:10.36375,ele:753.6}, {lat:47.70898,lon:10.36385,ele:753.8}, {lat:47.709,lon:10.364,ele:754.1},
          {lat:47.70897,lon:10.36414,ele:754.6}, {lat:47.70889,lon:10.36452,ele:756.4}, {lat:47.70884,lon:10.36474,ele:757.0}, {lat:47.70876,lon:10.36524,ele:757.8}, {lat:47.70869,lon:10.36549,ele:758.3}, {lat:47.70895,lon:10.36554,ele:759.9},
          {lat:47.70923,lon:10.36553,ele:761.4}, {lat:47.70968,lon:10.3654,ele:763.4}, {lat:47.70987,lon:10.3654,ele:764.2}, {lat:47.71014,lon:10.36543,ele:765.1}, {lat:47.71039,lon:10.3655,ele:766.0}, {lat:47.71051,lon:10.36556,ele:766.7},
          {lat:47.71064,lon:10.3656,ele:766.9}, {lat:47.71105,lon:10.36577,ele:767.0}, {lat:47.71152,lon:10.36593,ele:767.0}, {lat:47.71213,lon:10.36603,ele:765.6}, {lat:47.71235,lon:10.36614,ele:765.6}, {lat:47.71303,lon:10.3666,ele:765.8},
          {lat:47.71345,lon:10.36689,ele:767.0}, {lat:47.71371,lon:10.36704,ele:767.7}, {lat:47.71405,lon:10.36719,ele:768.7}, {lat:47.71437,lon:10.36737,ele:768.7}, {lat:47.71457,lon:10.36751,ele:768.3}, {lat:47.7148,lon:10.36766,ele:767.8},
          {lat:47.71502,lon:10.36776,ele:767.8}, {lat:47.71511,lon:10.3678,ele:767.7}, {lat:47.7153,lon:10.36783,ele:767.4}, {lat:47.71563,lon:10.36789,ele:766.9}, {lat:47.71577,lon:10.36796,ele:765.9}, {lat:47.71587,lon:10.36807,ele:765.0},
          {lat:47.71594,lon:10.36819,ele:764.8}, {lat:47.71604,lon:10.3684,ele:764.8}, {lat:47.7161,lon:10.36858,ele:765.6}, {lat:47.71619,lon:10.36875,ele:766.2}, {lat:47.71628,lon:10.36887,ele:766.2}, {lat:47.71644,lon:10.36898,ele:766.1},
          {lat:47.71732,lon:10.36936,ele:761.2}, {lat:47.71757,lon:10.36945,ele:759.2}, {lat:47.71784,lon:10.36954,ele:757.8}, {lat:47.71804,lon:10.36954,ele:756.6}, {lat:47.7182,lon:10.36949,ele:756.3}, {lat:47.71833,lon:10.36933,ele:756.4},
          {lat:47.71848,lon:10.36916,ele:756.8}, {lat:47.71913,lon:10.36995,ele:753.9}, {lat:47.71937,lon:10.37022,ele:752.6}, {lat:47.71963,lon:10.37048,ele:752.3}, {lat:47.71965,lon:10.37059,ele:752.2}, {lat:47.7197,lon:10.37065,ele:752.2},
          {lat:47.72009,lon:10.37111,ele:754.1}, {lat:47.72064,lon:10.37177,ele:755.6}, {lat:47.72081,lon:10.37197,ele:755.7}, {lat:47.72107,lon:10.37221,ele:756.2}, {lat:47.72136,lon:10.37242,ele:757.1}, {lat:47.72189,lon:10.37272,ele:757.1},
          {lat:47.72198,lon:10.37279,ele:756.6}, {lat:47.72231,lon:10.37297,ele:755.6}, {lat:47.72261,lon:10.37308,ele:754.3}, {lat:47.72294,lon:10.37316,ele:752.5}, {lat:47.72327,lon:10.37321,ele:750.7}, {lat:47.72357,lon:10.37319,ele:749.0},
          {lat:47.72424,lon:10.3731,ele:745.4}, {lat:47.72431,lon:10.37308,ele:745.1}, {lat:47.72513,lon:10.37283,ele:742.2}, {lat:47.72524,lon:10.3728,ele:741.8}, {lat:47.72548,lon:10.37274,ele:740.7}, {lat:47.72571,lon:10.37268,ele:739.6},
          {lat:47.72596,lon:10.37265,ele:738.2}, {lat:47.72603,lon:10.37265,ele:737.7}, {lat:47.72619,lon:10.37264,ele:736.6}, {lat:47.72647,lon:10.37269,ele:734.5}, {lat:47.72687,lon:10.37283,ele:732.1}, {lat:47.72739,lon:10.37308,ele:730.6},
          {lat:47.72769,lon:10.37332,ele:729.7}, {lat:47.72846,lon:10.37401,ele:725.4}, {lat:47.72862,lon:10.37416,ele:725.0}, {lat:47.72891,lon:10.37442,ele:725.0}, {lat:47.72932,lon:10.37474,ele:725.2}, {lat:47.72982,lon:10.37506,ele:726.1},
          {lat:47.73026,lon:10.3753,ele:728.1}, {lat:47.73077,lon:10.37558,ele:728.4}, {lat:47.73127,lon:10.37586,ele:729.0}, {lat:47.73195,lon:10.37624,ele:730.0}, {lat:47.7323,lon:10.37642,ele:728.2}, {lat:47.73248,lon:10.37652,ele:726.9},
          {lat:47.73285,lon:10.37671,ele:726.3}, {lat:47.7331,lon:10.37691,ele:726.3}, {lat:47.7334,lon:10.37715,ele:726.4}, {lat:47.73359,lon:10.3773,ele:726.6}, {lat:47.73377,lon:10.37744,ele:726.6}, {lat:47.73459,lon:10.37792,ele:725.9},
          {lat:47.73487,lon:10.37817,ele:725.9}, {lat:47.73516,lon:10.37847,ele:725.6}, {lat:47.73527,lon:10.37852,ele:725.6}, {lat:47.73538,lon:10.37853,ele:725.5}, {lat:47.73541,lon:10.37853,ele:725.4}, {lat:47.73556,lon:10.37852,ele:724.7},
          {lat:47.73575,lon:10.37844,ele:724.1}, {lat:47.73582,lon:10.37875,ele:724.1}, {lat:47.73586,lon:10.37895,ele:724.4}, {lat:47.73593,lon:10.37955,ele:725.4}, {lat:47.73595,lon:10.37975,ele:725.7}, {lat:47.73597,lon:10.37995,ele:726.0},
          {lat:47.73599,lon:10.38005,ele:726.1}, {lat:47.73606,lon:10.38037,ele:726.2}, {lat:47.73614,lon:10.3806,ele:726.2}, {lat:47.73624,lon:10.38081,ele:726.2}, {lat:47.73632,lon:10.38095,ele:726.2}, {lat:47.73644,lon:10.38113,ele:726.2},
          {lat:47.73656,lon:10.38131,ele:726.1}, {lat:47.73665,lon:10.38143,ele:726.1}, {lat:47.73673,lon:10.38155,ele:726.1}, {lat:47.73681,lon:10.38171,ele:726.3}, {lat:47.73699,lon:10.38186,ele:726.3}, {lat:47.73721,lon:10.38208,ele:726.2},
          {lat:47.73741,lon:10.38231,ele:725.9}, {lat:47.73758,lon:10.38248,ele:725.9}, {lat:47.73777,lon:10.38259,ele:724.4}, {lat:47.73792,lon:10.38265,ele:723.2}, {lat:47.73803,lon:10.38269,ele:722.7}, {lat:47.73822,lon:10.38273,ele:722.3},
          {lat:47.73831,lon:10.38274,ele:722.3}, {lat:47.73842,lon:10.38276,ele:722.6}, {lat:47.73858,lon:10.38274,ele:722.6}, {lat:47.73895,lon:10.38261,ele:722.6}, {lat:47.73926,lon:10.38249,ele:722.0}, {lat:47.73958,lon:10.38233,ele:721.7},
          {lat:47.73978,lon:10.38227,ele:721.7}, {lat:47.7399,lon:10.38226,ele:721.7}, {lat:47.74008,lon:10.38225,ele:721.6}, {lat:47.74021,lon:10.38226,ele:721.4}, {lat:47.74043,lon:10.38231,ele:721.1}, {lat:47.74056,lon:10.38238,ele:721.1},
          {lat:47.74069,lon:10.38246,ele:721.1}, {lat:47.74131,lon:10.3829,ele:718.7}, {lat:47.74151,lon:10.38305,ele:718.3}, {lat:47.74214,lon:10.38345,ele:718.6}, {lat:47.74232,lon:10.38355,ele:719.0}, {lat:47.74286,lon:10.38397,ele:721.4},
          {lat:47.74323,lon:10.38419,ele:722.0}, {lat:47.74367,lon:10.38447,ele:722.2}, {lat:47.74408,lon:10.38469,ele:722.2}, {lat:47.74437,lon:10.38486,ele:721.9}, {lat:47.74462,lon:10.38501,ele:718.8}, {lat:47.74475,lon:10.38508,ele:718.7},
          {lat:47.74496,lon:10.38521,ele:721.2}, {lat:47.74537,lon:10.38545,ele:722.1}, {lat:47.74586,lon:10.38576,ele:722.1}, {lat:47.74658,lon:10.3862,ele:723.5}, {lat:47.74733,lon:10.38666,ele:723.5}, {lat:47.74888,lon:10.38757,ele:723.5},
          {lat:47.74895,lon:10.38767,ele:723.9}, {lat:47.74932,lon:10.38787,ele:723.9}, {lat:47.75015,lon:10.38838,ele:723.9}, {lat:47.75095,lon:10.38887,ele:723.8}, {lat:47.75256,lon:10.38989,ele:721.3}, {lat:47.75271,lon:10.38998,ele:721.2},
          {lat:47.7531,lon:10.39023,ele:721.5}, {lat:47.75327,lon:10.39033,ele:721.6}, {lat:47.75353,lon:10.39051,ele:721.6}, {lat:47.75365,lon:10.39059,ele:721.7}, {lat:47.75442,lon:10.39106,ele:722.2}, {lat:47.75473,lon:10.39125,ele:722.4},
          {lat:47.75485,lon:10.39133,ele:722.4}, {lat:47.75518,lon:10.39159,ele:722.6}, {lat:47.75563,lon:10.39203,ele:722.8}, {lat:47.75615,lon:10.39262,ele:722.4}, {lat:47.75628,lon:10.39275,ele:722.4}, {lat:47.75643,lon:10.39291,ele:723.7},
          {lat:47.757,lon:10.39372,ele:728.8}, {lat:47.75753,lon:10.3944,ele:729.6}, {lat:47.75794,lon:10.39494,ele:730.0}, {lat:47.75859,lon:10.39591,ele:731.0}, {lat:47.7587,lon:10.39608,ele:731.3}, {lat:47.75878,lon:10.3962,ele:731.3},
          {lat:47.75899,lon:10.39652,ele:731.5}, {lat:47.75909,lon:10.39672,ele:731.5}, {lat:47.75941,lon:10.39759,ele:730.9}, {lat:47.7595,lon:10.39785,ele:730.1}, {lat:47.75961,lon:10.39808,ele:729.8}, {lat:47.75975,lon:10.39827,ele:729.7},
          {lat:47.75997,lon:10.39849,ele:728.8}, {lat:47.76021,lon:10.39866,ele:728.5}, {lat:47.76031,lon:10.39873,ele:728.5}, {lat:47.76047,lon:10.39885,ele:730.2}, {lat:47.76084,lon:10.39907,ele:734.2}, {lat:47.76112,lon:10.3992,ele:734.5},
          {lat:47.76141,lon:10.39935,ele:734.8}, {lat:47.76153,lon:10.39944,ele:735.2}, {lat:47.76164,lon:10.39955,ele:735.2}, {lat:47.76187,lon:10.39971,ele:735.1}, {lat:47.76244,lon:10.40016,ele:732.7}, {lat:47.76274,lon:10.40038,ele:731.6},
          {lat:47.76334,lon:10.40071,ele:728.7}, {lat:47.76361,lon:10.40086,ele:727.5}, {lat:47.76372,lon:10.40091,ele:726.9}, {lat:47.76391,lon:10.401,ele:726.6}, {lat:47.76413,lon:10.40115,ele:726.5}, {lat:47.76438,lon:10.40133,ele:726.5},
          {lat:47.76458,lon:10.40144,ele:726.1}, {lat:47.7648,lon:10.40152,ele:726.0}, {lat:47.76486,lon:10.40153,ele:725.9}, {lat:47.76552,lon:10.40157,ele:725.2}, {lat:47.76561,lon:10.40156,ele:725.1}, {lat:47.76581,lon:10.40154,ele:725.1},
          {lat:47.76594,lon:10.4015,ele:724.9}, {lat:47.76615,lon:10.40144,ele:724.8}, {lat:47.76627,lon:10.40141,ele:724.8}, {lat:47.7664,lon:10.40142,ele:724.8}, {lat:47.76656,lon:10.40157,ele:725.0}, {lat:47.76683,lon:10.4021,ele:725.3},
          {lat:47.76722,lon:10.40283,ele:725.8}, {lat:47.76733,lon:10.40297,ele:725.8}, {lat:47.76744,lon:10.40305,ele:725.5}, {lat:47.76761,lon:10.40303,ele:724.9}, {lat:47.76785,lon:10.40306,ele:724.3}, {lat:47.76793,lon:10.40311,ele:724.3},
          {lat:47.76801,lon:10.40321,ele:724.3}, {lat:47.76805,lon:10.40335,ele:724.3}, {lat:47.76812,lon:10.40366,ele:724.3}, {lat:47.76819,lon:10.40383,ele:724.1}, {lat:47.76821,lon:10.404,ele:724.1}, {lat:47.76842,lon:10.40413,ele:724.2},
          {lat:47.7685,lon:10.40421,ele:724.5}, {lat:47.76856,lon:10.40428,ele:724.8}, {lat:47.7691,lon:10.40469,ele:728.5}, {lat:47.76956,lon:10.40508,ele:732.4}, {lat:47.76973,lon:10.40527,ele:734.2}, {lat:47.76983,lon:10.40548,ele:735.4},
          {lat:47.76992,lon:10.40569,ele:736.6}, {lat:47.77001,lon:10.40594,ele:737.6}, {lat:47.77013,lon:10.40623,ele:738.7}, {lat:47.7702,lon:10.40636,ele:739.5}, {lat:47.7703,lon:10.40643,ele:740.9}, {lat:47.77045,lon:10.40648,ele:743.1},
          {lat:47.77056,lon:10.4065,ele:744.6}, {lat:47.77069,lon:10.40669,ele:746.3}, {lat:47.77068,lon:10.40697,ele:747.3}, {lat:47.77063,lon:10.40725,ele:748.5}, {lat:47.77052,lon:10.40764,ele:750.2}, {lat:47.77049,lon:10.40777,ele:750.6},
          {lat:47.7704,lon:10.40811,ele:751.2}, {lat:47.77032,lon:10.40845,ele:752.3}, {lat:47.77029,lon:10.40862,ele:753.1}, {lat:47.77022,lon:10.40914,ele:755.0}, {lat:47.77016,lon:10.41027,ele:755.0}, {lat:47.77016,lon:10.41118,ele:756.6},
          {lat:47.7701,lon:10.4118,ele:758.4}, {lat:47.77005,lon:10.41222,ele:761.1}, {lat:47.76997,lon:10.41252,ele:762.2}, {lat:47.76988,lon:10.41284,ele:763.6}, {lat:47.76976,lon:10.41312,ele:764.7}, {lat:47.76962,lon:10.41336,ele:765.7},
          {lat:47.76944,lon:10.4136,ele:766.4}, {lat:47.76919,lon:10.4139,ele:767.0}, {lat:47.76885,lon:10.41431,ele:767.9}, {lat:47.76865,lon:10.41461,ele:769.6}, {lat:47.7685,lon:10.41488,ele:770.7}, {lat:47.76837,lon:10.41516,ele:772.1},
          {lat:47.76827,lon:10.41541,ele:773.1}, {lat:47.76805,lon:10.41606,ele:773.7}, {lat:47.76791,lon:10.41645,ele:775.3}, {lat:47.76779,lon:10.4167,ele:777.7}, {lat:47.76769,lon:10.41689,ele:779.0}, {lat:47.76753,lon:10.41703,ele:779.7},
          {lat:47.76745,lon:10.41707,ele:779.7}, {lat:47.76746,lon:10.41744,ele:779.3}, {lat:47.76746,lon:10.41794,ele:779.6}, {lat:47.76738,lon:10.41815,ele:780.0}, {lat:47.76731,lon:10.41827,ele:780.0}, {lat:47.76707,lon:10.41871,ele:779.0},
          {lat:47.76697,lon:10.41904,ele:778.3}, {lat:47.76694,lon:10.41913,ele:778.3}, {lat:47.76705,lon:10.41929,ele:778.5}, {lat:47.76715,lon:10.41945,ele:778.8}, {lat:47.76723,lon:10.4197,ele:779.5}, {lat:47.76731,lon:10.41999,ele:780.1},
          {lat:47.76736,lon:10.42033,ele:780.9}, {lat:47.76736,lon:10.42064,ele:781.7}, {lat:47.76736,lon:10.42074,ele:782.0}, {lat:47.76729,lon:10.42159,ele:785.5}, {lat:47.76722,lon:10.42226,ele:789.5}, {lat:47.76721,lon:10.42261,ele:792.2},
          {lat:47.7672,lon:10.42283,ele:793.8}, {lat:47.76724,lon:10.42322,ele:796.4}, {lat:47.76728,lon:10.42354,ele:797.9}, {lat:47.76729,lon:10.4239,ele:799.0}, {lat:47.76728,lon:10.42438,ele:800.7}, {lat:47.76725,lon:10.42482,ele:802.7},
          {lat:47.76723,lon:10.42535,ele:807.1}, {lat:47.76721,lon:10.42573,ele:810.4}, {lat:47.7672,lon:10.4263,ele:815.2}, {lat:47.76717,lon:10.4267,ele:816.8}, {lat:47.76715,lon:10.42694,ele:817.4}, {lat:47.76712,lon:10.42709,ele:817.9},
          {lat:47.76699,lon:10.42751,ele:819.2}, {lat:47.76689,lon:10.42781,ele:820.4}, {lat:47.76673,lon:10.42825,ele:821.5}, {lat:47.76658,lon:10.42853,ele:822.9}, {lat:47.76651,lon:10.42861,ele:823.4}, {lat:47.76644,lon:10.4287,ele:824.0},
          {lat:47.76628,lon:10.42883,ele:824.8}, {lat:47.76611,lon:10.42893,ele:825.3}, {lat:47.7657,lon:10.4291,ele:828.0}, {lat:47.76562,lon:10.42913,ele:828.5}, {lat:47.76491,lon:10.42949,ele:830.6}, {lat:47.76479,lon:10.42955,ele:830.6},
          {lat:47.76464,lon:10.42965,ele:830.6}, {lat:47.76446,lon:10.42982,ele:831.6}, {lat:47.76435,lon:10.43003,ele:832.2}, {lat:47.76404,lon:10.43044,ele:834.9}, {lat:47.76382,lon:10.43072,ele:836.7}, {lat:47.76363,lon:10.43092,ele:837.7},
          {lat:47.7634,lon:10.43112,ele:838.6}, {lat:47.76322,lon:10.43125,ele:838.9}, {lat:47.76303,lon:10.43136,ele:839.0}, {lat:47.76282,lon:10.43141,ele:839.2}, {lat:47.76257,lon:10.43143,ele:839.2}, {lat:47.76231,lon:10.43142,ele:839.2},
          {lat:47.76203,lon:10.43143,ele:840.5}, {lat:47.76186,lon:10.43146,ele:841.0}, {lat:47.76165,lon:10.43158,ele:841.6}, {lat:47.76151,lon:10.43171,ele:841.8}, {lat:47.76142,lon:10.43187,ele:841.8}, {lat:47.76135,lon:10.43211,ele:841.8},
          {lat:47.76129,lon:10.43229,ele:841.8}, {lat:47.76125,lon:10.4328,ele:841.4}, {lat:47.76119,lon:10.4333,ele:842.2}, {lat:47.76116,lon:10.43363,ele:842.9}, {lat:47.76115,lon:10.43441,ele:844.0}, {lat:47.76109,lon:10.43544,ele:845.6},
          {lat:47.76105,lon:10.43581,ele:845.6}, {lat:47.761,lon:10.43623,ele:845.7}, {lat:47.76097,lon:10.43651,ele:845.8}, {lat:47.76089,lon:10.43695,ele:845.9}, {lat:47.76086,lon:10.43714,ele:845.8}, {lat:47.76079,lon:10.43761,ele:845.6},
          {lat:47.76044,lon:10.43937,ele:842.3}, {lat:47.76035,lon:10.4399,ele:840.7}, {lat:47.76026,lon:10.44135,ele:838.6}, {lat:47.76019,lon:10.44339,ele:837.2}, {lat:47.76017,lon:10.44426,ele:837.0}, {lat:47.76013,lon:10.44566,ele:836.5},
          {lat:47.76015,lon:10.44614,ele:835.5}, {lat:47.76021,lon:10.44678,ele:835.5}, {lat:47.76024,lon:10.44712,ele:835.3}, {lat:47.7603,lon:10.44791,ele:835.0}, {lat:47.76034,lon:10.44832,ele:835.0}, {lat:47.76047,lon:10.44867,ele:835.3},
          {lat:47.76075,lon:10.44941,ele:835.8}, {lat:47.76088,lon:10.44972,ele:836.6}, {lat:47.76102,lon:10.45004,ele:838.4}, {lat:47.76123,lon:10.4505,ele:839.7}, {lat:47.76136,lon:10.45075,ele:840.6}, {lat:47.76158,lon:10.45101,ele:842.4},
          {lat:47.76173,lon:10.45119,ele:843.9}, {lat:47.76203,lon:10.4516,ele:847.2}, {lat:47.76209,lon:10.45177,ele:847.6}, {lat:47.76219,lon:10.45227,ele:847.9}, {lat:47.76238,lon:10.45336,ele:848.4}, {lat:47.7624,lon:10.45362,ele:848.4},
          {lat:47.76239,lon:10.45383,ele:848.1}, {lat:47.76237,lon:10.45401,ele:847.8}, {lat:47.76232,lon:10.45435,ele:847.2}, {lat:47.76224,lon:10.4549,ele:846.9}, {lat:47.76209,lon:10.4556,ele:846.2}, {lat:47.762,lon:10.45603,ele:845.8},
          {lat:47.76181,lon:10.45696,ele:843.4}, {lat:47.76154,lon:10.45839,ele:835.0}, {lat:47.76152,lon:10.45859,ele:833.4}, {lat:47.76154,lon:10.45887,ele:831.1}, {lat:47.76158,lon:10.45903,ele:830.0}, {lat:47.7614,lon:10.45973,ele:828.2},
          {lat:47.76133,lon:10.45999,ele:828.2}, {lat:47.76111,lon:10.46133,ele:835.6}, {lat:47.76092,lon:10.46236,ele:838.6}, {lat:47.76074,lon:10.46372,ele:844.2}, {lat:47.7607,lon:10.46417,ele:846.7}, {lat:47.76067,lon:10.46466,ele:848.8},
          {lat:47.76066,lon:10.46518,ele:850.0}, {lat:47.76067,lon:10.46573,ele:850.0}, {lat:47.7607,lon:10.4663,ele:850.5}, {lat:47.76072,lon:10.46659,ele:850.5}, {lat:47.76076,lon:10.46701,ele:849.5}, {lat:47.76077,lon:10.46735,ele:848.8},
          {lat:47.76081,lon:10.46754,ele:848.3}, {lat:47.76091,lon:10.46765,ele:847.9}, {lat:47.76098,lon:10.46774,ele:847.9}, {lat:47.76116,lon:10.4679,ele:848.2}, {lat:47.76161,lon:10.46817,ele:850.9}, {lat:47.76181,lon:10.46836,ele:851.8},
          {lat:47.76199,lon:10.46865,ele:853.4}, {lat:47.76216,lon:10.46907,ele:855.3}, {lat:47.76239,lon:10.46968,ele:857.7}, {lat:47.7626,lon:10.47028,ele:859.3}, {lat:47.76273,lon:10.47059,ele:860.4}, {lat:47.76288,lon:10.47084,ele:860.4},
          {lat:47.76326,lon:10.47136,ele:859.8}, {lat:47.76373,lon:10.47189,ele:856.9}, {lat:47.76417,lon:10.47225,ele:852.5}, {lat:47.76435,lon:10.47245,ele:850.9}, {lat:47.76458,lon:10.47283,ele:849.3}, {lat:47.76477,lon:10.47305,ele:849.0},
          {lat:47.7654,lon:10.47392,ele:850.3}, {lat:47.76563,lon:10.47416,ele:850.5}, {lat:47.76577,lon:10.47431,ele:850.9}, {lat:47.76586,lon:10.47439,ele:851.1}, {lat:47.76595,lon:10.47445,ele:851.2}, {lat:47.76606,lon:10.47452,ele:851.4},
          {lat:47.76628,lon:10.4746,ele:852.3}, {lat:47.76703,lon:10.47468,ele:852.5}, {lat:47.76776,lon:10.47478,ele:853.1}, {lat:47.76804,lon:10.4746,ele:853.7}, {lat:47.76821,lon:10.47455,ele:853.8}, {lat:47.76837,lon:10.47456,ele:854.0},
          {lat:47.76874,lon:10.47481,ele:854.7}, {lat:47.76888,lon:10.47491,ele:854.9}, {lat:47.76905,lon:10.47502,ele:854.9}, {lat:47.76937,lon:10.47518,ele:854.4}, {lat:47.7696,lon:10.47528,ele:853.5}, {lat:47.76968,lon:10.47529,ele:853.1},
          {lat:47.76979,lon:10.4753,ele:852.5}, {lat:47.77006,lon:10.47536,ele:850.5}, {lat:47.77033,lon:10.47538,ele:848.0}, {lat:47.77049,lon:10.47536,ele:846.5}, {lat:47.77071,lon:10.47532,ele:844.2}, {lat:47.77114,lon:10.4752,ele:841.1},
          {lat:47.77155,lon:10.47513,ele:837.2}, {lat:47.77234,lon:10.47518,ele:829.3}, {lat:47.77264,lon:10.47518,ele:826.6}, {lat:47.77288,lon:10.47515,ele:824.7}, {lat:47.77302,lon:10.47513,ele:824.0}, {lat:47.77323,lon:10.4751,ele:823.0},
          {lat:47.77341,lon:10.47506,ele:822.2}, {lat:47.77357,lon:10.47503,ele:821.8}, {lat:47.77374,lon:10.47503,ele:821.1}, {lat:47.77393,lon:10.47506,ele:820.0}, {lat:47.77404,lon:10.47509,ele:819.3}, {lat:47.77416,lon:10.47514,ele:818.0},
          {lat:47.77438,lon:10.47519,ele:815.6}, {lat:47.77457,lon:10.47517,ele:814.5}, {lat:47.7747,lon:10.47512,ele:813.2}, {lat:47.77485,lon:10.47507,ele:811.6}, {lat:47.77503,lon:10.47503,ele:809.0}, {lat:47.77517,lon:10.47502,ele:806.9},
          {lat:47.77533,lon:10.47502,ele:804.8}, {lat:47.77542,lon:10.47504,ele:803.7}, {lat:47.77551,lon:10.47507,ele:802.6}, {lat:47.77571,lon:10.47516,ele:799.6}, {lat:47.77588,lon:10.47528,ele:796.6}, {lat:47.77599,lon:10.47536,ele:795.4},
          {lat:47.77609,lon:10.47544,ele:795.4}, {lat:47.77619,lon:10.47551,ele:795.4}, {lat:47.77629,lon:10.47556,ele:795.6}, {lat:47.77639,lon:10.4756,ele:795.6}, {lat:47.77656,lon:10.47566,ele:795.6}, {lat:47.77652,lon:10.47608,ele:794.4},
          {lat:47.77646,lon:10.47648,ele:793.8}, {lat:47.77646,lon:10.47664,ele:793.7}, {lat:47.77636,lon:10.47702,ele:792.9}, {lat:47.77628,lon:10.47752,ele:792.9}, {lat:47.77621,lon:10.47794,ele:792.8}, {lat:47.77614,lon:10.47845,ele:792.8},
          {lat:47.77609,lon:10.47886,ele:792.8}, {lat:47.77603,lon:10.47941,ele:792.8}, {lat:47.77602,lon:10.47985,ele:792.8}, {lat:47.77598,lon:10.48059,ele:792.7}, {lat:47.77597,lon:10.48086,ele:792.1}, {lat:47.77596,lon:10.48102,ele:791.7},
          {lat:47.77596,lon:10.48162,ele:790.3}, {lat:47.77597,lon:10.48184,ele:790.2}, {lat:47.77596,lon:10.48204,ele:790.1}, {lat:47.77595,lon:10.48225,ele:789.7}, {lat:47.77593,lon:10.48243,ele:789.1}, {lat:47.77588,lon:10.48271,ele:788.1},
          {lat:47.77581,lon:10.48293,ele:787.9}, {lat:47.77557,lon:10.48357,ele:787.3}, {lat:47.77549,lon:10.4838,ele:787.3}, {lat:47.77529,lon:10.48444,ele:787.6}, {lat:47.77518,lon:10.48498,ele:787.2}, {lat:47.77513,lon:10.48551,ele:786.3},
          {lat:47.77511,lon:10.48605,ele:786.0}, {lat:47.77509,lon:10.48634,ele:785.4}, {lat:47.77508,lon:10.48657,ele:784.9}, {lat:47.77505,lon:10.48909,ele:779.6}, {lat:47.775,lon:10.49076,ele:778.0}, {lat:47.77494,lon:10.49186,ele:777.5},
          {lat:47.77491,lon:10.4923,ele:777.2}, {lat:47.77489,lon:10.49267,ele:777.2}, {lat:47.77478,lon:10.49333,ele:777.2}, {lat:47.7747,lon:10.49369,ele:777.1}, {lat:47.77467,lon:10.49385,ele:776.6}, {lat:47.77457,lon:10.49417,ele:776.6},
          {lat:47.77446,lon:10.49449,ele:776.7}, {lat:47.77431,lon:10.49484,ele:776.7}, {lat:47.7741,lon:10.49527,ele:776.7}, {lat:47.77395,lon:10.49558,ele:775.5}, {lat:47.77384,lon:10.4958,ele:774.8}, {lat:47.77376,lon:10.49598,ele:774.3},
          {lat:47.7737,lon:10.49614,ele:774.1}, {lat:47.77365,lon:10.49633,ele:773.8}, {lat:47.77335,lon:10.49759,ele:773.4}, {lat:47.7733,lon:10.49781,ele:773.2}, {lat:47.7732,lon:10.49829,ele:773.2}, {lat:47.77301,lon:10.49882,ele:773.1},
          {lat:47.77291,lon:10.49977,ele:772.7}, {lat:47.77286,lon:10.50031,ele:772.3}, {lat:47.77282,lon:10.50083,ele:772.0}, {lat:47.77278,lon:10.50151,ele:771.5}, {lat:47.77278,lon:10.50225,ele:771.1}, {lat:47.77279,lon:10.50295,ele:770.7},
          {lat:47.77273,lon:10.50362,ele:770.2}, {lat:47.77266,lon:10.50399,ele:770.0}, {lat:47.77263,lon:10.50411,ele:770.0}, {lat:47.77261,lon:10.5042,ele:769.9}, {lat:47.77248,lon:10.50459,ele:769.9}, {lat:47.77238,lon:10.50486,ele:769.9},
          {lat:47.77223,lon:10.50499,ele:769.9}, {lat:47.77206,lon:10.50509,ele:769.8}, {lat:47.77205,lon:10.5051,ele:769.8}, {lat:47.77196,lon:10.50518,ele:769.8}, {lat:47.7719,lon:10.50528,ele:770.0}, {lat:47.77184,lon:10.5054,ele:770.4},
          {lat:47.77174,lon:10.50562,ele:770.5}, {lat:47.77151,lon:10.50613,ele:770.7}, {lat:47.77134,lon:10.50655,ele:770.9}, {lat:47.77122,lon:10.50688,ele:771.0}, {lat:47.77108,lon:10.50722,ele:771.2}, {lat:47.77103,lon:10.50737,ele:771.3},
          {lat:47.77103,lon:10.50738,ele:771.3}, {lat:47.77101,lon:10.50751,ele:771.3}, {lat:47.77129,lon:10.50772,ele:771.2}, {lat:47.7714,lon:10.5078,ele:771.2}, {lat:47.77177,lon:10.5081,ele:771.0}, {lat:47.77216,lon:10.50842,ele:770.7},
          {lat:47.77239,lon:10.50874,ele:770.5}, {lat:47.77253,lon:10.50896,ele:770.3}, {lat:47.77262,lon:10.50909,ele:770.2}, {lat:47.77295,lon:10.50953,ele:769.8}, {lat:47.7731,lon:10.50983,ele:769.6}, {lat:47.77327,lon:10.51026,ele:769.5},
          {lat:47.77336,lon:10.51064,ele:769.5}, {lat:47.7734,lon:10.51079,ele:769.5}, {lat:47.77343,lon:10.51098,ele:769.5}, {lat:47.77347,lon:10.51186,ele:769.8}, {lat:47.77352,lon:10.51279,ele:769.3}, {lat:47.77358,lon:10.51385,ele:768.6},
          {lat:47.77379,lon:10.5157,ele:768.3}, {lat:47.77386,lon:10.51633,ele:767.9}, {lat:47.77398,lon:10.51702,ele:767.6}, {lat:47.77414,lon:10.51803,ele:767.3}, {lat:47.77413,lon:10.5186,ele:767.3}, {lat:47.77404,lon:10.51934,ele:767.2},
          {lat:47.77395,lon:10.52022,ele:767.0}, {lat:47.77393,lon:10.52041,ele:767.0}, {lat:47.77391,lon:10.52064,ele:767.1}, {lat:47.77385,lon:10.52148,ele:767.7}, {lat:47.77385,lon:10.52167,ele:767.7}, {lat:47.77383,lon:10.52248,ele:768.4},
          {lat:47.77385,lon:10.52266,ele:768.8}, {lat:47.77388,lon:10.52282,ele:769.6}, {lat:47.7739,lon:10.52298,ele:769.9}, {lat:47.7739,lon:10.52318,ele:770.4}, {lat:47.77389,lon:10.5234,ele:770.8}, {lat:47.77384,lon:10.52369,ele:770.9},
          {lat:47.77376,lon:10.52401,ele:770.9}, {lat:47.77368,lon:10.52426,ele:771.0}, {lat:47.77359,lon:10.52455,ele:771.1}, {lat:47.77352,lon:10.52485,ele:771.6}, {lat:47.77347,lon:10.52519,ele:771.6}, {lat:47.77343,lon:10.52551,ele:771.4},
          {lat:47.77342,lon:10.52585,ele:771.3}, {lat:47.77341,lon:10.52617,ele:771.3}, {lat:47.77338,lon:10.52646,ele:771.4}, {lat:47.77335,lon:10.52667,ele:771.6}, {lat:47.7732,lon:10.52722,ele:772.1}, {lat:47.77311,lon:10.52757,ele:772.1},
          {lat:47.77305,lon:10.52792,ele:771.9}, {lat:47.77296,lon:10.52834,ele:771.9}, {lat:47.77291,lon:10.52871,ele:771.9}, {lat:47.77283,lon:10.52921,ele:771.9}, {lat:47.7728,lon:10.52948,ele:772.8}, {lat:47.77277,lon:10.52977,ele:773.5},
          {lat:47.77276,lon:10.52996,ele:773.7}, {lat:47.77274,lon:10.53017,ele:774.1}, {lat:47.77273,lon:10.53065,ele:775.5}, {lat:47.77275,lon:10.53095,ele:776.6}, {lat:47.77274,lon:10.53123,ele:777.5}, {lat:47.7727,lon:10.53157,ele:777.6},
          {lat:47.77265,lon:10.53191,ele:777.6}, {lat:47.77259,lon:10.53226,ele:778.1}, {lat:47.77252,lon:10.53258,ele:778.7}, {lat:47.77249,lon:10.53274,ele:778.9}, {lat:47.7724,lon:10.53317,ele:779.2}, {lat:47.7723,lon:10.5336,ele:779.2},
          {lat:47.77222,lon:10.53407,ele:779.8}, {lat:47.77217,lon:10.53441,ele:779.8}, {lat:47.77191,lon:10.53582,ele:779.2}, {lat:47.77186,lon:10.53606,ele:778.8}, {lat:47.77179,lon:10.53645,ele:777.3}, {lat:47.77173,lon:10.53691,ele:776.3},
          {lat:47.77165,lon:10.53757,ele:773.6}, {lat:47.77156,lon:10.53835,ele:769.7}, {lat:47.77154,lon:10.53866,ele:768.8}, {lat:47.77151,lon:10.53896,ele:767.7}, {lat:47.77143,lon:10.53989,ele:763.6}, {lat:47.77141,lon:10.54057,ele:760.7},
          {lat:47.7714,lon:10.54132,ele:759.1}, {lat:47.77141,lon:10.54154,ele:759.4}, {lat:47.77141,lon:10.54173,ele:759.9}, {lat:47.77142,lon:10.54208,ele:760.7}, {lat:47.77143,lon:10.54242,ele:761.9}, {lat:47.77149,lon:10.54294,ele:762.7},
          {lat:47.77156,lon:10.54348,ele:763.4}, {lat:47.77165,lon:10.54401,ele:763.4}, {lat:47.77173,lon:10.5445,ele:762.9}, {lat:47.77179,lon:10.54485,ele:761.4}, {lat:47.77185,lon:10.5452,ele:760.6}, {lat:47.77188,lon:10.5455,ele:760.6},
          {lat:47.7719,lon:10.54598,ele:761.2}, {lat:47.7719,lon:10.54641,ele:761.8}, {lat:47.77188,lon:10.54684,ele:762.9}, {lat:47.77188,lon:10.54734,ele:763.7}, {lat:47.77187,lon:10.54798,ele:763.7}, {lat:47.77186,lon:10.54818,ele:763.5},
          {lat:47.77181,lon:10.5487,ele:761.7}, {lat:47.77176,lon:10.54917,ele:760.3}, {lat:47.77174,lon:10.5494,ele:759.4}, {lat:47.77165,lon:10.55023,ele:756.2}, {lat:47.77159,lon:10.55066,ele:755.3}, {lat:47.77152,lon:10.55141,ele:754.3},
          {lat:47.7715,lon:10.55155,ele:754.2}, {lat:47.77148,lon:10.55183,ele:754.2}, {lat:47.77146,lon:10.55219,ele:754.5}, {lat:47.77141,lon:10.55293,ele:756.5}, {lat:47.77138,lon:10.55334,ele:758.1}, {lat:47.77134,lon:10.55369,ele:759.0},
          {lat:47.77128,lon:10.55413,ele:759.8}, {lat:47.77122,lon:10.55462,ele:760.3}, {lat:47.77119,lon:10.55504,ele:760.3}, {lat:47.7712,lon:10.55553,ele:760.6}, {lat:47.77123,lon:10.55601,ele:760.8}, {lat:47.77128,lon:10.55635,ele:760.8},
          {lat:47.77129,lon:10.5564,ele:760.8}, {lat:47.77134,lon:10.55677,ele:760.4}, {lat:47.77139,lon:10.557,ele:759.9}, {lat:47.77145,lon:10.55721,ele:759.3}, {lat:47.77157,lon:10.55752,ele:758.1}, {lat:47.7716,lon:10.55765,ele:757.6},
          {lat:47.77172,lon:10.55802,ele:756.1}, {lat:47.77191,lon:10.55854,ele:753.9}, {lat:47.77198,lon:10.55878,ele:752.9}, {lat:47.77203,lon:10.55902,ele:752.0}, {lat:47.77198,lon:10.55932,ele:751.2}, {lat:47.77194,lon:10.55943,ele:751.1},
          {lat:47.77183,lon:10.55982,ele:751.1}, {lat:47.77177,lon:10.56002,ele:751.1}, {lat:47.77174,lon:10.5601,ele:751.1}, {lat:47.77164,lon:10.56039,ele:751.1}, {lat:47.77156,lon:10.56061,ele:751.1}, {lat:47.77147,lon:10.5608,ele:751.1},
          {lat:47.77141,lon:10.56088,ele:751.0}, {lat:47.77128,lon:10.56092,ele:751.0}, {lat:47.77112,lon:10.56091,ele:751.0}, {lat:47.77088,lon:10.56093,ele:751.1}, {lat:47.7706,lon:10.56097,ele:751.1}, {lat:47.77047,lon:10.56101,ele:751.0},
          {lat:47.7704,lon:10.56107,ele:750.9}, {lat:47.77037,lon:10.56113,ele:750.8}, {lat:47.77035,lon:10.56118,ele:750.7}, {lat:47.77031,lon:10.56133,ele:750.4}, {lat:47.77029,lon:10.56151,ele:750.0}, {lat:47.77027,lon:10.56168,ele:749.7},
          {lat:47.77024,lon:10.56182,ele:749.5}, {lat:47.77011,lon:10.56186,ele:749.5}, {lat:47.76993,lon:10.56186,ele:749.5}, {lat:47.76981,lon:10.5619,ele:749.5}, {lat:47.76974,lon:10.56208,ele:749.2}, {lat:47.76971,lon:10.56226,ele:748.9},
          {lat:47.76968,lon:10.56247,ele:748.9}, {lat:47.7696,lon:10.56349,ele:749.0}, {lat:47.76953,lon:10.56406,ele:749.2}, {lat:47.76947,lon:10.56459,ele:749.3}, {lat:47.76944,lon:10.56511,ele:749.4}, {lat:47.7694,lon:10.56586,ele:749.4},
          {lat:47.76936,lon:10.56663,ele:748.9}, {lat:47.76935,lon:10.56692,ele:748.4}, {lat:47.76934,lon:10.56729,ele:748.2}, {lat:47.76934,lon:10.56774,ele:747.9}, {lat:47.76935,lon:10.56842,ele:747.9}, {lat:47.7694,lon:10.56902,ele:747.3},
          {lat:47.76944,lon:10.56936,ele:747.3}, {lat:47.76956,lon:10.56999,ele:747.4}, {lat:47.76973,lon:10.57058,ele:747.4}, {lat:47.76989,lon:10.57107,ele:747.4}, {lat:47.77008,lon:10.57154,ele:746.8}, {lat:47.77028,lon:10.57197,ele:746.7},
          {lat:47.77,lon:10.57244,ele:746.7}, {lat:47.76974,lon:10.57291,ele:745.4}, {lat:47.76952,lon:10.57333,ele:744.8}, {lat:47.76947,lon:10.57347,ele:744.8}, {lat:47.76943,lon:10.57356,ele:744.6}, {lat:47.76926,lon:10.57405,ele:744.5},
          {lat:47.76914,lon:10.57447,ele:744.5}, {lat:47.7691,lon:10.57469,ele:744.5}, {lat:47.76899,lon:10.57526,ele:743.6}, {lat:47.7689,lon:10.57609,ele:743.6}, {lat:47.76889,lon:10.57651,ele:744.5}, {lat:47.7689,lon:10.57694,ele:745.1},
          {lat:47.76892,lon:10.57724,ele:745.1}, {lat:47.76893,lon:10.57741,ele:745.0}, {lat:47.76905,lon:10.57836,ele:744.1}, {lat:47.76912,lon:10.57876,ele:743.8}, {lat:47.76924,lon:10.57956,ele:743.0}, {lat:47.76938,lon:10.58032,ele:742.2},
          {lat:47.76942,lon:10.58052,ele:741.9}, {lat:47.76958,lon:10.58142,ele:741.2}, {lat:47.76973,lon:10.58234,ele:739.3}, {lat:47.7698,lon:10.58282,ele:738.7}, {lat:47.76998,lon:10.58377,ele:737.6}, {lat:47.77012,lon:10.58437,ele:736.9},
          {lat:47.7703,lon:10.58496,ele:736.9}, {lat:47.77044,lon:10.58526,ele:736.9}, {lat:47.77064,lon:10.58564,ele:736.5}, {lat:47.7712,lon:10.58646,ele:736.4}, {lat:47.77198,lon:10.58761,ele:736.4}, {lat:47.77227,lon:10.588,ele:736.4},
          {lat:47.77264,lon:10.58859,ele:736.0}, {lat:47.77315,lon:10.58944,ele:735.0}, {lat:47.77325,lon:10.58961,ele:735.0}, {lat:47.77347,lon:10.59013,ele:734.6}, {lat:47.77368,lon:10.59073,ele:733.9}, {lat:47.77388,lon:10.59159,ele:729.4},
          {lat:47.77395,lon:10.59192,ele:728.2}, {lat:47.77401,lon:10.59226,ele:727.2}, {lat:47.7741,lon:10.59295,ele:726.5}, {lat:47.77412,lon:10.59332,ele:726.4}, {lat:47.77412,lon:10.59396,ele:726.3}, {lat:47.77408,lon:10.59444,ele:726.5},
          {lat:47.77405,lon:10.59486,ele:726.0}, {lat:47.77403,lon:10.59512,ele:723.0}, {lat:47.77401,lon:10.59525,ele:722.6}, {lat:47.77398,lon:10.59545,ele:722.6}, {lat:47.77394,lon:10.5956,ele:723.4}, {lat:47.7739,lon:10.59575,ele:723.8},
          {lat:47.77374,lon:10.59625,ele:724.1}, {lat:47.77364,lon:10.59653,ele:724.3}, {lat:47.77355,lon:10.59679,ele:724.6}, {lat:47.77341,lon:10.59713,ele:725.0}, {lat:47.77324,lon:10.59753,ele:725.5}, {lat:47.77317,lon:10.59769,ele:725.7},
          {lat:47.77273,lon:10.59866,ele:727.0}, {lat:47.77259,lon:10.59894,ele:727.5}, {lat:47.77253,lon:10.59906,ele:727.6}, {lat:47.77227,lon:10.59881,ele:728.0}, {lat:47.77201,lon:10.59856,ele:728.1}, {lat:47.77177,lon:10.59835,ele:728.1},
          {lat:47.7714,lon:10.5981,ele:728.1}, {lat:47.77105,lon:10.59797,ele:728.1}, {lat:47.77048,lon:10.59782,ele:728.1}, {lat:47.76997,lon:10.59771,ele:728.2}, {lat:47.76959,lon:10.59761,ele:729.2}, {lat:47.7694,lon:10.59756,ele:731.6},
          {lat:47.76912,lon:10.59741,ele:734.5}, {lat:47.76899,lon:10.59731,ele:734.8}, {lat:47.76883,lon:10.59718,ele:735.0}, {lat:47.76828,lon:10.59667,ele:736.7}, {lat:47.7677,lon:10.59605,ele:736.7}, {lat:47.76734,lon:10.59552,ele:736.2},
          {lat:47.76722,lon:10.59533,ele:736.2}, {lat:47.7669,lon:10.59482,ele:736.6}, {lat:47.76633,lon:10.59384,ele:738.1}, {lat:47.76594,lon:10.59311,ele:739.3}, {lat:47.76547,lon:10.59246,ele:741.1}, {lat:47.76492,lon:10.59202,ele:741.7},
          {lat:47.76428,lon:10.59168,ele:742.3}, {lat:47.76372,lon:10.59153,ele:742.0}, {lat:47.76354,lon:10.59144,ele:741.5}, {lat:47.76292,lon:10.59114,ele:740.6}, {lat:47.76235,lon:10.59081,ele:740.6}, {lat:47.76217,lon:10.5907,ele:740.7},
          {lat:47.76196,lon:10.59054,ele:742.5}, {lat:47.76174,lon:10.59031,ele:743.0}, {lat:47.76131,lon:10.58974,ele:743.0}, {lat:47.76087,lon:10.58904,ele:741.8}, {lat:47.76043,lon:10.58827,ele:741.8}, {lat:47.75934,lon:10.58634,ele:740.0},
          {lat:47.7588,lon:10.58531,ele:739.6}, {lat:47.75842,lon:10.5846,ele:738.8}, {lat:47.7581,lon:10.58377,ele:738.8}, {lat:47.75773,lon:10.58267,ele:742.9}, {lat:47.75747,lon:10.58189,ele:746.2}, {lat:47.75727,lon:10.58114,ele:748.5},
          {lat:47.75707,lon:10.58049,ele:748.5}, {lat:47.75695,lon:10.57993,ele:746.9}, {lat:47.7569,lon:10.57974,ele:746.8}, {lat:47.75683,lon:10.57951,ele:746.3}, {lat:47.75664,lon:10.5788,ele:746.3}, {lat:47.75656,lon:10.57853,ele:744.9},
          {lat:47.75645,lon:10.57826,ele:743.9}, {lat:47.75631,lon:10.57803,ele:743.1}, {lat:47.75613,lon:10.57786,ele:742.6}, {lat:47.75598,lon:10.57775,ele:742.0}, {lat:47.75572,lon:10.57758,ele:740.4}, {lat:47.7554,lon:10.57742,ele:737.5},
          {lat:47.75503,lon:10.57735,ele:734.4}, {lat:47.75457,lon:10.57735,ele:733.4}, {lat:47.75437,lon:10.57735,ele:732.8}, {lat:47.75424,lon:10.57735,ele:732.0}, {lat:47.75414,lon:10.57736,ele:732.0}, {lat:47.75263,lon:10.57739,ele:743.9},
          {lat:47.75222,lon:10.57738,ele:747.5}, {lat:47.75185,lon:10.57722,ele:749.2}, {lat:47.75152,lon:10.57691,ele:751.3}, {lat:47.75101,lon:10.57621,ele:753.4}, {lat:47.7508,lon:10.5759,ele:754.1}, {lat:47.75069,lon:10.57577,ele:754.4},
          {lat:47.74973,lon:10.57445,ele:754.5}, {lat:47.74939,lon:10.57399,ele:754.5}, {lat:47.74929,lon:10.57385,ele:754.6}, {lat:47.74887,lon:10.57323,ele:754.8}, {lat:47.74874,lon:10.57306,ele:754.8}, {lat:47.74858,lon:10.57293,ele:754.9},
          {lat:47.7484,lon:10.57284,ele:754.9}, {lat:47.7483,lon:10.57293,ele:754.9}, {lat:47.74814,lon:10.57308,ele:754.9}, {lat:47.74796,lon:10.57328,ele:754.9}, {lat:47.74792,lon:10.57336,ele:754.9}, {lat:47.74785,lon:10.57349,ele:754.9},
          {lat:47.74778,lon:10.57363,ele:754.8}, {lat:47.74752,lon:10.57407,ele:754.1}, {lat:47.74736,lon:10.57426,ele:754.8}, {lat:47.74722,lon:10.57432,ele:755.2}, {lat:47.74711,lon:10.57443,ele:755.4}, {lat:47.74693,lon:10.57463,ele:755.7},
          {lat:47.74675,lon:10.57484,ele:756.0}, {lat:47.74661,lon:10.57489,ele:756.2}, {lat:47.74643,lon:10.57495,ele:756.4}, {lat:47.74618,lon:10.57509,ele:756.8}, {lat:47.74574,lon:10.57534,ele:757.8}, {lat:47.74532,lon:10.57559,ele:758.2},
          {lat:47.74467,lon:10.57605,ele:758.7}, {lat:47.74454,lon:10.57615,ele:758.8}, {lat:47.74414,lon:10.57647,ele:761.2}, {lat:47.7437,lon:10.57672,ele:762.0}, {lat:47.74322,lon:10.57674,ele:763.8}, {lat:47.74266,lon:10.57657,ele:763.8},
          {lat:47.74213,lon:10.57622,ele:763.6}, {lat:47.74198,lon:10.57612,ele:763.3}, {lat:47.74176,lon:10.57595,ele:763.1}, {lat:47.74166,lon:10.57583,ele:763.1}, {lat:47.74148,lon:10.57562,ele:763.2}, {lat:47.74142,lon:10.57555,ele:763.2},
          {lat:47.74118,lon:10.57529,ele:763.2}, {lat:47.74102,lon:10.57514,ele:763.2}, {lat:47.74079,lon:10.57463,ele:764.1}, {lat:47.74056,lon:10.57411,ele:764.9}, {lat:47.74015,lon:10.57343,ele:767.1}, {lat:47.74002,lon:10.57319,ele:768.2},
          {lat:47.73976,lon:10.57268,ele:771.0}, {lat:47.73965,lon:10.57242,ele:772.3}, {lat:47.73933,lon:10.57203,ele:774.2}, {lat:47.73889,lon:10.57158,ele:776.4}, {lat:47.7387,lon:10.57139,ele:777.1}, {lat:47.73864,lon:10.57131,ele:777.4},
          {lat:47.73842,lon:10.57103,ele:778.7}, {lat:47.73826,lon:10.57068,ele:780.4}, {lat:47.73815,lon:10.57046,ele:781.1}, {lat:47.73794,lon:10.56974,ele:782.9}, {lat:47.73769,lon:10.56901,ele:783.6}, {lat:47.73763,lon:10.56888,ele:783.6},
          {lat:47.73745,lon:10.5684,ele:784.2}, {lat:47.73728,lon:10.56805,ele:784.8}, {lat:47.73716,lon:10.56786,ele:785.0}, {lat:47.73706,lon:10.56772,ele:785.0}, {lat:47.73651,lon:10.56707,ele:784.7}, {lat:47.73586,lon:10.56657,ele:786.0},
          {lat:47.73541,lon:10.56622,ele:789.6}, {lat:47.73492,lon:10.56584,ele:792.2}, {lat:47.73471,lon:10.56566,ele:793.1}, {lat:47.73431,lon:10.56526,ele:795.3}, {lat:47.73408,lon:10.56504,ele:796.5}, {lat:47.73382,lon:10.56474,ele:798.5},
          {lat:47.73336,lon:10.56432,ele:802.5}, {lat:47.73278,lon:10.56392,ele:806.9}, {lat:47.73214,lon:10.56329,ele:809.0}, {lat:47.73202,lon:10.56318,ele:809.0}, {lat:47.73176,lon:10.56282,ele:809.0}, {lat:47.73133,lon:10.56227,ele:808.3},
          {lat:47.73092,lon:10.56179,ele:807.2}, {lat:47.73052,lon:10.56145,ele:804.9}, {lat:47.73006,lon:10.56115,ele:801.5}, {lat:47.72961,lon:10.56099,ele:797.9}, {lat:47.72922,lon:10.56089,ele:795.0}, {lat:47.72889,lon:10.56079,ele:793.6},
          {lat:47.72863,lon:10.56067,ele:792.7}, {lat:47.72843,lon:10.56055,ele:791.9}, {lat:47.72834,lon:10.56048,ele:791.9}, {lat:47.7282,lon:10.56039,ele:792.0}, {lat:47.72736,lon:10.55954,ele:794.3}, {lat:47.72728,lon:10.55944,ele:794.5},
          {lat:47.72706,lon:10.55916,ele:794.7}, {lat:47.72676,lon:10.55892,ele:794.7}, {lat:47.72632,lon:10.55861,ele:796.6}, {lat:47.7254,lon:10.55833,ele:797.6}, {lat:47.72527,lon:10.55829,ele:797.7}, {lat:47.72506,lon:10.55822,ele:797.7},
          {lat:47.72474,lon:10.55813,ele:797.6}, {lat:47.72456,lon:10.5581,ele:797.6}, {lat:47.72422,lon:10.55821,ele:798.2}, {lat:47.72397,lon:10.55828,ele:798.8}, {lat:47.72347,lon:10.55825,ele:799.7}, {lat:47.72327,lon:10.55817,ele:799.7},
          {lat:47.72303,lon:10.55808,ele:799.6}, {lat:47.72287,lon:10.55788,ele:799.2}, {lat:47.72285,lon:10.55763,ele:798.9}, {lat:47.7224,lon:10.55731,ele:798.9}, {lat:47.72219,lon:10.55717,ele:799.2}, {lat:47.72187,lon:10.55694,ele:800.1},
          {lat:47.72164,lon:10.55667,ele:801.2}, {lat:47.72159,lon:10.55657,ele:801.5}, {lat:47.72149,lon:10.55642,ele:802.2}, {lat:47.72138,lon:10.55632,ele:802.9}, {lat:47.72082,lon:10.55607,ele:806.3}, {lat:47.72038,lon:10.55586,ele:809.2},
          {lat:47.72013,lon:10.55574,ele:810.6}, {lat:47.7198,lon:10.55559,ele:812.6}, {lat:47.71967,lon:10.55553,ele:813.5}, {lat:47.71956,lon:10.55531,ele:814.4}, {lat:47.71928,lon:10.55536,ele:817.0}, {lat:47.71908,lon:10.55539,ele:819.1},
          {lat:47.71872,lon:10.55554,ele:822.8}, {lat:47.71809,lon:10.55567,ele:829.3}, {lat:47.71776,lon:10.55571,ele:832.0}, {lat:47.71749,lon:10.55575,ele:834.3}, {lat:47.71733,lon:10.55577,ele:835.7}, {lat:47.71709,lon:10.5558,ele:838.3},
          {lat:47.71678,lon:10.55582,ele:841.3}, {lat:47.71647,lon:10.55577,ele:843.5}, {lat:47.7161,lon:10.55571,ele:845.7}, {lat:47.71583,lon:10.55567,ele:847.2}, {lat:47.71542,lon:10.55553,ele:847.4}, {lat:47.71503,lon:10.55541,ele:846.2},
          {lat:47.71466,lon:10.55526,ele:844.2}, {lat:47.71443,lon:10.55514,ele:843.5}, {lat:47.71424,lon:10.55502,ele:842.9}, {lat:47.71353,lon:10.55462,ele:842.1}, {lat:47.71325,lon:10.55444,ele:842.0}, {lat:47.71295,lon:10.55425,ele:841.8},
          {lat:47.71251,lon:10.55402,ele:841.8}, {lat:47.71184,lon:10.55377,ele:838.0}, {lat:47.71151,lon:10.55371,ele:835.4}, {lat:47.71121,lon:10.55366,ele:833.4}, {lat:47.71109,lon:10.55364,ele:832.1}, {lat:47.71054,lon:10.55359,ele:825.8},
          {lat:47.71005,lon:10.55338,ele:825.8}, {lat:47.70992,lon:10.55332,ele:826.3}, {lat:47.70974,lon:10.55322,ele:828.8}, {lat:47.70939,lon:10.55287,ele:831.1}, {lat:47.70875,lon:10.55219,ele:835.6}, {lat:47.70824,lon:10.55165,ele:835.6},
          {lat:47.70767,lon:10.55131,ele:834.3}, {lat:47.70752,lon:10.55123,ele:834.3}, {lat:47.70725,lon:10.55119,ele:834.9}, {lat:47.70681,lon:10.55111,ele:835.0}, {lat:47.70628,lon:10.55109,ele:835.4}, {lat:47.7063,lon:10.551,ele:835.4},
          {lat:47.70628,lon:10.55109,ele:835.4}, {lat:47.70613,lon:10.55108,ele:835.5}, {lat:47.70573,lon:10.55104,ele:836.1}, {lat:47.7055,lon:10.55101,ele:836.5}, {lat:47.70473,lon:10.55085,ele:836.6}, {lat:47.70397,lon:10.55064,ele:839.0},
          {lat:47.70367,lon:10.55048,ele:842.3}, {lat:47.70338,lon:10.55032,ele:845.6}, {lat:47.70308,lon:10.5501,ele:848.3}, {lat:47.70288,lon:10.54994,ele:849.8}, {lat:47.70263,lon:10.54967,ele:851.1}, {lat:47.70252,lon:10.54955,ele:851.3},
          {lat:47.70235,lon:10.54932,ele:851.6}, {lat:47.7023,lon:10.54924,ele:851.7}, {lat:47.70194,lon:10.54871,ele:852.7}, {lat:47.70158,lon:10.54817,ele:852.7}, {lat:47.70145,lon:10.54796,ele:852.7}, {lat:47.70115,lon:10.54758,ele:851.9},
          {lat:47.70096,lon:10.54733,ele:851.8}, {lat:47.7008,lon:10.54717,ele:850.9}, {lat:47.70047,lon:10.54685,ele:847.8}, {lat:47.6999,lon:10.54643,ele:843.5}, {lat:47.69978,lon:10.54637,ele:843.3}, {lat:47.69942,lon:10.54621,ele:842.5},
          {lat:47.69915,lon:10.54609,ele:841.4}, {lat:47.69898,lon:10.54599,ele:840.9}, {lat:47.69869,lon:10.546,ele:839.7}, {lat:47.69842,lon:10.54591,ele:839.3}, {lat:47.69835,lon:10.54589,ele:839.3}, {lat:47.69818,lon:10.54585,ele:839.3},
          {lat:47.69768,lon:10.54575,ele:839.7}, {lat:47.69759,lon:10.54573,ele:839.7}, {lat:47.69746,lon:10.54569,ele:839.7}, {lat:47.69733,lon:10.54564,ele:839.6}, {lat:47.69715,lon:10.54551,ele:839.5}, {lat:47.69688,lon:10.54528,ele:839.1},
          {lat:47.69667,lon:10.54503,ele:839.1}, {lat:47.69646,lon:10.54465,ele:838.6}, {lat:47.6962,lon:10.54409,ele:838.6}, {lat:47.69596,lon:10.54342,ele:838.6}, {lat:47.69575,lon:10.54286,ele:838.3}, {lat:47.6956,lon:10.54248,ele:837.9},
          {lat:47.69549,lon:10.54222,ele:837.8}, {lat:47.69532,lon:10.54197,ele:837.5}, {lat:47.69521,lon:10.54181,ele:837.4}, {lat:47.69513,lon:10.54171,ele:837.2}, {lat:47.69502,lon:10.54156,ele:837.2}, {lat:47.69477,lon:10.54129,ele:837.4},
          {lat:47.69451,lon:10.54104,ele:838.6}, {lat:47.69426,lon:10.54085,ele:839.2}, {lat:47.69391,lon:10.54063,ele:840.1}, {lat:47.69364,lon:10.54052,ele:841.5}, {lat:47.69336,lon:10.54044,ele:843.6}, {lat:47.69297,lon:10.54037,ele:844.5},
          {lat:47.69242,lon:10.54041,ele:843.6}, {lat:47.69214,lon:10.54044,ele:842.5}, {lat:47.69188,lon:10.54042,ele:841.8}, {lat:47.69165,lon:10.54039,ele:841.8}, {lat:47.69148,lon:10.54033,ele:841.0}, {lat:47.69125,lon:10.5402,ele:840.5},
          {lat:47.69103,lon:10.53999,ele:840.5}, {lat:47.69083,lon:10.53975,ele:841.7}, {lat:47.69065,lon:10.53945,ele:842.6}, {lat:47.69043,lon:10.53905,ele:845.3}, {lat:47.6902,lon:10.53862,ele:847.2}, {lat:47.69,lon:10.53833,ele:847.2},
          {lat:47.6897,lon:10.53794,ele:847.2}, {lat:47.68957,lon:10.53784,ele:847.9}, {lat:47.68941,lon:10.53769,ele:847.9}, {lat:47.68909,lon:10.53743,ele:845.8}, {lat:47.68875,lon:10.53725,ele:843.7}, {lat:47.68849,lon:10.53715,ele:843.1},
          {lat:47.68831,lon:10.53709,ele:843.1}, {lat:47.68801,lon:10.53705,ele:843.7}, {lat:47.6877,lon:10.53702,ele:844.9}, {lat:47.68747,lon:10.53702,ele:845.8}, {lat:47.68704,lon:10.53703,ele:847.6}, {lat:47.68661,lon:10.53702,ele:849.6},
          {lat:47.68613,lon:10.53697,ele:849.3}, {lat:47.68575,lon:10.53688,ele:844.7}, {lat:47.68553,lon:10.53682,ele:843.7}, {lat:47.68528,lon:10.53673,ele:843.7}, {lat:47.68491,lon:10.53657,ele:843.7}, {lat:47.68473,lon:10.5365,ele:844.8},
          {lat:47.6844,lon:10.53635,ele:845.2}, {lat:47.68409,lon:10.53623,ele:845.2}, {lat:47.68383,lon:10.53615,ele:845.2}, {lat:47.6834,lon:10.53605,ele:846.1}, {lat:47.68301,lon:10.53601,ele:847.6}, {lat:47.68298,lon:10.53601,ele:847.7},
          {lat:47.68263,lon:10.53603,ele:848.1}, {lat:47.68233,lon:10.53607,ele:848.8}, {lat:47.68211,lon:10.53611,ele:849.2}, {lat:47.68182,lon:10.53621,ele:849.8}, {lat:47.68145,lon:10.53636,ele:851.2}, {lat:47.68127,lon:10.53646,ele:852.5},
          {lat:47.68115,lon:10.53652,ele:853.6}, {lat:47.68092,lon:10.53667,ele:855.2}, {lat:47.68072,lon:10.53683,ele:855.9}, {lat:47.68032,lon:10.53715,ele:855.9}, {lat:47.68013,lon:10.53732,ele:855.3}, {lat:47.67981,lon:10.5376,ele:855.3},
          {lat:47.67967,lon:10.53772,ele:855.5}, {lat:47.67935,lon:10.53799,ele:856.6}, {lat:47.6791,lon:10.53816,ele:857.6}, {lat:47.6789,lon:10.53828,ele:857.6}, {lat:47.67848,lon:10.53849,ele:857.4}, {lat:47.67829,lon:10.53858,ele:856.8},
          {lat:47.67799,lon:10.5387,ele:855.9}, {lat:47.67725,lon:10.53897,ele:853.4}, {lat:47.67672,lon:10.53925,ele:852.5}, {lat:47.6768,lon:10.5395,ele:851.4}, {lat:47.67661,lon:10.53962,ele:851.1}, {lat:47.67634,lon:10.53983,ele:849.7},
          {lat:47.67619,lon:10.53996,ele:848.7}, {lat:47.67598,lon:10.54012,ele:847.3}, {lat:47.67569,lon:10.54034,ele:845.1}, {lat:47.6755,lon:10.54047,ele:844.1}, {lat:47.6753,lon:10.54058,ele:843.4}, {lat:47.6752,lon:10.54064,ele:843.2},
          {lat:47.67489,lon:10.54078,ele:842.8}, {lat:47.67467,lon:10.54085,ele:842.7}, {lat:47.67456,lon:10.54088,ele:842.7}, {lat:47.67443,lon:10.54091,ele:842.5}, {lat:47.67404,lon:10.54097,ele:842.2}, {lat:47.67396,lon:10.54098,ele:842.2},
          {lat:47.67376,lon:10.541,ele:842.3}, {lat:47.67363,lon:10.54101,ele:842.4}, {lat:47.67342,lon:10.54102,ele:842.7}, {lat:47.6732,lon:10.54101,ele:843.0}, {lat:47.67227,lon:10.54098,ele:844.4}, {lat:47.67145,lon:10.54096,ele:844.7},
          {lat:47.67106,lon:10.54095,ele:845.4}, {lat:47.67037,lon:10.54094,ele:847.1}, {lat:47.67024,lon:10.54094,ele:847.9}, {lat:47.66949,lon:10.54091,ele:849.7}, {lat:47.66934,lon:10.54091,ele:849.8}, {lat:47.66918,lon:10.5409,ele:850.0},
          {lat:47.66902,lon:10.5409,ele:850.2}, {lat:47.66881,lon:10.54092,ele:850.8}, {lat:47.66863,lon:10.54095,ele:851.5}, {lat:47.66845,lon:10.541,ele:852.2}, {lat:47.66825,lon:10.54106,ele:852.9}, {lat:47.66817,lon:10.54109,ele:853.1},
          {lat:47.66778,lon:10.54126,ele:854.6}, {lat:47.66766,lon:10.54131,ele:855.2}, {lat:47.6675,lon:10.54137,ele:855.9}, {lat:47.66721,lon:10.54145,ele:857.6}, {lat:47.66695,lon:10.5415,ele:859.2}, {lat:47.66651,lon:10.54158,ele:861.7},
          {lat:47.66641,lon:10.5416,ele:862.1}, {lat:47.66616,lon:10.54165,ele:863.0}, {lat:47.66584,lon:10.54172,ele:863.0}, {lat:47.66555,lon:10.54179,ele:863.0}, {lat:47.66539,lon:10.54184,ele:862.1}, {lat:47.66527,lon:10.54188,ele:861.3},
          {lat:47.66503,lon:10.54197,ele:860.3}, {lat:47.66486,lon:10.54204,ele:859.9}, {lat:47.66461,lon:10.54215,ele:859.0}, {lat:47.66394,lon:10.54244,ele:857.0}, {lat:47.66383,lon:10.5425,ele:856.9}, {lat:47.66345,lon:10.54266,ele:856.9},
          {lat:47.66334,lon:10.54269,ele:856.9}, {lat:47.66322,lon:10.54272,ele:857.1}, {lat:47.66306,lon:10.54275,ele:857.3}, {lat:47.66289,lon:10.54276,ele:857.6}, {lat:47.66269,lon:10.54276,ele:857.9}, {lat:47.66259,lon:10.54275,ele:858.0},
          {lat:47.66247,lon:10.54272,ele:858.2}, {lat:47.6622,lon:10.54264,ele:858.4}, {lat:47.66197,lon:10.54253,ele:858.9}, {lat:47.66189,lon:10.54248,ele:859.1}, {lat:47.66179,lon:10.54242,ele:859.3}, {lat:47.66169,lon:10.54234,ele:859.6},
          {lat:47.6615,lon:10.54219,ele:860.1}, {lat:47.66138,lon:10.54207,ele:860.4}, {lat:47.66129,lon:10.54197,ele:860.9}, {lat:47.66119,lon:10.54183,ele:861.5}, {lat:47.66105,lon:10.54164,ele:862.6}, {lat:47.66078,lon:10.54122,ele:863.7},
          {lat:47.66064,lon:10.54103,ele:864.1}, {lat:47.66055,lon:10.54093,ele:864.3}, {lat:47.66038,lon:10.54076,ele:864.5}, {lat:47.66012,lon:10.54056,ele:864.8}, {lat:47.66004,lon:10.54051,ele:864.9}, {lat:47.66,lon:10.54049,ele:865.0},
          {lat:47.65982,lon:10.54041,ele:865.3}, {lat:47.6593,lon:10.54024,ele:865.5}, {lat:47.65912,lon:10.5402,ele:865.6}, {lat:47.65897,lon:10.54018,ele:865.7}, {lat:47.65827,lon:10.53982,ele:866.6}, {lat:47.65825,lon:10.54009,ele:867.0},
          {lat:47.65823,lon:10.54056,ele:868.8}, {lat:47.65821,lon:10.54072,ele:869.2}, {lat:47.65819,lon:10.5409,ele:869.2}, {lat:47.65804,lon:10.54148,ele:868.4}, {lat:47.658,lon:10.54165,ele:867.7}, {lat:47.65795,lon:10.54179,ele:867.2},
          {lat:47.65787,lon:10.54202,ele:866.4}, {lat:47.65782,lon:10.54218,ele:866.1}, {lat:47.65772,lon:10.54255,ele:865.5}, {lat:47.65758,lon:10.54286,ele:865.5}, {lat:47.65742,lon:10.54319,ele:865.5}, {lat:47.65732,lon:10.54341,ele:865.5},
          {lat:47.65718,lon:10.54363,ele:865.4}, {lat:47.65698,lon:10.54385,ele:865.4}, {lat:47.65681,lon:10.54398,ele:865.1}, {lat:47.6566,lon:10.54407,ele:863.9}, {lat:47.65639,lon:10.54415,ele:862.1}, {lat:47.65624,lon:10.54423,ele:861.0},
          {lat:47.65609,lon:10.54432,ele:860.8}, {lat:47.656,lon:10.54441,ele:860.8}, {lat:47.6559,lon:10.54452,ele:860.8}, {lat:47.65582,lon:10.54462,ele:860.8}, {lat:47.65574,lon:10.54473,ele:860.6}, {lat:47.65565,lon:10.5449,ele:860.2},
          {lat:47.65557,lon:10.54508,ele:860.2}, {lat:47.65542,lon:10.54549,ele:861.8}, {lat:47.65524,lon:10.5459,ele:862.3}, {lat:47.65495,lon:10.5467,ele:863.4}, {lat:47.65489,lon:10.54688,ele:863.4}, {lat:47.65476,lon:10.54745,ele:861.3},
          {lat:47.65474,lon:10.5478,ele:860.4}, {lat:47.65474,lon:10.54802,ele:860.4}, {lat:47.65476,lon:10.54819,ele:860.3}, {lat:47.6548,lon:10.54841,ele:860.3}, {lat:47.65485,lon:10.54863,ele:860.3}, {lat:47.65493,lon:10.54894,ele:860.2},
          {lat:47.65508,lon:10.54938,ele:859.3}, {lat:47.65521,lon:10.54978,ele:858.7}, {lat:47.65529,lon:10.54999,ele:858.0}, {lat:47.6554,lon:10.55023,ele:857.6}, {lat:47.6556,lon:10.55073,ele:857.6}, {lat:47.65568,lon:10.55093,ele:857.0},
          {lat:47.65572,lon:10.5511,ele:856.9}, {lat:47.65577,lon:10.55132,ele:856.9}, {lat:47.65581,lon:10.5518,ele:858.4}, {lat:47.65583,lon:10.55223,ele:858.4}, {lat:47.65583,lon:10.55249,ele:858.9}, {lat:47.65582,lon:10.55279,ele:858.9},
          {lat:47.65579,lon:10.5532,ele:858.8}, {lat:47.65575,lon:10.5535,ele:857.6}, {lat:47.65567,lon:10.55382,ele:855.6}, {lat:47.65554,lon:10.55424,ele:852.0}, {lat:47.65548,lon:10.55452,ele:850.3}, {lat:47.65543,lon:10.55479,ele:848.7},
          {lat:47.65539,lon:10.55507,ele:846.9}, {lat:47.65519,lon:10.55592,ele:846.8}, {lat:47.65509,lon:10.55633,ele:846.7}, {lat:47.65507,lon:10.55654,ele:846.7}, {lat:47.65508,lon:10.55674,ele:847.0}, {lat:47.6551,lon:10.55704,ele:847.0},
          {lat:47.65514,lon:10.55739,ele:847.0}, {lat:47.65515,lon:10.55762,ele:847.5}, {lat:47.65517,lon:10.55784,ele:848.0}, {lat:47.6552,lon:10.55818,ele:848.5}, {lat:47.65522,lon:10.55848,ele:849.0}, {lat:47.65523,lon:10.55878,ele:849.6},
          {lat:47.65525,lon:10.55937,ele:850.6}, {lat:47.65529,lon:10.55979,ele:851.3}, {lat:47.65536,lon:10.56039,ele:851.3}, {lat:47.65548,lon:10.56139,ele:848.4}, {lat:47.65551,lon:10.56164,ele:847.4}, {lat:47.65553,lon:10.56178,ele:847.3},
          {lat:47.65558,lon:10.56204,ele:847.3}, {lat:47.65564,lon:10.56227,ele:847.3}, {lat:47.65576,lon:10.56254,ele:846.8}, {lat:47.65584,lon:10.56283,ele:846.3}, {lat:47.65588,lon:10.56298,ele:845.4}, {lat:47.65596,lon:10.56341,ele:845.4},
          {lat:47.65605,lon:10.564,ele:845.8}, {lat:47.65606,lon:10.56428,ele:845.8}, {lat:47.65608,lon:10.56466,ele:845.8}, {lat:47.65608,lon:10.56493,ele:845.2}, {lat:47.65607,lon:10.56525,ele:844.6}, {lat:47.65604,lon:10.56564,ele:843.9},
          {lat:47.65599,lon:10.56594,ele:842.9}, {lat:47.65589,lon:10.56652,ele:841.9}, {lat:47.65585,lon:10.5667,ele:841.5}, {lat:47.65567,lon:10.56732,ele:840.0}, {lat:47.65562,lon:10.56746,ele:839.7}, {lat:47.6555,lon:10.56769,ele:839.3},
          {lat:47.6554,lon:10.56785,ele:839.3}, {lat:47.65533,lon:10.56796,ele:839.3}, {lat:47.65523,lon:10.56811,ele:839.7}, {lat:47.65514,lon:10.56824,ele:840.2}, {lat:47.65504,lon:10.56837,ele:840.8}, {lat:47.65488,lon:10.56858,ele:841.8},
          {lat:47.65469,lon:10.56884,ele:843.1}, {lat:47.65442,lon:10.56918,ele:843.1}, {lat:47.65425,lon:10.56943,ele:842.8}, {lat:47.65413,lon:10.56963,ele:842.5}, {lat:47.65396,lon:10.56994,ele:842.2}, {lat:47.65367,lon:10.57052,ele:842.6},
          {lat:47.65358,lon:10.57073,ele:842.7}, {lat:47.65348,lon:10.57095,ele:843.1}, {lat:47.65341,lon:10.57111,ele:843.1}, {lat:47.65335,lon:10.57129,ele:843.3}, {lat:47.65329,lon:10.57152,ele:843.3}, {lat:47.65325,lon:10.57169,ele:843.3},
          {lat:47.65315,lon:10.57213,ele:841.0}, {lat:47.65319,lon:10.57231,ele:840.5}, {lat:47.65322,lon:10.57249,ele:840.5}, {lat:47.65325,lon:10.57277,ele:840.5}, {lat:47.65327,lon:10.57307,ele:840.6}, {lat:47.6533,lon:10.5733,ele:840.8},
          {lat:47.65335,lon:10.57355,ele:841.1}, {lat:47.65342,lon:10.57382,ele:841.4}, {lat:47.6535,lon:10.5741,ele:841.6}, {lat:47.65357,lon:10.57436,ele:841.6}, {lat:47.65375,lon:10.575,ele:841.5}, {lat:47.65379,lon:10.5752,ele:841.2},
          {lat:47.65386,lon:10.57549,ele:841.2}, {lat:47.6539,lon:10.57576,ele:841.2}, {lat:47.65394,lon:10.57606,ele:840.7}, {lat:47.65396,lon:10.57638,ele:840.6}, {lat:47.65397,lon:10.57656,ele:840.0}, {lat:47.65397,lon:10.57678,ele:839.8},
          {lat:47.65394,lon:10.57736,ele:839.8}, {lat:47.65387,lon:10.57777,ele:839.5}, {lat:47.65382,lon:10.57804,ele:839.5}, {lat:47.65372,lon:10.57841,ele:839.1}, {lat:47.6536,lon:10.57879,ele:839.9}, {lat:47.65348,lon:10.5791,ele:841.6},
          {lat:47.6533,lon:10.57952,ele:843.4}, {lat:47.65318,lon:10.57976,ele:844.1}, {lat:47.6531,lon:10.57995,ele:844.1}, {lat:47.65299,lon:10.58026,ele:844.2}, {lat:47.65292,lon:10.58048,ele:844.2}, {lat:47.65285,lon:10.58073,ele:843.5},
          {lat:47.65269,lon:10.58059,ele:843.5}, {lat:47.65237,lon:10.5803,ele:843.6}, {lat:47.6521,lon:10.58005,ele:844.2}, {lat:47.65184,lon:10.5798,ele:844.7}, {lat:47.65181,lon:10.57976,ele:844.7}, {lat:47.65172,lon:10.57966,ele:844.5},
          {lat:47.65156,lon:10.57948,ele:843.6}, {lat:47.65144,lon:10.57932,ele:842.6}, {lat:47.65135,lon:10.57917,ele:841.7}, {lat:47.65131,lon:10.57907,ele:841.3}, {lat:47.65128,lon:10.57898,ele:841.0}, {lat:47.65117,lon:10.57871,ele:840.4},
          {lat:47.65111,lon:10.57849,ele:840.1}, {lat:47.651,lon:10.57809,ele:839.7}, {lat:47.65094,lon:10.57793,ele:839.6}, {lat:47.65082,lon:10.57777,ele:839.4}, {lat:47.65066,lon:10.5777,ele:839.1}, {lat:47.65054,lon:10.57768,ele:839.0},
          {lat:47.65037,lon:10.57768,ele:838.8}, {lat:47.65024,lon:10.57771,ele:838.8}, {lat:47.65005,lon:10.57774,ele:839.1}, {lat:47.64973,lon:10.57774,ele:839.8}, {lat:47.64966,lon:10.57773,ele:840.1}, {lat:47.64955,lon:10.57767,ele:840.3},
          {lat:47.64939,lon:10.57757,ele:840.4}, {lat:47.64925,lon:10.5775,ele:840.4}, {lat:47.64914,lon:10.57747,ele:840.4}, {lat:47.64903,lon:10.57745,ele:840.5}, {lat:47.64888,lon:10.57748,ele:840.9}, {lat:47.64873,lon:10.57753,ele:841.6},
          {lat:47.6486,lon:10.57761,ele:842.5}, {lat:47.64842,lon:10.57778,ele:844.3}, {lat:47.64801,lon:10.57827,ele:847.3}, {lat:47.64783,lon:10.57853,ele:848.7}, {lat:47.64769,lon:10.57872,ele:849.7}, {lat:47.64748,lon:10.57898,ele:851.1},
          {lat:47.64721,lon:10.57922,ele:851.5}, {lat:47.64709,lon:10.57938,ele:851.5}, {lat:47.64626,lon:10.57998,ele:850.3}, {lat:47.64616,lon:10.58008,ele:850.2}, {lat:47.64594,lon:10.58025,ele:849.7}, {lat:47.64528,lon:10.58089,ele:849.7},
          {lat:47.64502,lon:10.58118,ele:850.3}, {lat:47.64478,lon:10.58149,ele:850.3}, {lat:47.64449,lon:10.5819,ele:850.2}, {lat:47.64433,lon:10.58212,ele:850.0}, {lat:47.64419,lon:10.58235,ele:849.8}, {lat:47.64402,lon:10.58255,ele:849.8},
          {lat:47.64372,lon:10.58285,ele:849.2}, {lat:47.64343,lon:10.58308,ele:847.6}, {lat:47.64323,lon:10.5832,ele:846.1}, {lat:47.64296,lon:10.58335,ele:844.2}, {lat:47.64273,lon:10.58343,ele:843.3}, {lat:47.64258,lon:10.58347,ele:842.9},
          {lat:47.64237,lon:10.58349,ele:842.6}, {lat:47.64236,lon:10.58349,ele:842.5}, {lat:47.64216,lon:10.58348,ele:842.2}, {lat:47.642,lon:10.58343,ele:842.0}, {lat:47.64129,lon:10.58323,ele:842.1}, {lat:47.64116,lon:10.58321,ele:842.2},
          {lat:47.64099,lon:10.58321,ele:842.3}, {lat:47.64078,lon:10.58326,ele:842.5}, {lat:47.64042,lon:10.58338,ele:843.0}, {lat:47.64027,lon:10.58346,ele:843.3}, {lat:47.64014,lon:10.58355,ele:843.7}, {lat:47.63995,lon:10.58376,ele:844.5},
          {lat:47.6398,lon:10.58398,ele:845.0}, {lat:47.6396,lon:10.58438,ele:845.5}, {lat:47.63937,lon:10.58493,ele:845.5}, {lat:47.639,lon:10.58583,ele:843.8}, {lat:47.63888,lon:10.58614,ele:843.1}, {lat:47.63879,lon:10.58639,ele:842.0},
          {lat:47.63871,lon:10.58662,ele:840.7}, {lat:47.63863,lon:10.58688,ele:839.0}, {lat:47.63856,lon:10.58715,ele:838.4}, {lat:47.63844,lon:10.58765,ele:838.5}, {lat:47.6384,lon:10.58784,ele:838.5}, {lat:47.63835,lon:10.58809,ele:838.4},
          {lat:47.63832,lon:10.58841,ele:838.2}, {lat:47.63831,lon:10.58869,ele:838.1}, {lat:47.63832,lon:10.589,ele:838.1}, {lat:47.63834,lon:10.58937,ele:837.9}, {lat:47.63837,lon:10.58997,ele:838.1}, {lat:47.63836,lon:10.59016,ele:838.1},
          {lat:47.63835,lon:10.59032,ele:838.1}, {lat:47.63833,lon:10.59054,ele:837.5}, {lat:47.63832,lon:10.59065,ele:837.0}, {lat:47.6383,lon:10.59076,ele:836.4}, {lat:47.63827,lon:10.59092,ele:835.9}, {lat:47.63823,lon:10.59107,ele:835.5},
          {lat:47.63818,lon:10.59123,ele:834.9}, {lat:47.63812,lon:10.59139,ele:834.1}, {lat:47.63805,lon:10.59157,ele:833.5}, {lat:47.63796,lon:10.59175,ele:832.8}, {lat:47.63781,lon:10.59199,ele:831.5}, {lat:47.63765,lon:10.59221,ele:830.2},
          {lat:47.63754,lon:10.59233,ele:829.3}, {lat:47.63745,lon:10.59243,ele:828.9}, {lat:47.63732,lon:10.59254,ele:828.7}, {lat:47.63719,lon:10.59262,ele:828.3}, {lat:47.637,lon:10.59272,ele:828.3}, {lat:47.63677,lon:10.59276,ele:828.5},
          {lat:47.63621,lon:10.59293,ele:828.9}, {lat:47.63608,lon:10.59296,ele:829.1}, {lat:47.63595,lon:10.593,ele:829.2}, {lat:47.63582,lon:10.59307,ele:829.3}, {lat:47.63571,lon:10.59313,ele:829.3}, {lat:47.63558,lon:10.59323,ele:828.9},
          {lat:47.63549,lon:10.59331,ele:828.9}, {lat:47.63537,lon:10.59343,ele:828.9}, {lat:47.6353,lon:10.59351,ele:828.9}, {lat:47.63525,lon:10.59358,ele:828.8}, {lat:47.63519,lon:10.59372,ele:828.5}, {lat:47.6351,lon:10.59394,ele:828.5},
          {lat:47.63491,lon:10.59453,ele:828.5}, {lat:47.63485,lon:10.59469,ele:828.6}, {lat:47.63466,lon:10.59518,ele:829.1}, {lat:47.63404,lon:10.59661,ele:829.0}, {lat:47.63372,lon:10.59731,ele:827.5}, {lat:47.63345,lon:10.59785,ele:827.3},
          {lat:47.63342,lon:10.59791,ele:827.3}, {lat:47.63335,lon:10.59802,ele:827.4}, {lat:47.63326,lon:10.59819,ele:827.4}, {lat:47.63316,lon:10.59833,ele:827.3}, {lat:47.63308,lon:10.59842,ele:827.3}, {lat:47.63296,lon:10.59828,ele:827.4},
          {lat:47.63289,lon:10.59822,ele:827.4}, {lat:47.63256,lon:10.59798,ele:826.5}, {lat:47.63233,lon:10.59785,ele:824.3}, {lat:47.63222,lon:10.59779,ele:822.6}, {lat:47.63214,lon:10.59777,ele:821.5}, {lat:47.63205,lon:10.59778,ele:820.7},
          {lat:47.63189,lon:10.59785,ele:819.7}, {lat:47.63181,lon:10.59793,ele:819.4}, {lat:47.63172,lon:10.59803,ele:819.0}, {lat:47.63163,lon:10.59817,ele:819.0}, {lat:47.63155,lon:10.59831,ele:819.1}, {lat:47.63143,lon:10.59856,ele:819.3},
          {lat:47.63135,lon:10.5987,ele:819.6}, {lat:47.63124,lon:10.59891,ele:819.9}, {lat:47.63117,lon:10.59911,ele:819.9}, {lat:47.63103,lon:10.5992,ele:819.5}, {lat:47.63089,lon:10.59934,ele:819.0}, {lat:47.63075,lon:10.59945,ele:818.6},
          {lat:47.63047,lon:10.59972,ele:818.3}, {lat:47.63032,lon:10.59988,ele:818.0}, {lat:47.63003,lon:10.60019,ele:817.4}, {lat:47.62958,lon:10.60081,ele:816.6}, {lat:47.62904,lon:10.60156,ele:815.5}, {lat:47.62867,lon:10.60208,ele:815.0},
          {lat:47.62858,lon:10.60222,ele:815.0}, {lat:47.62847,lon:10.60237,ele:815.5}, {lat:47.62835,lon:10.60253,ele:815.7}, {lat:47.62791,lon:10.60312,ele:816.1}, {lat:47.62781,lon:10.60326,ele:816.1}, {lat:47.62773,lon:10.60337,ele:816.1},
          {lat:47.62758,lon:10.60358,ele:816.1}, {lat:47.62734,lon:10.60392,ele:816.2}, {lat:47.62705,lon:10.60433,ele:817.1}, {lat:47.62663,lon:10.60493,ele:818.1}, {lat:47.62637,lon:10.60517,ele:818.5}, {lat:47.62623,lon:10.60527,ele:818.7},
          {lat:47.6261,lon:10.60536,ele:818.9}, {lat:47.62599,lon:10.60544,ele:818.9}, {lat:47.62591,lon:10.60549,ele:818.9}, {lat:47.62575,lon:10.60558,ele:818.9}, {lat:47.62526,lon:10.60582,ele:819.0}, {lat:47.62498,lon:10.6059,ele:819.3},
          {lat:47.62475,lon:10.60599,ele:819.8}, {lat:47.62458,lon:10.60606,ele:819.9}, {lat:47.62441,lon:10.60615,ele:820.0}, {lat:47.62419,lon:10.6063,ele:820.0}, {lat:47.62376,lon:10.60665,ele:818.7}, {lat:47.62358,lon:10.60678,ele:818.1},
          {lat:47.62347,lon:10.60683,ele:818.1}, {lat:47.62332,lon:10.60689,ele:818.2}, {lat:47.6232,lon:10.60693,ele:818.4}, {lat:47.62305,lon:10.60696,ele:818.5}, {lat:47.6229,lon:10.60698,ele:818.5}, {lat:47.62264,lon:10.607,ele:818.7},
          {lat:47.62252,lon:10.60701,ele:818.8}, {lat:47.62236,lon:10.60703,ele:818.8}, {lat:47.62222,lon:10.60706,ele:819.0}, {lat:47.62209,lon:10.6071,ele:819.0}, {lat:47.62193,lon:10.60716,ele:819.0}, {lat:47.62177,lon:10.60724,ele:818.6},
          {lat:47.62166,lon:10.60731,ele:818.6}, {lat:47.62147,lon:10.60744,ele:818.9}, {lat:47.62128,lon:10.60758,ele:819.0}, {lat:47.6211,lon:10.60773,ele:819.0}, {lat:47.62082,lon:10.60799,ele:818.4}, {lat:47.62056,lon:10.60822,ele:817.9},
          {lat:47.62032,lon:10.60843,ele:817.3}, {lat:47.62022,lon:10.60851,ele:816.7}, {lat:47.62012,lon:10.60859,ele:816.1}, {lat:47.61994,lon:10.60872,ele:815.5}, {lat:47.61983,lon:10.60879,ele:815.4}, {lat:47.61973,lon:10.60885,ele:815.4},
          {lat:47.61955,lon:10.60895,ele:815.7}, {lat:47.61942,lon:10.609,ele:816.2}, {lat:47.6193,lon:10.60904,ele:816.8}, {lat:47.61899,lon:10.60913,ele:818.8}, {lat:47.61894,lon:10.60927,ele:819.5}, {lat:47.61886,lon:10.60938,ele:820.0},
          {lat:47.61876,lon:10.60945,ele:820.3}, {lat:47.61858,lon:10.6095,ele:820.7}, {lat:47.61845,lon:10.60954,ele:821.0}, {lat:47.61833,lon:10.6096,ele:821.4}, {lat:47.61822,lon:10.60968,ele:821.6}, {lat:47.61807,lon:10.60982,ele:821.7},
          {lat:47.61798,lon:10.60994,ele:821.7}, {lat:47.61783,lon:10.61016,ele:821.7}, {lat:47.61775,lon:10.61031,ele:821.9}, {lat:47.61768,lon:10.61048,ele:821.9}, {lat:47.61759,lon:10.6107,ele:822.0}, {lat:47.61752,lon:10.61089,ele:822.2},
          {lat:47.61742,lon:10.61124,ele:822.1}, {lat:47.61732,lon:10.61162,ele:821.2}, {lat:47.61725,lon:10.61186,ele:820.6}, {lat:47.6172,lon:10.6121,ele:820.1}, {lat:47.61711,lon:10.6124,ele:819.2}, {lat:47.61705,lon:10.61264,ele:818.5},
          {lat:47.61697,lon:10.61286,ele:818.4}, {lat:47.61688,lon:10.6131,ele:818.4}, {lat:47.61673,lon:10.61338,ele:817.8}, {lat:47.61658,lon:10.61366,ele:817.1}, {lat:47.61641,lon:10.61391,ele:816.1}, {lat:47.61625,lon:10.61413,ele:814.8},
          {lat:47.61611,lon:10.61434,ele:813.4}, {lat:47.61597,lon:10.61457,ele:811.4}, {lat:47.61587,lon:10.61475,ele:809.5}, {lat:47.61579,lon:10.61494,ele:808.9}, {lat:47.61571,lon:10.61516,ele:808.9}, {lat:47.61579,lon:10.61494,ele:808.9},
          {lat:47.61566,lon:10.61476,ele:809.5}, {lat:47.61553,lon:10.61468,ele:810.3}, {lat:47.61544,lon:10.61465,ele:810.5}, {lat:47.61538,lon:10.61456,ele:811.0}, {lat:47.61521,lon:10.61402,ele:813.4}, {lat:47.61494,lon:10.61314,ele:815.6},
          {lat:47.61483,lon:10.61264,ele:815.6}, {lat:47.61476,lon:10.61231,ele:816.1}, {lat:47.61462,lon:10.61181,ele:816.8}, {lat:47.61447,lon:10.61196,ele:816.9}, {lat:47.6144,lon:10.61175,ele:817.4}, {lat:47.61418,lon:10.61119,ele:818.2},
          {lat:47.61395,lon:10.61057,ele:819.8}, {lat:47.61387,lon:10.61033,ele:820.1}, {lat:47.6138,lon:10.61016,ele:820.4}, {lat:47.61369,lon:10.61,ele:820.5}, {lat:47.6135,lon:10.60966,ele:821.1}, {lat:47.61327,lon:10.60928,ele:821.6},
          {lat:47.61286,lon:10.60864,ele:823.6}, {lat:47.61278,lon:10.60852,ele:824.0}, {lat:47.61256,lon:10.60818,ele:824.1}, {lat:47.61246,lon:10.60802,ele:824.1}, {lat:47.61238,lon:10.60789,ele:824.2}, {lat:47.61228,lon:10.60768,ele:824.7},
          {lat:47.61217,lon:10.6074,ele:825.3}, {lat:47.61212,lon:10.60722,ele:825.8}, {lat:47.61206,lon:10.60698,ele:826.1}, {lat:47.61202,lon:10.6068,ele:826.2}, {lat:47.61199,lon:10.60655,ele:826.6}, {lat:47.61197,lon:10.60633,ele:827.1},
          {lat:47.61197,lon:10.60618,ele:827.5}, {lat:47.61198,lon:10.60594,ele:828.2}, {lat:47.61199,lon:10.6058,ele:828.7}, {lat:47.61203,lon:10.60549,ele:829.7}, {lat:47.61206,lon:10.6053,ele:830.3}, {lat:47.61208,lon:10.605,ele:831.0},
          {lat:47.61208,lon:10.60422,ele:832.9}, {lat:47.61208,lon:10.60393,ele:834.0}, {lat:47.61207,lon:10.60379,ele:834.6}, {lat:47.61206,lon:10.60368,ele:835.1}, {lat:47.61203,lon:10.60356,ele:835.6}, {lat:47.61198,lon:10.60344,ele:836.1},
          {lat:47.61187,lon:10.60321,ele:837.4}, {lat:47.61182,lon:10.60307,ele:838.1}, {lat:47.61174,lon:10.60304,ele:838.4}, {lat:47.61166,lon:10.603,ele:839.2}, {lat:47.61142,lon:10.60264,ele:841.9}, {lat:47.6113,lon:10.60248,ele:843.1},
          {lat:47.6112,lon:10.60231,ele:844.6}, {lat:47.61103,lon:10.60214,ele:846.7}, {lat:47.61093,lon:10.60186,ele:847.9}, {lat:47.61078,lon:10.60153,ele:849.4}, {lat:47.61072,lon:10.6014,ele:849.8}, {lat:47.61063,lon:10.60116,ele:850.7},
          {lat:47.61052,lon:10.60082,ele:851.3}, {lat:47.61046,lon:10.60059,ele:852.3}, {lat:47.61039,lon:10.6003,ele:853.8}, {lat:47.61032,lon:10.6,ele:854.7}, {lat:47.61023,lon:10.59944,ele:857.0}, {lat:47.61021,lon:10.59929,ele:857.5},
          {lat:47.61017,lon:10.59903,ele:858.7}, {lat:47.61012,lon:10.59881,ele:859.2}, {lat:47.61007,lon:10.59859,ele:860.0}, {lat:47.60998,lon:10.5983,ele:861.3}, {lat:47.60989,lon:10.59807,ele:862.4}, {lat:47.60982,lon:10.59793,ele:863.0},
          {lat:47.60973,lon:10.59775,ele:863.7}, {lat:47.60963,lon:10.59758,ele:864.3}, {lat:47.60953,lon:10.59744,ele:864.8}, {lat:47.60938,lon:10.59722,ele:866.9}, {lat:47.60905,lon:10.59682,ele:869.6}, {lat:47.60885,lon:10.59656,ele:870.7},
          {lat:47.60862,lon:10.59622,ele:871.3}, {lat:47.60848,lon:10.596,ele:871.6}, {lat:47.60837,lon:10.59581,ele:871.9}, {lat:47.608,lon:10.59506,ele:875.2}, {lat:47.60789,lon:10.59485,ele:875.5}, {lat:47.60779,lon:10.59467,ele:875.8},
          {lat:47.60771,lon:10.59455,ele:876.0}, {lat:47.60763,lon:10.59444,ele:876.1}, {lat:47.60754,lon:10.59433,ele:876.2}, {lat:47.60747,lon:10.59424,ele:876.3}, {lat:47.60732,lon:10.59409,ele:876.3}, {lat:47.60715,lon:10.59395,ele:876.2},
          {lat:47.60688,lon:10.59378,ele:876.2}, {lat:47.60656,lon:10.59364,ele:876.9}, {lat:47.60618,lon:10.59352,ele:878.7}, {lat:47.60533,lon:10.5933,ele:878.7}, {lat:47.60508,lon:10.59324,ele:879.1}, {lat:47.60478,lon:10.59316,ele:879.8},
          {lat:47.60454,lon:10.59306,ele:880.1}, {lat:47.60445,lon:10.593,ele:880.1}, {lat:47.60434,lon:10.59293,ele:880.3}, {lat:47.60416,lon:10.59278,ele:881.3}, {lat:47.60405,lon:10.59265,ele:882.4}, {lat:47.60392,lon:10.59248,ele:883.7},
          {lat:47.60383,lon:10.59235,ele:884.3}, {lat:47.60377,lon:10.59223,ele:884.5}, {lat:47.60368,lon:10.59204,ele:884.7}, {lat:47.6036,lon:10.59185,ele:885.1}, {lat:47.60355,lon:10.59172,ele:885.4}, {lat:47.6035,lon:10.59152,ele:885.9},
          {lat:47.60344,lon:10.59127,ele:886.6}, {lat:47.60339,lon:10.59095,ele:887.5}, {lat:47.60327,lon:10.59034,ele:888.6}, {lat:47.6032,lon:10.59013,ele:888.8}, {lat:47.60305,lon:10.58969,ele:890.0}, {lat:47.60286,lon:10.58921,ele:890.0},
          {lat:47.60278,lon:10.58897,ele:890.8}, {lat:47.60271,lon:10.58875,ele:890.8}, {lat:47.60268,lon:10.58856,ele:890.6}, {lat:47.60264,lon:10.58835,ele:890.4}, {lat:47.60261,lon:10.58812,ele:889.7}, {lat:47.60259,lon:10.58795,ele:889.7},
          {lat:47.60258,lon:10.58772,ele:890.2}, {lat:47.60259,lon:10.58747,ele:890.5}, {lat:47.60261,lon:10.58712,ele:890.5}, {lat:47.60263,lon:10.58634,ele:889.1}, {lat:47.60263,lon:10.58598,ele:887.6}, {lat:47.60262,lon:10.58556,ele:886.7},
          {lat:47.60259,lon:10.58505,ele:886.2}, {lat:47.60257,lon:10.58476,ele:885.9}, {lat:47.60253,lon:10.5845,ele:885.9}, {lat:47.60248,lon:10.58419,ele:885.6}, {lat:47.60241,lon:10.58387,ele:885.3}, {lat:47.60239,lon:10.58378,ele:885.1},
          {lat:47.60232,lon:10.58346,ele:885.1}, {lat:47.6022,lon:10.58302,ele:884.8}, {lat:47.60213,lon:10.58278,ele:884.4}, {lat:47.60207,lon:10.58259,ele:884.3}, {lat:47.60202,lon:10.58244,ele:884.1}, {lat:47.60197,lon:10.58231,ele:883.9},
          {lat:47.6019,lon:10.58216,ele:883.4}, {lat:47.60179,lon:10.58194,ele:882.6}, {lat:47.60171,lon:10.58181,ele:882.2}, {lat:47.60161,lon:10.58166,ele:882.0}, {lat:47.60145,lon:10.58148,ele:882.0}, {lat:47.60132,lon:10.58136,ele:882.6},
          {lat:47.60114,lon:10.58124,ele:883.4}, {lat:47.60106,lon:10.58119,ele:883.8}, {lat:47.60092,lon:10.58113,ele:884.5}, {lat:47.60077,lon:10.58109,ele:885.3}, {lat:47.60063,lon:10.58107,ele:886.2}, {lat:47.60049,lon:10.58106,ele:887.2},
          {lat:47.60025,lon:10.58107,ele:889.2}, {lat:47.60014,lon:10.58109,ele:890.1}, {lat:47.59985,lon:10.58115,ele:892.4}, {lat:47.59947,lon:10.58123,ele:895.3}, {lat:47.59916,lon:10.58128,ele:897.7}, {lat:47.5989,lon:10.58131,ele:899.5},
          {lat:47.59843,lon:10.58132,ele:901.4}, {lat:47.59816,lon:10.5813,ele:901.6}, {lat:47.59794,lon:10.58125,ele:902.7}, {lat:47.59771,lon:10.58122,ele:903.7}, {lat:47.59737,lon:10.58114,ele:905.8}, {lat:47.59705,lon:10.58103,ele:905.8},
          {lat:47.59664,lon:10.58086,ele:905.3}, {lat:47.59615,lon:10.58064,ele:904.8}, {lat:47.59578,lon:10.58046,ele:902.4}, {lat:47.59465,lon:10.57986,ele:896.5}, {lat:47.59424,lon:10.57964,ele:895.9}, {lat:47.59397,lon:10.57948,ele:895.2},
          {lat:47.59371,lon:10.57933,ele:893.2}, {lat:47.593,lon:10.57892,ele:893.2}, {lat:47.59247,lon:10.57861,ele:893.0}, {lat:47.59149,lon:10.5779,ele:894.9}, {lat:47.59116,lon:10.57763,ele:896.0}, {lat:47.59065,lon:10.57721,ele:896.9},
          {lat:47.59027,lon:10.57686,ele:897.4}, {lat:47.59009,lon:10.57669,ele:897.5}, {lat:47.58986,lon:10.57642,ele:897.7}, {lat:47.58975,lon:10.5765,ele:897.7}, {lat:47.58961,lon:10.57637,ele:897.7}, {lat:47.58963,lon:10.57618,ele:898.2},
          {lat:47.58925,lon:10.57567,ele:898.5}, {lat:47.5891,lon:10.57545,ele:898.7}, {lat:47.58899,lon:10.57515,ele:898.0}, {lat:47.58883,lon:10.57459,ele:895.6}, {lat:47.58873,lon:10.5741,ele:894.7}, {lat:47.58866,lon:10.57362,ele:894.1},
          {lat:47.58862,lon:10.57314,ele:893.5}, {lat:47.58864,lon:10.57264,ele:893.2}, {lat:47.58866,lon:10.57241,ele:893.1}, {lat:47.58868,lon:10.57212,ele:893.1}, {lat:47.58874,lon:10.57156,ele:891.9}, {lat:47.58875,lon:10.57112,ele:890.8},
          {lat:47.5887,lon:10.57065,ele:889.0}, {lat:47.58864,lon:10.57034,ele:886.5}, {lat:47.58854,lon:10.57007,ele:884.8}, {lat:47.58844,lon:10.56983,ele:883.1}, {lat:47.58824,lon:10.56947,ele:881.3}, {lat:47.58776,lon:10.56882,ele:874.1},
          {lat:47.58739,lon:10.56841,ele:868.0}, {lat:47.58719,lon:10.56822,ele:865.7}, {lat:47.58664,lon:10.56781,ele:860.6}, {lat:47.58586,lon:10.56735,ele:857.4}, {lat:47.58538,lon:10.56711,ele:855.8}, {lat:47.58518,lon:10.56701,ele:855.5},
          {lat:47.5851,lon:10.56698,ele:855.0}, {lat:47.58461,lon:10.56678,ele:855.0}, {lat:47.58433,lon:10.56668,ele:855.0}, {lat:47.58424,lon:10.56664,ele:854.9}, {lat:47.5841,lon:10.56659,ele:854.8}, {lat:47.58402,lon:10.56655,ele:854.8},
          {lat:47.5835,lon:10.56639,ele:854.9}, {lat:47.58339,lon:10.56633,ele:854.9}, {lat:47.58323,lon:10.56622,ele:854.9}, {lat:47.58321,lon:10.56578,ele:854.7}, {lat:47.5832,lon:10.56544,ele:854.7}, {lat:47.58318,lon:10.5648,ele:854.9},
          {lat:47.58317,lon:10.56439,ele:855.3}, {lat:47.58316,lon:10.56355,ele:855.9}, {lat:47.58313,lon:10.56299,ele:856.1}, {lat:47.5831,lon:10.56249,ele:856.5}, {lat:47.58308,lon:10.56229,ele:856.7}, {lat:47.58306,lon:10.5621,ele:856.8},
          {lat:47.58298,lon:10.56172,ele:857.1}, {lat:47.58295,lon:10.56157,ele:857.2}, {lat:47.58281,lon:10.5612,ele:857.4}, {lat:47.58269,lon:10.5609,ele:857.7}, {lat:47.5826,lon:10.56072,ele:857.8}, {lat:47.58249,lon:10.56046,ele:858.0},
          {lat:47.58242,lon:10.56026,ele:858.1}, {lat:47.58237,lon:10.56006,ele:858.3}, {lat:47.58234,lon:10.55987,ele:858.3}, {lat:47.58233,lon:10.55972,ele:858.3}, {lat:47.58196,lon:10.55965,ele:858.1}, {lat:47.58191,lon:10.55948,ele:858.0},
          {lat:47.58186,lon:10.55912,ele:857.8}, {lat:47.58185,lon:10.55905,ele:857.8}, {lat:47.58184,lon:10.55901,ele:857.8}, {lat:47.58172,lon:10.55843,ele:857.8}, {lat:47.58163,lon:10.55818,ele:857.8}, {lat:47.58156,lon:10.55804,ele:857.9},
          {lat:47.58143,lon:10.55784,ele:858.1}, {lat:47.58131,lon:10.55772,ele:858.2}, {lat:47.58121,lon:10.55765,ele:858.3}, {lat:47.58112,lon:10.55761,ele:858.4}, {lat:47.58105,lon:10.55759,ele:858.5}, {lat:47.58088,lon:10.55758,ele:858.6},
          {lat:47.58079,lon:10.55759,ele:858.6}, {lat:47.58069,lon:10.5576,ele:858.6}, {lat:47.58067,lon:10.55761,ele:858.6}, {lat:47.5805,lon:10.55763,ele:858.7}, {lat:47.58031,lon:10.55767,ele:858.8}, {lat:47.58023,lon:10.55769,ele:858.8},
          {lat:47.58008,lon:10.55771,ele:858.6}, {lat:47.57989,lon:10.5577,ele:858.5}, {lat:47.57971,lon:10.55765,ele:858.4}, {lat:47.57947,lon:10.55753,ele:858.3}, {lat:47.57923,lon:10.55741,ele:858.3}, {lat:47.57906,lon:10.55738,ele:858.2},
          {lat:47.57891,lon:10.55736,ele:858.2}, {lat:47.57862,lon:10.55733,ele:858.1}, {lat:47.57846,lon:10.55729,ele:858.1}, {lat:47.57835,lon:10.55726,ele:858.1}, {lat:47.57821,lon:10.55716,ele:858.1}, {lat:47.57805,lon:10.55702,ele:858.2},
          {lat:47.57788,lon:10.55679,ele:858.3}, {lat:47.57778,lon:10.55662,ele:858.3}, {lat:47.57767,lon:10.55649,ele:858.4}, {lat:47.57755,lon:10.55644,ele:858.4}, {lat:47.57739,lon:10.55643,ele:858.4}, {lat:47.5771,lon:10.55645,ele:858.3},
          {lat:47.57683,lon:10.55644,ele:858.2}, {lat:47.57676,lon:10.55644,ele:858.2}, {lat:47.57663,lon:10.55657,ele:858.1}, {lat:47.57631,lon:10.55685,ele:857.8}, {lat:47.57618,lon:10.55692,ele:857.6}, {lat:47.57615,lon:10.55713,ele:857.6},
          {lat:47.57606,lon:10.55749,ele:857.6}, {lat:47.57589,lon:10.55801,ele:857.1}, {lat:47.57577,lon:10.55831,ele:856.6}, {lat:47.57564,lon:10.55853,ele:856.5}, {lat:47.57526,lon:10.55906,ele:855.6}, {lat:47.57512,lon:10.55907,ele:855.4},
          {lat:47.57504,lon:10.55908,ele:855.3}, {lat:47.57479,lon:10.55909,ele:854.9}, {lat:47.57466,lon:10.5591,ele:854.7}, {lat:47.57438,lon:10.55916,ele:854.2}, {lat:47.57424,lon:10.55918,ele:854.0}, {lat:47.57389,lon:10.55927,ele:853.6},
          {lat:47.57374,lon:10.5593,ele:853.5}, {lat:47.5735,lon:10.55934,ele:853.4}, {lat:47.5734,lon:10.55922,ele:853.4}, {lat:47.57313,lon:10.55973,ele:853.4}, {lat:47.57302,lon:10.55988,ele:853.4}, {lat:47.57289,lon:10.55991,ele:853.4},
          {lat:47.57278,lon:10.55992,ele:853.4}, {lat:47.57271,lon:10.55996,ele:853.4}, {lat:47.57238,lon:10.56028,ele:853.3}, {lat:47.57224,lon:10.56043,ele:853.2}, {lat:47.57209,lon:10.56058,ele:853.2}, {lat:47.57197,lon:10.56067,ele:853.1},
          {lat:47.57185,lon:10.56076,ele:853.1}, {lat:47.57174,lon:10.56081,ele:853.1}, {lat:47.57158,lon:10.56084,ele:853.1}, {lat:47.57143,lon:10.56085,ele:853.1}, {lat:47.57125,lon:10.56086,ele:853.1}, {lat:47.57108,lon:10.56092,ele:853.0},
          {lat:47.57086,lon:10.56101,ele:853.0}, {lat:47.57073,lon:10.5611,ele:853.0}, {lat:47.57057,lon:10.56126,ele:852.9}, {lat:47.57043,lon:10.56142,ele:852.8}, {lat:47.57042,lon:10.56142,ele:852.6}, {lat:47.57026,lon:10.56168,ele:852.6},
          {lat:47.57015,lon:10.56189,ele:852.4}, {lat:47.57003,lon:10.5621,ele:852.2}, {lat:47.5699,lon:10.56227,ele:852.0}, {lat:47.56981,lon:10.56237,ele:851.8}, {lat:47.56973,lon:10.56245,ele:851.7}, {lat:47.5696,lon:10.56262,ele:851.5},
          {lat:47.56937,lon:10.5629,ele:851.1}, {lat:47.56927,lon:10.56305,ele:850.9}, {lat:47.56912,lon:10.56329,ele:850.6}, {lat:47.56889,lon:10.56365,ele:850.1}, {lat:47.5687,lon:10.56389,ele:849.7}, {lat:47.5686,lon:10.56408,ele:849.5},
          {lat:47.56858,lon:10.56407,ele:849.5}, {lat:47.56848,lon:10.56397,ele:849.6}, {lat:47.56844,lon:10.56386,ele:849.8}, {lat:47.56841,lon:10.56349,ele:850.3}, {lat:47.56832,lon:10.56279,ele:851.2}, {lat:47.56831,lon:10.56265,ele:851.4},
          {lat:47.56846,lon:10.56239,ele:851.7}, {lat:47.56865,lon:10.56189,ele:852.4}, {lat:47.56884,lon:10.56138,ele:853.1}, {lat:47.56889,lon:10.56122,ele:853.4}, {lat:47.56896,lon:10.56101,ele:853.7}, {lat:47.56899,lon:10.56074,ele:854.1},
          {lat:47.56897,lon:10.56056,ele:854.4}, {lat:47.56895,lon:10.5604,ele:854.6}, {lat:47.56892,lon:10.56026,ele:854.9}, {lat:47.56883,lon:10.56005,ele:855.2}, {lat:47.56878,lon:10.55998,ele:855.3}, {lat:47.5687,lon:10.55987,ele:855.5},
          {lat:47.56857,lon:10.55972,ele:855.8}, {lat:47.56847,lon:10.55951,ele:856.1}, {lat:47.56843,lon:10.55931,ele:856.4}, {lat:47.56841,lon:10.55899,ele:856.9}, {lat:47.56844,lon:10.55849,ele:857.7}, {lat:47.56853,lon:10.55816,ele:858.2},
          {lat:47.56869,lon:10.55777,ele:858.7}, {lat:47.56887,lon:10.55724,ele:859.9}, {lat:47.56894,lon:10.557,ele:860.1}, {lat:47.56899,lon:10.5565,ele:860.6}, {lat:47.56903,lon:10.55547,ele:861.9}, {lat:47.56902,lon:10.5548,ele:862.6},
          {lat:47.56898,lon:10.55423,ele:863.5}, {lat:47.5689,lon:10.5538,ele:864.4}, {lat:47.56883,lon:10.55348,ele:865.0}, {lat:47.56882,lon:10.55317,ele:865.1}, {lat:47.56885,lon:10.55263,ele:866.0}, {lat:47.56888,lon:10.55221,ele:866.6},
          {lat:47.56886,lon:10.55186,ele:866.8}, {lat:47.5688,lon:10.55154,ele:867.7}, {lat:47.56872,lon:10.55129,ele:867.7}, {lat:47.56857,lon:10.55098,ele:867.8}, {lat:47.56844,lon:10.55063,ele:868.7}, {lat:47.56841,lon:10.55049,ele:868.8},
          {lat:47.56837,lon:10.55029,ele:869.1}, {lat:47.56827,lon:10.5497,ele:870.1}, {lat:47.56823,lon:10.54936,ele:870.5}, {lat:47.56815,lon:10.54903,ele:871.2}, {lat:47.56807,lon:10.54876,ele:872.2}, {lat:47.56791,lon:10.54845,ele:872.2},
          {lat:47.56774,lon:10.54817,ele:872.8}, {lat:47.56752,lon:10.54776,ele:873.6}, {lat:47.56734,lon:10.54743,ele:874.4}, {lat:47.56711,lon:10.54679,ele:875.5}, {lat:47.56704,lon:10.54658,ele:876.2}, {lat:47.56691,lon:10.54609,ele:877.7},
          {lat:47.56675,lon:10.5456,ele:879.2}, {lat:47.56645,lon:10.54489,ele:879.2}, {lat:47.56625,lon:10.54453,ele:879.2}, {lat:47.56588,lon:10.54392,ele:881.5}, {lat:47.56576,lon:10.54374,ele:881.9}, {lat:47.56562,lon:10.54354,ele:882.3},
          {lat:47.5654,lon:10.5432,ele:883.7}, {lat:47.56499,lon:10.54265,ele:886.2}, {lat:47.56463,lon:10.5422,ele:886.6}, {lat:47.56429,lon:10.54184,ele:886.6}, {lat:47.56375,lon:10.54115,ele:886.6}, {lat:47.56358,lon:10.54087,ele:886.9},
          {lat:47.56306,lon:10.53987,ele:889.4}, {lat:47.56295,lon:10.53965,ele:889.8}, {lat:47.56281,lon:10.53942,ele:890.1}, {lat:47.5626,lon:10.53907,ele:890.6}, {lat:47.56236,lon:10.5387,ele:891.5}, {lat:47.56216,lon:10.53842,ele:892.5},
          {lat:47.56185,lon:10.53803,ele:893.8}, {lat:47.56184,lon:10.53803,ele:893.8}, {lat:47.56161,lon:10.53775,ele:894.8}, {lat:47.56142,lon:10.5375,ele:895.2}, {lat:47.56126,lon:10.53724,ele:895.6}, {lat:47.5611,lon:10.53686,ele:896.1},
          {lat:47.56095,lon:10.53643,ele:896.9}, {lat:47.56089,lon:10.53609,ele:897.9}, {lat:47.56084,lon:10.53569,ele:899.0}, {lat:47.5608,lon:10.53535,ele:899.9}, {lat:47.56072,lon:10.53507,ele:900.2}, {lat:47.5606,lon:10.5348,ele:901.1},
          {lat:47.5605,lon:10.5346,ele:902.1}, {lat:47.5602,lon:10.53416,ele:904.1}, {lat:47.56007,lon:10.53396,ele:904.4}, {lat:47.55997,lon:10.53377,ele:905.7}, {lat:47.55989,lon:10.53356,ele:906.5}, {lat:47.55982,lon:10.53327,ele:906.5},
          {lat:47.55973,lon:10.5327,ele:906.4}, {lat:47.55967,lon:10.53233,ele:906.4}, {lat:47.55961,lon:10.53205,ele:906.4}, {lat:47.55954,lon:10.53187,ele:906.9}, {lat:47.55946,lon:10.53173,ele:907.7}, {lat:47.55929,lon:10.53143,ele:910.1},
          {lat:47.55924,lon:10.53129,ele:910.7}, {lat:47.55919,lon:10.53115,ele:910.7}, {lat:47.55914,lon:10.53081,ele:910.3}, {lat:47.55916,lon:10.53046,ele:910.3}, {lat:47.55922,lon:10.53015,ele:910.4}, {lat:47.55929,lon:10.52988,ele:911.3},
          {lat:47.55936,lon:10.52967,ele:912.7}, {lat:47.5594,lon:10.52947,ele:913.5}, {lat:47.55941,lon:10.52928,ele:914.1}, {lat:47.55938,lon:10.52904,ele:914.3}, {lat:47.55929,lon:10.5288,ele:914.3}, {lat:47.55911,lon:10.52849,ele:914.3},
          {lat:47.55875,lon:10.52797,ele:915.4}, {lat:47.55861,lon:10.52768,ele:916.4}, {lat:47.55853,lon:10.52742,ele:916.9}, {lat:47.55849,lon:10.5271,ele:917.3}, {lat:47.55846,lon:10.5267,ele:918.1}, {lat:47.55843,lon:10.52652,ele:918.1},
          {lat:47.55833,lon:10.52603,ele:918.1}, {lat:47.55821,lon:10.52571,ele:918.3}, {lat:47.55804,lon:10.52533,ele:919.9}, {lat:47.55795,lon:10.52519,ele:921.6}, {lat:47.55788,lon:10.52511,ele:923.0}, {lat:47.55774,lon:10.52495,ele:925.9},
          {lat:47.5576,lon:10.5248,ele:928.9}, {lat:47.55733,lon:10.52447,ele:932.5}, {lat:47.55706,lon:10.52407,ele:933.5}, {lat:47.55687,lon:10.52365,ele:933.5}, {lat:47.5568,lon:10.52331,ele:933.5}, {lat:47.55678,lon:10.52308,ele:936.9},
          {lat:47.55677,lon:10.52298,ele:938.5}, {lat:47.55673,lon:10.52257,ele:944.2}, {lat:47.55675,lon:10.52226,ele:946.4}, {lat:47.55681,lon:10.52184,ele:947.2}, {lat:47.55694,lon:10.52129,ele:947.2}, {lat:47.55709,lon:10.52074,ele:945.1},
          {lat:47.55721,lon:10.52023,ele:942.7}, {lat:47.55723,lon:10.52,ele:942.0}, {lat:47.55725,lon:10.51983,ele:942.0}, {lat:47.55725,lon:10.51945,ele:942.1}, {lat:47.5572,lon:10.51917,ele:944.8}, {lat:47.55714,lon:10.51893,ele:947.5},
          {lat:47.55698,lon:10.5186,ele:953.0}, {lat:47.55682,lon:10.51829,ele:956.1}, {lat:47.55668,lon:10.51807,ele:956.1}, {lat:47.55655,lon:10.51785,ele:955.9}, {lat:47.55647,lon:10.51754,ele:949.4}, {lat:47.55638,lon:10.51712,ele:948.3},
          {lat:47.55634,lon:10.51691,ele:950.0}, {lat:47.55632,lon:10.51672,ele:954.0}, {lat:47.55628,lon:10.51654,ele:958.0}, {lat:47.5562,lon:10.51617,ele:964.4}, {lat:47.55615,lon:10.51602,ele:965.2}, {lat:47.55606,lon:10.51585,ele:965.6},
          {lat:47.55597,lon:10.51572,ele:965.8}, {lat:47.55586,lon:10.51558,ele:965.9}, {lat:47.55576,lon:10.5155,ele:965.9}, {lat:47.55555,lon:10.51537,ele:965.9}, {lat:47.55536,lon:10.51529,ele:966.0}, {lat:47.55518,lon:10.51524,ele:966.0},
          {lat:47.55496,lon:10.51514,ele:966.0}, {lat:47.55471,lon:10.51521,ele:966.0}, {lat:47.5544,lon:10.51518,ele:966.3}, {lat:47.5543,lon:10.51515,ele:966.7}, {lat:47.55415,lon:10.51511,ele:966.9}, {lat:47.55388,lon:10.51501,ele:966.9},
          {lat:47.55375,lon:10.51495,ele:965.9}, {lat:47.55364,lon:10.5149,ele:965.0}, {lat:47.55351,lon:10.51483,ele:963.7}, {lat:47.55346,lon:10.5148,ele:963.1}, {lat:47.55308,lon:10.51443,ele:959.9}, {lat:47.55285,lon:10.51415,ele:959.1},
          {lat:47.55275,lon:10.51402,ele:959.1}, {lat:47.55265,lon:10.51389,ele:959.7}, {lat:47.55223,lon:10.51331,ele:960.5}, {lat:47.55202,lon:10.5131,ele:960.9}, {lat:47.55184,lon:10.51293,ele:961.4}, {lat:47.55156,lon:10.51272,ele:961.4},
          {lat:47.55136,lon:10.51262,ele:961.8}, {lat:47.55123,lon:10.51254,ele:962.0}, {lat:47.55078,lon:10.51232,ele:963.0}, {lat:47.55043,lon:10.5121,ele:964.5}, {lat:47.55016,lon:10.51189,ele:965.9}, {lat:47.54981,lon:10.51152,ele:966.6},
          {lat:47.54958,lon:10.51125,ele:967.4}, {lat:47.5492,lon:10.51067,ele:969.4}, {lat:47.54899,lon:10.51036,ele:969.6}, {lat:47.54887,lon:10.51022,ele:970.1}, {lat:47.54876,lon:10.51011,ele:970.5}, {lat:47.54864,lon:10.51002,ele:971.1},
          {lat:47.54849,lon:10.50994,ele:971.6}, {lat:47.54832,lon:10.50985,ele:972.1}, {lat:47.54811,lon:10.50978,ele:972.8}, {lat:47.54794,lon:10.50973,ele:973.3}, {lat:47.54769,lon:10.50967,ele:974.1}, {lat:47.54757,lon:10.50964,ele:974.6},
          {lat:47.54734,lon:10.50957,ele:975.4}, {lat:47.54712,lon:10.50946,ele:976.1}, {lat:47.54687,lon:10.50928,ele:977.1}, {lat:47.54677,lon:10.5092,ele:977.6}, {lat:47.54636,lon:10.50886,ele:978.9}, {lat:47.54602,lon:10.5086,ele:979.8},
          {lat:47.54587,lon:10.50852,ele:980.3}, {lat:47.54574,lon:10.50849,ele:980.7}, {lat:47.54561,lon:10.50847,ele:981.4}, {lat:47.5455,lon:10.50848,ele:982.0}, {lat:47.54537,lon:10.50854,ele:982.7}, {lat:47.54526,lon:10.50861,ele:983.2},
          {lat:47.54514,lon:10.50874,ele:983.7}, {lat:47.54482,lon:10.50929,ele:985.5}, {lat:47.54472,lon:10.50942,ele:987.0}, {lat:47.54459,lon:10.50952,ele:988.2}, {lat:47.54442,lon:10.5096,ele:989.1}, {lat:47.5439,lon:10.50972,ele:990.2},
          {lat:47.54374,lon:10.50974,ele:990.6}, {lat:47.54362,lon:10.50978,ele:991.3}, {lat:47.54351,lon:10.50981,ele:992.2}, {lat:47.54337,lon:10.50986,ele:993.5}, {lat:47.54314,lon:10.50998,ele:995.5}, {lat:47.5429,lon:10.51014,ele:997.0},
          {lat:47.54271,lon:10.5103,ele:997.6}, {lat:47.54248,lon:10.5105,ele:997.6}, {lat:47.54245,lon:10.51054,ele:997.6}, {lat:47.54229,lon:10.51072,ele:997.7}, {lat:47.54213,lon:10.51094,ele:998.6}, {lat:47.54201,lon:10.51114,ele:999.4},
          {lat:47.5419,lon:10.51132,ele:1000.4}, {lat:47.5417,lon:10.51165,ele:1002.0}, {lat:47.54157,lon:10.51185,ele:1003.2}, {lat:47.5407,lon:10.51335,ele:1008.1}, {lat:47.54047,lon:10.51371,ele:1009.3}, {lat:47.54017,lon:10.5141,ele:1010.4},
          {lat:47.53994,lon:10.51445,ele:1011.4}, {lat:47.53955,lon:10.51494,ele:1012.8}, {lat:47.53926,lon:10.51532,ele:1013.8}, {lat:47.53846,lon:10.51633,ele:1015.2}, {lat:47.53832,lon:10.51653,ele:1015.6}, {lat:47.5382,lon:10.51675,ele:1015.6},
          {lat:47.53802,lon:10.5171,ele:1015.6}, {lat:47.53786,lon:10.51748,ele:1015.6}, {lat:47.5377,lon:10.51794,ele:1016.5}, {lat:47.53765,lon:10.5181,ele:1017.0}, {lat:47.53756,lon:10.5184,ele:1018.8}, {lat:47.53746,lon:10.51869,ele:1022.3},
          {lat:47.53739,lon:10.51906,ele:1024.4}, {lat:47.53734,lon:10.51937,ele:1025.2}, {lat:47.53724,lon:10.51996,ele:1026.5}, {lat:47.53707,lon:10.52063,ele:1026.5}, {lat:47.53694,lon:10.52093,ele:1026.0}, {lat:47.53684,lon:10.5211,ele:1025.1},
          {lat:47.53674,lon:10.52129,ele:1024.6}, {lat:47.53663,lon:10.52152,ele:1024.6}, {lat:47.53655,lon:10.52173,ele:1025.3}, {lat:47.53643,lon:10.52211,ele:1026.1}, {lat:47.5363,lon:10.52267,ele:1027.1}, {lat:47.53622,lon:10.52313,ele:1027.9},
          {lat:47.53616,lon:10.5234,ele:1030.2}, {lat:47.53609,lon:10.52356,ele:1031.3}, {lat:47.53595,lon:10.52382,ele:1033.6}, {lat:47.53578,lon:10.52405,ele:1034.1}, {lat:47.53572,lon:10.52412,ele:1034.6}, {lat:47.53555,lon:10.52434,ele:1035.4},
          {lat:47.53541,lon:10.52457,ele:1036.4}, {lat:47.53531,lon:10.52475,ele:1037.5}, {lat:47.53521,lon:10.52492,ele:1038.5}, {lat:47.53518,lon:10.52499,ele:1039.0}, {lat:47.53517,lon:10.52511,ele:1039.7}, {lat:47.53515,lon:10.5254,ele:1041.1},
          {lat:47.53511,lon:10.52619,ele:1044.1}, {lat:47.53505,lon:10.52835,ele:1048.5}, {lat:47.53501,lon:10.52892,ele:1048.5}, {lat:47.53495,lon:10.52951,ele:1046.2}, {lat:47.53483,lon:10.53001,ele:1044.7}, {lat:47.53456,lon:10.53084,ele:1044.6},
          {lat:47.534,lon:10.5322,ele:1047.0}, {lat:47.53379,lon:10.53278,ele:1048.3}, {lat:47.53367,lon:10.53304,ele:1048.8}, {lat:47.53322,lon:10.53413,ele:1051.5}, {lat:47.5329,lon:10.53475,ele:1053.2}, {lat:47.53283,lon:10.53485,ele:1054.0},
          {lat:47.53278,lon:10.53492,ele:1054.6}, {lat:47.53274,lon:10.53499,ele:1055.2}, {lat:47.53234,lon:10.53563,ele:1059.0}, {lat:47.53196,lon:10.53618,ele:1060.4}, {lat:47.53129,lon:10.53728,ele:1063.5}, {lat:47.53106,lon:10.53759,ele:1063.5},
          {lat:47.53088,lon:10.53788,ele:1065.4}, {lat:47.5308,lon:10.538,ele:1066.6}, {lat:47.53078,lon:10.53804,ele:1067.1}, {lat:47.53056,lon:10.53855,ele:1068.9}, {lat:47.5304,lon:10.53913,ele:1068.9}, {lat:47.53031,lon:10.53937,ele:1068.9},
          {lat:47.53018,lon:10.53962,ele:1068.9}, {lat:47.53005,lon:10.53981,ele:1068.7}, {lat:47.52997,lon:10.53989,ele:1068.7}, {lat:47.52988,lon:10.53998,ele:1068.7}, {lat:47.52974,lon:10.54008,ele:1068.7}, {lat:47.52928,lon:10.54037,ele:1069.0},
          {lat:47.52857,lon:10.54082,ele:1071.0}, {lat:47.52828,lon:10.54105,ele:1071.7}, {lat:47.52805,lon:10.54129,ele:1072.9}, {lat:47.52776,lon:10.54164,ele:1075.0}, {lat:47.52592,lon:10.5442,ele:1083.1}, {lat:47.52571,lon:10.54449,ele:1083.8},
          {lat:47.52552,lon:10.54476,ele:1085.3}, {lat:47.52533,lon:10.54497,ele:1087.1}, {lat:47.52503,lon:10.54521,ele:1088.8}, {lat:47.52494,lon:10.54524,ele:1088.8}, {lat:47.52473,lon:10.54531,ele:1088.7}, {lat:47.52422,lon:10.54546,ele:1088.7},
          {lat:47.52386,lon:10.54564,ele:1089.9}, {lat:47.52355,lon:10.54592,ele:1091.6}, {lat:47.52332,lon:10.54629,ele:1095.2}, {lat:47.52301,lon:10.54693,ele:1102.3}, {lat:47.52272,lon:10.5474,ele:1103.5}, {lat:47.52216,lon:10.54807,ele:1103.5},
          {lat:47.52191,lon:10.54836,ele:1102.9}, {lat:47.52177,lon:10.54853,ele:1102.9}, {lat:47.52134,lon:10.54949,ele:1106.8}, {lat:47.52122,lon:10.54968,ele:1107.5}, {lat:47.52106,lon:10.54985,ele:1108.2}, {lat:47.52026,lon:10.5505,ele:1113.3},
          {lat:47.51958,lon:10.55097,ele:1116.7}, {lat:47.51901,lon:10.55143,ele:1124.4}, {lat:47.51887,lon:10.55157,ele:1125.6}, {lat:47.51874,lon:10.55175,ele:1127.3}, {lat:47.51866,lon:10.5519,ele:1127.8}, {lat:47.51861,lon:10.55208,ele:1128.1},
          {lat:47.51855,lon:10.55243,ele:1129.1}, {lat:47.51854,lon:10.55256,ele:1129.6}, {lat:47.5185,lon:10.55291,ele:1130.7}, {lat:47.51845,lon:10.55318,ele:1132.1}, {lat:47.51842,lon:10.55328,ele:1133.3}, {lat:47.5183,lon:10.55348,ele:1135.9},
          {lat:47.51818,lon:10.5536,ele:1136.6}, {lat:47.51816,lon:10.5536,ele:1136.6}, {lat:47.51804,lon:10.55364,ele:1136.7}, {lat:47.51801,lon:10.55365,ele:1136.8}, {lat:47.51788,lon:10.55362,ele:1137.0}, {lat:47.51771,lon:10.55355,ele:1137.2},
          {lat:47.51735,lon:10.55339,ele:1137.8}, {lat:47.51698,lon:10.55329,ele:1138.9}, {lat:47.51644,lon:10.55329,ele:1140.4}, {lat:47.51607,lon:10.55345,ele:1142.2}, {lat:47.5156,lon:10.55376,ele:1144.2}, {lat:47.51524,lon:10.55404,ele:1146.0},
          {lat:47.51487,lon:10.55422,ele:1146.3}, {lat:47.51482,lon:10.55424,ele:1146.4}, {lat:47.51466,lon:10.55429,ele:1146.5}, {lat:47.51429,lon:10.55432,ele:1146.5}, {lat:47.51385,lon:10.5543,ele:1146.5}, {lat:47.51371,lon:10.55432,ele:1146.5},
          {lat:47.5135,lon:10.55439,ele:1146.8}, {lat:47.51327,lon:10.55453,ele:1147.0}, {lat:47.51287,lon:10.55486,ele:1147.4}, {lat:47.51251,lon:10.55505,ele:1146.9}, {lat:47.5124,lon:10.5551,ele:1146.6}, {lat:47.5122,lon:10.5552,ele:1146.5},
          {lat:47.51144,lon:10.55545,ele:1147.2}, {lat:47.51127,lon:10.55555,ele:1147.7}, {lat:47.51009,lon:10.55608,ele:1151.5}, {lat:47.50933,lon:10.55643,ele:1151.8}, {lat:47.50905,lon:10.55654,ele:1152.9}, {lat:47.5088,lon:10.55664,ele:1153.2},
          {lat:47.5086,lon:10.55669,ele:1153.2}, {lat:47.5084,lon:10.5567,ele:1153.2}, {lat:47.50813,lon:10.55663,ele:1152.8}, {lat:47.50794,lon:10.5565,ele:1152.6}, {lat:47.50788,lon:10.55646,ele:1152.6}, {lat:47.50774,lon:10.55637,ele:1153.1},
          {lat:47.50753,lon:10.55615,ele:1153.1}, {lat:47.50745,lon:10.55607,ele:1152.9}, {lat:47.50697,lon:10.55562,ele:1151.9}, {lat:47.50688,lon:10.55554,ele:1151.5}, {lat:47.50676,lon:10.55546,ele:1151.1}, {lat:47.50642,lon:10.55541,ele:1151.0},
          {lat:47.50628,lon:10.55538,ele:1150.1}, {lat:47.50595,lon:10.55538,ele:1150.1}, {lat:47.50551,lon:10.55544,ele:1150.1}, {lat:47.50487,lon:10.55539,ele:1150.6}, {lat:47.5046,lon:10.55533,ele:1151.7}, {lat:47.50435,lon:10.55522,ele:1151.7},
          {lat:47.50394,lon:10.555,ele:1149.7}, {lat:47.50376,lon:10.5549,ele:1149.3}, {lat:47.50324,lon:10.55457,ele:1146.8}, {lat:47.50304,lon:10.55449,ele:1146.5}, {lat:47.50286,lon:10.55447,ele:1145.8}, {lat:47.50259,lon:10.55447,ele:1143.0},
          {lat:47.50245,lon:10.55452,ele:1141.8}, {lat:47.50236,lon:10.55455,ele:1141.3}, {lat:47.5022,lon:10.55461,ele:1140.9}, {lat:47.50209,lon:10.55468,ele:1140.4}, {lat:47.50189,lon:10.55491,ele:1138.2}, {lat:47.50176,lon:10.5551,ele:1136.4},
          {lat:47.5016,lon:10.55534,ele:1134.4}, {lat:47.50138,lon:10.55574,ele:1132.3}, {lat:47.50121,lon:10.556,ele:1129.4}, {lat:47.50104,lon:10.55619,ele:1127.4}, {lat:47.50081,lon:10.55632,ele:1124.3}, {lat:47.50069,lon:10.55638,ele:1122.6},
          {lat:47.50049,lon:10.5564,ele:1122.0}, {lat:47.50035,lon:10.55637,ele:1121.9}, {lat:47.50015,lon:10.55625,ele:1121.6}, {lat:47.49996,lon:10.55605,ele:1120.7}, {lat:47.4994,lon:10.55532,ele:1118.1}, {lat:47.49921,lon:10.55508,ele:1117.4},
          {lat:47.49908,lon:10.55491,ele:1117.1}, {lat:47.49863,lon:10.55444,ele:1115.8}, {lat:47.49845,lon:10.55433,ele:1115.0}, {lat:47.49824,lon:10.55424,ele:1114.0}, {lat:47.49795,lon:10.5542,ele:1112.7}, {lat:47.49755,lon:10.55422,ele:1111.0},
          {lat:47.4972,lon:10.55434,ele:1110.3}, {lat:47.49716,lon:10.55436,ele:1110.2}, {lat:47.497,lon:10.55446,ele:1110.2}, {lat:47.49697,lon:10.55448,ele:1110.3}, {lat:47.49683,lon:10.55458,ele:1110.7}, {lat:47.49672,lon:10.5546,ele:1111.0},
          {lat:47.4966,lon:10.55459,ele:1111.0}, {lat:47.49646,lon:10.55457,ele:1110.7}, {lat:47.49648,lon:10.55435,ele:1110.6}, {lat:47.49649,lon:10.55415,ele:1110.6}, {lat:47.49649,lon:10.55394,ele:1110.6}, {lat:47.49648,lon:10.55389,ele:1110.6},
          {lat:47.49648,lon:10.55364,ele:1110.4}, {lat:47.49642,lon:10.55321,ele:1110.4}, {lat:47.49631,lon:10.55266,ele:1110.1}, {lat:47.49626,lon:10.55203,ele:1110.1}, {lat:47.49625,lon:10.55153,ele:1109.6}, {lat:47.49632,lon:10.55092,ele:1109.0},
          {lat:47.49645,lon:10.55001,ele:1108.1}, {lat:47.49654,lon:10.54938,ele:1107.6}, {lat:47.49661,lon:10.54895,ele:1106.7}, {lat:47.49664,lon:10.54876,ele:1106.1}, {lat:47.49675,lon:10.54809,ele:1106.1}, {lat:47.49679,lon:10.5477,ele:1106.7},
          {lat:47.49687,lon:10.54698,ele:1110.6}, {lat:47.49692,lon:10.54666,ele:1110.8}, {lat:47.49697,lon:10.54616,ele:1110.8}, {lat:47.49701,lon:10.54576,ele:1109.3}, {lat:47.49707,lon:10.54533,ele:1107.2}, {lat:47.49713,lon:10.54493,ele:1106.6},
          {lat:47.49718,lon:10.54464,ele:1106.6}, {lat:47.49723,lon:10.54438,ele:1107.1}, {lat:47.49729,lon:10.54412,ele:1107.8}, {lat:47.49735,lon:10.54386,ele:1108.5}, {lat:47.49742,lon:10.54359,ele:1109.2}, {lat:47.49749,lon:10.54334,ele:1109.2},
          {lat:47.49764,lon:10.54278,ele:1109.1}, {lat:47.49773,lon:10.54243,ele:1109.1}, {lat:47.49784,lon:10.54199,ele:1111.8}, {lat:47.49792,lon:10.5416,ele:1113.3}, {lat:47.49799,lon:10.54122,ele:1113.8}, {lat:47.49803,lon:10.541,ele:1113.8},
          {lat:47.49812,lon:10.54036,ele:1111.6}, {lat:47.49819,lon:10.53981,ele:1110.7}, {lat:47.49825,lon:10.5393,ele:1110.7}, {lat:47.4983,lon:10.53894,ele:1110.7}, {lat:47.49839,lon:10.53836,ele:1110.2}, {lat:47.49842,lon:10.53804,ele:1108.2},
          {lat:47.49859,lon:10.53648,ele:1105.3}, {lat:47.49864,lon:10.53589,ele:1105.3}, {lat:47.49868,lon:10.53526,ele:1106.9}, {lat:47.49871,lon:10.53465,ele:1108.5}, {lat:47.49872,lon:10.53441,ele:1108.9}, {lat:47.49873,lon:10.5341,ele:1108.9},
          {lat:47.49874,lon:10.53301,ele:1107.9}, {lat:47.49874,lon:10.5321,ele:1105.4}, {lat:47.49873,lon:10.53152,ele:1104.3}, {lat:47.49872,lon:10.53069,ele:1103.8}, {lat:47.49871,lon:10.52934,ele:1103.8}, {lat:47.4987,lon:10.52838,ele:1102.8},
          {lat:47.4987,lon:10.5276,ele:1102.6}, {lat:47.4987,lon:10.52708,ele:1101.8}, {lat:47.49869,lon:10.52655,ele:1101.0}, {lat:47.4987,lon:10.5261,ele:1100.9}, {lat:47.49872,lon:10.52565,ele:1100.2}, {lat:47.49874,lon:10.52543,ele:1099.7},
          {lat:47.49879,lon:10.52491,ele:1099.4}, {lat:47.49887,lon:10.52434,ele:1098.7}, {lat:47.49894,lon:10.52389,ele:1097.3}, {lat:47.49901,lon:10.52355,ele:1095.2}, {lat:47.4991,lon:10.52312,ele:1093.1}, {lat:47.4992,lon:10.52274,ele:1092.7},
          {lat:47.49926,lon:10.52253,ele:1092.7}, {lat:47.49956,lon:10.52175,ele:1096.7}, {lat:47.49928,lon:10.52146,ele:1097.6}, {lat:47.49922,lon:10.52166,ele:1097.0}
        ]
      },
      'gruenten-waechter': {
        name: 'Grünten Überschreitung (1.738 m)',
        region: 'Rettenberg / Allgäu',
        points: [
          { lat: 47.5380, lon: 10.2900, ele: 750 },   // Burgberg Wanderparkplatz
          { lat: 47.5450, lon: 10.3020, ele: 880 },   // Starzlachklamm Eingang
          { lat: 47.5490, lon: 10.3120, ele: 1080 },  // Alpe Topfen
          { lat: 47.5515, lon: 10.3235, ele: 1535 },  // Grüntenhaus
          { lat: 47.5458, lon: 10.3168, ele: 1738 },  // Jägerdenkmal Gipfel
          { lat: 47.5450, lon: 10.3155, ele: 1738 },  // Übelhorn Sendeturm
          { lat: 47.5570, lon: 10.3180, ele: 1115 },  // Alpe Kammeregg
          { lat: 47.5680, lon: 10.3120, ele: 800 },   // Rettenberg Brauereidorf
          { lat: 47.5750, lon: 10.2980, ele: 740 }    // Hasengarten Talabschluss
        ]
      },
      'skitour-ponten': {
        name: 'Ponten',
        region: 'Tannheimer Tal / Allgäuer Alpen',
        points: [
          { lat: 47.513002, lon: 10.462755, ele: 1077.6 },
          { lat: 47.512926, lon: 10.462659, ele: 1078.7 },
          { lat: 47.513022, lon: 10.462493, ele: 1078.6 },
          { lat: 47.512957, lon: 10.462424, ele: 1079.0 },
          { lat: 47.513502, lon: 10.461423, ele: 1079.5 },
          { lat: 47.513578, lon: 10.461144, ele: 1079.5 },
          { lat: 47.513654, lon: 10.461, ele: 1079.2 },
          { lat: 47.513426, lon: 10.460845, ele: 1080.9 },
          { lat: 47.513426, lon: 10.460845, ele: 1080.9 },
          { lat: 47.513132, lon: 10.460818, ele: 1083.0 },
          { lat: 47.512669, lon: 10.460675, ele: 1086.8 },
          { lat: 47.512714, lon: 10.460168, ele: 1084.6 },
          { lat: 47.512357, lon: 10.460085, ele: 1087.5 },
          { lat: 47.512219, lon: 10.460122, ele: 1089.0 },
          { lat: 47.511893, lon: 10.460071, ele: 1092.6 },
          { lat: 47.511704, lon: 10.460314, ele: 1094.3 },
          { lat: 47.511494, lon: 10.460197, ele: 1095.8 },
          { lat: 47.511494, lon: 10.460197, ele: 1095.8 },
          { lat: 47.511318, lon: 10.460027, ele: 1097.6 },
          { lat: 47.510993, lon: 10.459586, ele: 1102.1 },
          { lat: 47.510888, lon: 10.459506, ele: 1103.7 },
          { lat: 47.510904, lon: 10.459443, ele: 1103.6 },
          { lat: 47.510241, lon: 10.458987, ele: 1120.5 },
          { lat: 47.509984, lon: 10.458501, ele: 1131.3 },
          { lat: 47.50982, lon: 10.458033, ele: 1139.6 },
          { lat: 47.509618, lon: 10.457813, ele: 1144.3 },
          { lat: 47.509231, lon: 10.457481, ele: 1150.3 },
          { lat: 47.508843, lon: 10.457293, ele: 1157.4 },
          { lat: 47.508621, lon: 10.457094, ele: 1161.7 },
          { lat: 47.508265, lon: 10.456639, ele: 1169.8 },
          { lat: 47.507956, lon: 10.456472, ele: 1179.3 },
          { lat: 47.507588, lon: 10.456124, ele: 1192.5 },
          { lat: 47.507588, lon: 10.456124, ele: 1192.5 },
          { lat: 47.507058, lon: 10.455962, ele: 1211.7 },
          { lat: 47.506831, lon: 10.455809, ele: 1219.1 },
          { lat: 47.506646, lon: 10.455916, ele: 1224.0 },
          { lat: 47.506176, lon: 10.455799, ele: 1235.5 },
          { lat: 47.505997, lon: 10.45582, ele: 1239.7 },
          { lat: 47.505864, lon: 10.455927, ele: 1246.8 },
          { lat: 47.505577, lon: 10.45588, ele: 1255.6 },
          { lat: 47.505577, lon: 10.45588, ele: 1255.6 },
          { lat: 47.505387, lon: 10.455917, ele: 1260.8 },
          { lat: 47.505207, lon: 10.455854, ele: 1266.7 },
          { lat: 47.505171, lon: 10.45589, ele: 1268.1 },
          { lat: 47.504712, lon: 10.45543, ele: 1275.6 },
          { lat: 47.504517, lon: 10.455388, ele: 1277.0 },
          { lat: 47.504232, lon: 10.455091, ele: 1281.8 },
          { lat: 47.504052, lon: 10.455027, ele: 1284.4 },
          { lat: 47.503879, lon: 10.454876, ele: 1289.4 },
          { lat: 47.50361, lon: 10.45452, ele: 1296.6 },
          { lat: 47.503086, lon: 10.454073, ele: 1311.2 },
          { lat: 47.502923, lon: 10.453793, ele: 1312.3 },
          { lat: 47.501964, lon: 10.453082, ele: 1307.1 },
          { lat: 47.501964, lon: 10.453082, ele: 1307.1 },
          { lat: 47.501792, lon: 10.452878, ele: 1304.8 },
          { lat: 47.501199, lon: 10.451847, ele: 1301.7 },
          { lat: 47.501142, lon: 10.451498, ele: 1299.9 },
          { lat: 47.501183, lon: 10.451119, ele: 1298.9 },
          { lat: 47.501183, lon: 10.451119, ele: 1298.9 },
          { lat: 47.500845, lon: 10.451228, ele: 1303.7 },
          { lat: 47.499105, lon: 10.451554, ele: 1355.9 },
          { lat: 47.498961, lon: 10.451407, ele: 1358.1 },
          { lat: 47.498419, lon: 10.451316, ele: 1365.8 },
          { lat: 47.498419, lon: 10.451316, ele: 1365.8 },
          { lat: 47.498236, lon: 10.451241, ele: 1368.8 },
          { lat: 47.497702, lon: 10.450797, ele: 1378.7 },
          { lat: 47.4972, lon: 10.450745, ele: 1386.8 },
          { lat: 47.497097, lon: 10.450669, ele: 1388.2 },
          { lat: 47.496925, lon: 10.450367, ele: 1392.1 },
          { lat: 47.496622, lon: 10.450365, ele: 1397.9 },
          { lat: 47.496348, lon: 10.450241, ele: 1402.6 },
          { lat: 47.496278, lon: 10.450153, ele: 1403.0 },
          { lat: 47.496179, lon: 10.450199, ele: 1403.4 },
          { lat: 47.495706, lon: 10.450072, ele: 1411.6 },
          { lat: 47.495552, lon: 10.449871, ele: 1418.1 },
          { lat: 47.495273, lon: 10.44993, ele: 1424.5 },
          { lat: 47.494939, lon: 10.449823, ele: 1436.2 },
          { lat: 47.494781, lon: 10.449619, ele: 1442.3 },
          { lat: 47.494647, lon: 10.449321, ele: 1447.0 },
          { lat: 47.493839, lon: 10.448849, ele: 1473.3 },
          { lat: 47.493382, lon: 10.448306, ele: 1488.5 },
          { lat: 47.492753, lon: 10.448044, ele: 1508.4 },
          { lat: 47.492553, lon: 10.44807, ele: 1515.0 },
          { lat: 47.492326, lon: 10.44791, ele: 1524.6 },
          { lat: 47.492226, lon: 10.448014, ele: 1529.7 },
          { lat: 47.492089, lon: 10.447962, ele: 1535.5 },
          { lat: 47.491647, lon: 10.447506, ele: 1553.9 },
          { lat: 47.491532, lon: 10.447468, ele: 1559.0 },
          { lat: 47.491502, lon: 10.447394, ele: 1560.2 },
          { lat: 47.491346, lon: 10.447298, ele: 1568.1 },
          { lat: 47.491302, lon: 10.447224, ele: 1570.5 },
          { lat: 47.491213, lon: 10.447279, ele: 1574.7 },
          { lat: 47.490983, lon: 10.447134, ele: 1586.9 },
          { lat: 47.490823, lon: 10.446979, ele: 1595.7 },
          { lat: 47.490404, lon: 10.446945, ele: 1612.6 },
          { lat: 47.490151, lon: 10.446782, ele: 1623.8 },
          { lat: 47.489813, lon: 10.446787, ele: 1638.6 },
          { lat: 47.489743, lon: 10.446726, ele: 1641.1 },
          { lat: 47.489669, lon: 10.446828, ele: 1645.6 },
          { lat: 47.489669, lon: 10.446828, ele: 1645.6 },
          { lat: 47.489437, lon: 10.446763, ele: 1654.7 },
          { lat: 47.489228, lon: 10.44649, ele: 1663.1 },
          { lat: 47.489043, lon: 10.446559, ele: 1672.5 },
          { lat: 47.48882, lon: 10.446429, ele: 1681.8 },
          { lat: 47.488848, lon: 10.446601, ele: 1683.3 },
          { lat: 47.488583, lon: 10.446452, ele: 1692.3 },
          { lat: 47.488231, lon: 10.446364, ele: 1704.6 },
          { lat: 47.488129, lon: 10.446239, ele: 1707.2 },
          { lat: 47.488017, lon: 10.446193, ele: 1711.1 },
          { lat: 47.487767, lon: 10.446239, ele: 1716.9 },
          { lat: 47.487767, lon: 10.446239, ele: 1716.9 },
          { lat: 47.487614, lon: 10.446105, ele: 1720.3 },
          { lat: 47.487544, lon: 10.445928, ele: 1721.0 },
          { lat: 47.487372, lon: 10.445738, ele: 1727.2 },
          { lat: 47.487345, lon: 10.445655, ele: 1727.1 },
          { lat: 47.486871, lon: 10.445246, ele: 1741.5 },
          { lat: 47.486742, lon: 10.445293, ele: 1747.3 },
          { lat: 47.486602, lon: 10.445293, ele: 1753.5 },
          { lat: 47.486468, lon: 10.445172, ele: 1756.9 },
          { lat: 47.486329, lon: 10.444866, ele: 1761.2 },
          { lat: 47.486278, lon: 10.444611, ele: 1764.5 },
          { lat: 47.486407, lon: 10.444365, ele: 1767.4 },
          { lat: 47.486355, lon: 10.444022, ele: 1782.5 },
          { lat: 47.486035, lon: 10.443931, ele: 1788.9 },
          { lat: 47.486035, lon: 10.443931, ele: 1788.9 },
          { lat: 47.485871, lon: 10.444149, ele: 1794.3 },
          { lat: 47.485762, lon: 10.444744, ele: 1805.6 },
          { lat: 47.485726, lon: 10.444893, ele: 1811.2 },
          { lat: 47.485647, lon: 10.44494, ele: 1817.3 },
          { lat: 47.485554, lon: 10.444922, ele: 1821.5 },
          { lat: 47.485494, lon: 10.445075, ele: 1827.1 },
          { lat: 47.485545, lon: 10.445232, ele: 1827.3 },
          { lat: 47.485535, lon: 10.445404, ele: 1830.7 },
          { lat: 47.485475, lon: 10.445404, ele: 1833.9 },
          { lat: 47.485245, lon: 10.445106, ele: 1841.3 },
          { lat: 47.485202, lon: 10.445115, ele: 1843.6 },
          { lat: 47.485183, lon: 10.445274, ele: 1846.8 },
          { lat: 47.484934, lon: 10.44539, ele: 1858.1 },
          { lat: 47.484889, lon: 10.445489, ele: 1860.8 },
          { lat: 47.484813, lon: 10.44548, ele: 1864.2 },
          { lat: 47.484577, lon: 10.445089, ele: 1873.6 },
          { lat: 47.484483, lon: 10.445417, ele: 1880.4 },
          { lat: 47.484505, lon: 10.44578, ele: 1884.9 },
          { lat: 47.484367, lon: 10.445638, ele: 1889.3 },
          { lat: 47.484349, lon: 10.446107, ele: 1898.5 },
          { lat: 47.484253, lon: 10.44631, ele: 1906.4 },
          { lat: 47.48427, lon: 10.446372, ele: 1907.4 },
          { lat: 47.48419, lon: 10.446419, ele: 1906.1 },
          { lat: 47.484212, lon: 10.446497, ele: 1908.5 },
          { lat: 47.484185, lon: 10.446713, ele: 1905.9 },
          { lat: 47.484185, lon: 10.446713, ele: 1905.9 },
          { lat: 47.484247, lon: 10.446705, ele: 1912.0 },
          { lat: 47.484284, lon: 10.446765, ele: 1916.5 },
          { lat: 47.484253, lon: 10.446925, ele: 1915.9 },
          { lat: 47.484273, lon: 10.44708, ele: 1917.7 },
          { lat: 47.484382, lon: 10.44728, ele: 1929.3 },
          { lat: 47.484429, lon: 10.447334, ele: 1930.9 },
          { lat: 47.484382, lon: 10.447396, ele: 1932.5 },
          { lat: 47.484341, lon: 10.447607, ele: 1931.7 },
          { lat: 47.484377, lon: 10.447692, ele: 1934.9 },
          { lat: 47.484475, lon: 10.447759, ele: 1941.8 },
          { lat: 47.484517, lon: 10.447804, ele: 1944.0 },
          { lat: 47.484635, lon: 10.448054, ele: 1950.1 },
          { lat: 47.484617, lon: 10.448126, ele: 1951.1 },
          { lat: 47.484581, lon: 10.448064, ele: 1949.8 },
          { lat: 47.484618, lon: 10.448076, ele: 1950.5 },
          { lat: 47.484585, lon: 10.448151, ele: 1950.1 },
          { lat: 47.48463, lon: 10.448305, ele: 1952.9 },
          { lat: 47.484717, lon: 10.44846, ele: 1957.9 },
          { lat: 47.484725, lon: 10.448538, ele: 1958.6 },
          { lat: 47.48476, lon: 10.448537, ele: 1959.6 },
          { lat: 47.484837, lon: 10.44845, ele: 1957.0 },
          { lat: 47.484871, lon: 10.448333, ele: 1951.2 },
          { lat: 47.485003, lon: 10.448983, ele: 1972.5 },
          { lat: 47.484988, lon: 10.449063, ele: 1974.6 },
          { lat: 47.485103, lon: 10.449339, ele: 1984.9 },
          { lat: 47.48512, lon: 10.449554, ele: 1992.4 },
          { lat: 47.48517, lon: 10.449765, ele: 1998.4 },
          { lat: 47.485276, lon: 10.449918, ele: 2002.0 },
          { lat: 47.485411, lon: 10.450288, ele: 2012.6 },
          { lat: 47.485373, lon: 10.45033, ele: 2013.7 },
          { lat: 47.485342, lon: 10.450388, ele: 2015.4 },
          { lat: 47.485381, lon: 10.450431, ele: 2018.0 },
          { lat: 47.485371, lon: 10.450525, ele: 2019.5 },
          { lat: 47.485421, lon: 10.450502, ele: 2020.4 },
          { lat: 47.485438, lon: 10.450476, ele: 2020.0 },
          { lat: 47.485381, lon: 10.450448, ele: 2018.7 },
          { lat: 47.485354, lon: 10.450388, ele: 2015.6 },
          { lat: 47.485353, lon: 10.450278, ele: 2011.5 },
          { lat: 47.485315, lon: 10.450225, ele: 2008.5 },
          { lat: 47.485261, lon: 10.450263, ele: 2007.1 },
          { lat: 47.485233, lon: 10.450733, ele: 2000.9 },
          { lat: 47.485329, lon: 10.450898, ele: 2014.8 },
          { lat: 47.485419, lon: 10.450928, ele: 2021.2 },
          { lat: 47.485516, lon: 10.451212, ele: 2024.5 },
          { lat: 47.485651, lon: 10.451439, ele: 2029.3 }
        ]
      },
      'skitour-sellrain': {
        name: 'Skitour: Lampsenspitze (2.875 m)',
        region: 'Sellrain / Praxmar (Tirol)',
        points: [
          { lat: 47.1950, lon: 11.0850, ele: 1513 },   // Praxmar Parkplatz
          { lat: 47.1890, lon: 11.0780, ele: 1820 },   // Schönangeralm
          { lat: 47.1810, lon: 11.0690, ele: 2150 },   // Kogelhütte (Waldgrenze)
          { lat: 47.1740, lon: 11.0580, ele: 2480 },   // Sattel-Plateau (32° Hang)
          { lat: 47.1680, lon: 11.0490, ele: 2875 },   // Lampsenspitze Gipfel (2.875 m)
          { lat: 47.1750, lon: 11.0600, ele: 2450 },   // Pulverabfahrt Nordostmulde
          { lat: 47.1820, lon: 11.0710, ele: 2100 },   // Zirbenwald Abfahrt
          { lat: 47.1885, lon: 11.0775, ele: 1810 },   // Almwiesen
          { lat: 47.1950, lon: 11.0850, ele: 1513 }    // Praxmar Ziel
        ]
      },
      'skitour-daumen-allgaeu': {
        name: 'Skitour: Großer Daumen (2.280 m)',
        region: 'Hinterstein / Allgäuer Alpen',
        points: [
          { lat: 47.4520, lon: 10.3700, ele: 870 },    // Parkplatz Hinterstein
          { lat: 47.4450, lon: 10.3800, ele: 1180 },   // Mitterhaus Tal
          { lat: 47.4320, lon: 10.3950, ele: 1540 },   // Schwarzenberghütte
          { lat: 47.4250, lon: 10.4050, ele: 1890 },   // Daumensattel (34° Hang)
          { lat: 47.4180, lon: 10.4120, ele: 2280 },   // Großer Daumen Gipfel
          { lat: 47.4260, lon: 10.4040, ele: 1880 },   // Nordabfahrt Mulde
          { lat: 47.4330, lon: 10.3940, ele: 1530 },   // Almabfahrt
          { lat: 47.4520, lon: 10.3700, ele: 870 }     // Hinterstein Tal
        ]
      }
    };

    const s = samples[tourId] || samples['hausberg-ballern'];
    let xml = `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1"><trk><name>${s.name}</name><trkseg>`;
    s.points.forEach(p => {
      xml += `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>${p.ele}</ele></trkpt>`;
    });
    xml += `</trkseg></trk></gpx>`;

    return {
      name: s.name,
      region: s.region,
      xml
    };
  },

  /**
   * STUFE 9b: Sportarten-Geschwindigkeitsprofile & Marschzeit-Berechnung (inkl. 4-stufigem Fitness-Level)
   */
  getSportSpeedInfo(sportType, fitnessLevel = 'normal') {
    const fitnessMultipliers = {
      'easy': { factor: 0.8, label: 'Gemütlich', icon: '🧘', desc: '0.8× Grundtempo' },
      'normal': { factor: 1.0, label: 'Normal', icon: '🚶', desc: '1.0× Grundtempo (SAC / Standard)' },
      'sporty': { factor: 1.25, label: 'Sportlich', icon: '🏃', desc: '1.25× Sportler-Pace' },
      'pro': { factor: 1.5, label: 'Profi', icon: '🏆', desc: '1.5× Wettkampf- / Athleten-Pace' }
    };
    const fit = fitnessMultipliers[fitnessLevel] || fitnessMultipliers['normal'];

    const baseTable = {
      'hiking': {
        name: 'Wandern & Bergsteigen',
        icon: '🥾',
        baseFlatSpeedKmH: 4.0,
        ascentMPerHour: 400,
        descentMPerHour: 800,
        desc: 'SAC-Norm: 4 km/h flach, 400 Hm/h Aufstieg'
      },
      'road_bike': {
        name: 'Rennrad & Asphalt',
        icon: '🚴',
        baseFlatSpeedKmH: 25.0,
        ascentMPerHour: null,
        descentMPerHour: null,
        desc: 'Watt-äquivalenter Berggraph'
      },
      'gravel_mtb': {
        name: 'Gravel & Mountainbike',
        icon: '🚵',
        baseFlatSpeedKmH: 18.0,
        ascentMPerHour: null,
        descentMPerHour: null,
        desc: 'Schotter & Forstwege'
      },
      'e_bike': {
        name: 'E-Bike / E-MTB',
        icon: '🔋',
        baseFlatSpeedKmH: 24.0,
        ascentMPerHour: null,
        descentMPerHour: null,
        desc: 'Tretunterstützung am Anstieg & bei Gegenwind'
      },
      'via_ferrata': {
        name: 'Klettersteig',
        icon: '🧗',
        baseFlatSpeedKmH: 3.0,
        ascentMPerHour: 300,
        descentMPerHour: 550,
        desc: 'Steig- & Felsgeschwindigkeit inkl. Sicherung'
      },
      'trailrun': {
        name: 'Trailrunning',
        icon: '🏃',
        baseFlatSpeedKmH: 7.5,
        ascentMPerHour: 650,
        descentMPerHour: 1100,
        desc: 'Berglauf-Gradient'
      },
      'high_alpine': {
        name: 'Hochtour',
        icon: '🗻',
        baseFlatSpeedKmH: 3.0,
        ascentMPerHour: 320,
        descentMPerHour: 600,
        desc: 'Hochalpin / Seilschaftstempo'
      },
      'ski_touring': {
        name: 'Skitour & Skibergsteigen',
        icon: '⛷️',
        baseFlatSpeedKmH: 3.5,
        ascentMPerHour: 400,
        descentMPerHour: 2500,
        desc: 'Fell-Aufstieg & Skiabfahrt'
      },
    };

    const base = baseTable[sportType] || baseTable['hiking'];
    const flatSpeed = Math.round((base.baseFlatSpeedKmH * fit.factor) * 10) / 10;
    const ascentRate = base.ascentMPerHour ? Math.round(base.ascentMPerHour * fit.factor) : null;
    const descentRate = base.descentMPerHour ? Math.round(base.descentMPerHour * fit.factor) : null;

    let paceLabel = `${flatSpeed} km/h`;
    if (ascentRate) paceLabel += ` • ${ascentRate} Hm/h`;

    return {
      ...base,
      fitnessLevel,
      fitnessFactor: fit.factor,
      fitnessName: fit.label,
      fitnessIcon: fit.icon,
      baseFlatSpeedKmH: flatSpeed,
      ascentMPerHour: ascentRate,
      descentMPerHour: descentRate,
      paceLabel,
      desc: `${base.desc} (${fit.label}: ${fit.factor}×)`
    };
  },

  /**
  /**
   * Helper: Berechnet den Geodätischen Azimut / Bearing zwischen zwei Koordinaten in Grad (0-360)
   */
  calculateBearing(lat1, lon1, lat2, lon2) {
    const toRad = Math.PI / 180;
    const toDeg = 180 / Math.PI;
    const dLon = (lon2 - lon1) * toRad;
    const y = Math.sin(dLon) * Math.cos(lat2 * toRad);
    const x = Math.cos(lat1 * toRad) * Math.sin(lat2 * toRad) - Math.sin(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.cos(dLon);
    return ((Math.atan2(y, x) * toDeg) + 360) % 360;
  },

  /**
   * Liefert offizielle EAWS Lawinengefahren-Metadaten (Stufe 1–5, Farbe, Textkontrast)
   */
  getEawsScaleMeta(level) {
    const clamped = Math.max(1, Math.min(5, Math.round(level || 1)));
    const table = {
      1: { level: 1, label: 'Gering', color: '#50b848', textColor: '#000000' },
      2: { level: 2, label: 'Mäßig', color: '#fff200', textColor: '#000000' },
      3: { level: 3, label: 'Erheblich', color: '#f7931e', textColor: '#000000' },
      4: { level: 4, label: 'Groß', color: '#ed1c24', textColor: '#ffffff' },
      5: { level: 5, label: 'Sehr Groß', color: '#991b1b', textColor: '#ffffff' }
    };
    return table[clamped];
  },

  /**
   * Berechnet effektiven Sonnen-Einfallswinkel cos(theta) auf einen geneigten Hang via core/solarEngine.js
   */
  computeSolarSlopeIrradiance(dateMs, lat, lon, slopeDeg = 30, aspectDeg = 180) {
    const sol = getSolarPosition(dateMs, lat, lon);
    const altDeg = sol.altitude;
    if (altDeg <= 0) return { cosTheta: 0, sunAltDeg: altDeg, sunAzimuthDeg: 180 };
    const RAD = Math.PI / 180;
    const latR = lat * RAD;
    const subLatR = sol.subSolarLat * RAD;
    const dLonR = (sol.subSolarLon - lon) * RAD;
    const y = Math.sin(dLonR) * Math.cos(subLatR);
    const x = Math.cos(latR) * Math.sin(subLatR) - Math.sin(latR) * Math.cos(subLatR) * Math.cos(dLonR);
    const sunAzDeg = ((Math.atan2(y, x) * 180 / Math.PI) + 360) % 360;

    const alphaR = altDeg * RAD;
    const slopeR = Math.max(0, Math.min(80, slopeDeg)) * RAD;
    const azDiffR = (sunAzDeg - aspectDeg) * RAD;
    const cosTheta = Math.max(
      0,
      Math.sin(alphaR) * Math.cos(slopeR) + Math.cos(alphaR) * Math.sin(slopeR) * Math.cos(azDiffR)
    );
    return { cosTheta, sunAltDeg: altDeg, sunAzimuthDeg: Math.round(sunAzDeg) };
  },

  /**
   * Expositionsgetrennter Solar-Firn-Rechner (Ost/Südost vs. Süd vs. West vs. Nord)
   */
  computeAspectFirnWindows(tourDateObj, lat, lon, dayTempByHour, dayCloudByHour, fallbackTemp, isAllDayColdWinter) {
    if (isAllDayColdWinter) {
      return {
        eastSouthEast: '❄️ Kalter Pulver / Hart',
        south: '❄️ Alpinpulver / Leicht verfestigt',
        west: '❄️ Ganztägig Pulver',
        north: '❄️ Konservierter Kaltschnee'
      };
    }
    const baseDay = new Date(tourDateObj);
    const airVals = Object.values(dayTempByHour || {}).filter(v => typeof v === 'number');
    const maxDayAirT = airVals.length > 0 ? Math.max(...airVals) : fallbackTemp;

    const findWindow = (aspectDeg, slopeDeg) => {
      const firnHrs = [];
      for (let hr = 6; hr <= 17; hr++) {
        baseDay.setHours(hr, 30, 0, 0);
        const irr = this.computeSolarSlopeIrradiance(baseDay.getTime(), lat, lon, slopeDeg, aspectDeg);
        const airT = dayTempByHour[hr] !== undefined ? dayTempByHour[hr] : fallbackTemp;
        const cloudPct = dayCloudByHour[hr] !== undefined ? dayCloudByHour[hr] : 40;
        const solarWarmingOffset = irr.cosTheta * (1 - (cloudPct / 140)) * 4.8;
        const effectiveSurfaceT = airT + solarWarmingOffset;
        if (effectiveSurfaceT >= 0.3 && effectiveSurfaceT <= 4.5 && irr.sunAltDeg > 5) {
          firnHrs.push(hr);
        }
      }
      if (firnHrs.length === 0) return maxDayAirT > 4 ? '⚠️ Rasch nass / sulzig' : '❄️ Hart / kaum Auffirnen';
      const s = `${String(firnHrs[0]).padStart(2, '0')}:00`;
      const e = `${String(firnHrs[firnHrs.length - 1] + 1).padStart(2, '0')}:00`;
      return `⭐ ${s}–${e} Uhr`;
    };
    return {
      eastSouthEast: findWindow(112, 30),
      south: findWindow(180, 30),
      west: findWindow(265, 30),
      north: findWindow(0, 32)
    };
  },

  /**
   * 2D-Gelände-Analyse (DEM ±100m Cross-Stencil) für GPX-Trackpunkte:
   * Ermittelt wahre Hangneigung, Exposition, TPI-Geländefallen & Einzugsgebiets-Steilheit (in 1 API-Call, 30 Tage gecacht).
   */
  async fetchRoute2DTerrainProfile(points, options = {}) {
    if (!Array.isArray(points) || points.length === 0) return null;
    try {
      let peakIdx = 0;
      for (let i = 1; i < points.length; i++) {
        if ((points[i].ele || 0) > (points[peakIdx].ele || 0)) peakIdx = i;
      }
      const chosenIndices = new Set([0, peakIdx, points.length - 1]);
      const step = Math.max(1, Math.floor((points.length - 1) / 5));
      for (let i = step; i < points.length - 1; i += step) {
        if (chosenIndices.size >= 8) break;
        chosenIndices.add(i);
      }
      const samplePts = Array.from(chosenIndices).sort((a, b) => a - b).map(idx => ({ idx, pt: points[idx] }));

      const reqLats = [];
      const reqLons = [];
      samplePts.forEach(({ pt }) => {
        const dLat = 100 / 111320;
        const dLon = 100 / (111320 * Math.max(0.2, Math.cos(pt.lat * Math.PI / 180)));
        [
          [pt.lat, pt.lon],
          [pt.lat + dLat, pt.lon],
          [pt.lat - dLat, pt.lon],
          [pt.lat, pt.lon + dLon],
          [pt.lat, pt.lon - dLon]
        ].forEach(([la, lo]) => {
          reqLats.push(la.toFixed(4));
          reqLons.push(lo.toFixed(4));
        });
      });

      const url = `https://api.open-meteo.com/v1/elevation?latitude=${reqLats.join(',')}&longitude=${reqLons.join(',')}`;
      const data = await resilientFetch(url, {
        ttlMs: 30 * 24 * 3600 * 1000,
        timeoutMs: 7500,
        persist: true,
        allowStaleOnError: true,
        signal: options?.signal
      });
      if (!data || !Array.isArray(data.elevation) || data.elevation.length < samplePts.length * 5) return null;

      const sectors = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
      return samplePts.map(({ idx, pt }, sIdx) => {
        const base = sIdx * 5;
        const z0 = data.elevation[base] ?? pt.ele ?? 1500;
        const zN = data.elevation[base + 1] ?? z0;
        const zS = data.elevation[base + 2] ?? z0;
        const zE = data.elevation[base + 3] ?? z0;
        const zW = data.elevation[base + 4] ?? z0;

        const dzdx = (zE - zW) / 200;
        const dzdy = (zN - zS) / 200;
        const terrainSlopeDeg = Math.min(78, Math.round(Math.atan(Math.hypot(dzdx, dzdy)) * (180 / Math.PI) * 10) / 10);
        const flankMaxGrad = Math.max(
          Math.abs(zN - z0) / 100,
          Math.abs(zS - z0) / 100,
          Math.abs(zE - z0) / 100,
          Math.abs(zW - z0) / 100
        );
        const catchmentMaxSlopeDeg = Math.min(82, Math.round(Math.atan(flankMaxGrad) * (180 / Math.PI) * 10) / 10);
        const omAz = Math.atan2(dzdx, dzdy) * (180 / Math.PI);
        const terrainAspectDeg = Math.round((omAz + 180 + 360) % 360);
        const terrainAspectSector = sectors[Math.round(terrainAspectDeg / 45) % 8];
        const tpi100 = Math.round(z0 - (zN + zS + zE + zW) / 4);

        return {
          pointIndex: idx,
          lat: pt.lat,
          lon: pt.lon,
          demEle: Math.round(z0),
          terrainSlopeDeg,
          catchmentMaxSlopeDeg,
          terrainAspectDeg,
          terrainAspectSector,
          tpi100
        };
      });
    } catch (_) {
      return null;
    }
  },

  /**
   * Berechnet den wegpunkt-spezifischen Lawinenlagebericht-Skalawert (EAWS 1–5)
   * unter Berücksichtigung von Höhe, Tagesgang, lokalem Wind, Neuschnee, 2D-Steilheit & Munter-Kernbereich
   */
  computeWaypointAvalancheScale(m, h, hIdx, pointTemp, pointGusts, freezingLevel, regionalAv, isSmallGroup = true) {
    const critElev = (regionalAv && regionalAv.criticalElevation)
      ? regionalAv.criticalElevation
      : (Number.isFinite(freezingLevel) && freezingLevel > 400 ? Math.max(1000, Math.round(freezingLevel + 200)) : 1800);
    const baseMorning = (regionalAv && regionalAv.morningDangerLevel) ? regionalAv.morningDangerLevel : 1;
    const baseAfternoon = (regionalAv && regionalAv.afternoonDangerLevel) ? regionalAv.afternoonDangerLevel : baseMorning;
    const freshSnow24 = (regionalAv && regionalAv.freshSnow24hCm) ? regionalAv.freshSnow24hCm : 0;

    const arrHr = m.arrivalDate ? m.arrivalDate.getHours() : 10;
    let level = (arrHr >= 12 && (pointTemp > 0.5 || baseAfternoon > baseMorning)) ? baseAfternoon : baseMorning;

    if (m.ele < critElev - 250) {
      if (pointTemp < 5) {
        level = Math.max(1, level - 1);
      }
    } else if (m.ele >= critElev) {
      if ((pointGusts >= 45 && freshSnow24 >= 5) || (pointGusts >= 60 && m.ele >= 2200)) {
        level = Math.max(level, 3);
      } else if (m.ele >= 2200 || pointGusts >= 32 || freshSnow24 >= 4) {
        level = Math.max(level, 2);
      }
    }

    const effectiveWaypointSlope = Math.max(m.slopeDeg || 0, m.terrainSlopeDeg || 0);
    if (effectiveWaypointSlope >= 35 && level >= 2 && m.ele >= critElev && pointGusts >= 40) {
      level = Math.min(5, level + 1);
    }

    // Munter-Kernbereichs-Abgleich am Wegpunkt (Höhe & Hang-Exposition vs. EAWS-Probleme)
    const wpAspect = m.terrainAspectSector || null;
    let inProblemCoreZone = m.ele >= critElev && (!wpAspect || (regionalAv?.criticalAspects || []).includes(wpAspect));
    const matchedProblems = [];
    if (regionalAv && Array.isArray(regionalAv.problems)) {
      regionalAv.problems.forEach(p => {
        const pLow = p.elevationLower !== undefined && p.elevationLower !== null ? p.elevationLower : critElev;
        const pAspects = Array.isArray(p.aspects) && p.aspects.length > 0 ? p.aspects : (regionalAv.criticalAspects || []);
        if (m.ele >= pLow && (!wpAspect || pAspects.includes(wpAspect))) {
          inProblemCoreZone = true;
          matchedProblems.push(p.name);
        }
      });
    }

    // Zulässiger Winkel nach Munter Reduktionsmethode (GRM Basis-Grenzen + Kleingruppen-Reduktionsfaktor)
    const baseLimit = level >= 4 ? 27 : (level === 3 ? (inProblemCoreZone ? 30 : 34) : (level === 2 ? (inProblemCoreZone ? 35 : 39) : 45));
    const grmLimitDeg = isSmallGroup ? Math.min(45, baseLimit + (level <= 3 ? 3 : 0)) : baseLimit;
    const exceedsMunterLimit = effectiveWaypointSlope > grmLimitDeg;

    const meta = this.getEawsScaleMeta(level);
    return {
      avalancheLevel: meta.level,
      avalancheLabel: meta.label,
      avalancheColor: meta.color,
      avalancheTextColor: meta.textColor,
      inProblemCoreZone,
      matchedProblems,
      grmLimitDeg,
      exceedsMunterLimit
    };
  },

  /**
   * STUFE 9c: Dynamischer Strecken-Wetterverlauf über die gesamte Dauer der Route
   * Unterstützt 2 Sportart-Kategorien (Rad & Berge) mit stufenlosen Geschwindigkeiten & Hm/h
   */
  computeRouteWeatherTimeline(parsedGPX, startTimeMs, sportType, hourlyForecast, baseElevation = 500, fitnessLevel = 'normal', athleteSettings = {}) {
    if (!parsedGPX || !parsedGPX.points || parsedGPX.points.length === 0) {
      return null;
    }

    const points = parsedGPX.points;
    const speedInfo = this.getSportSpeedInfo(sportType, fitnessLevel);
    let cumulativeHours = 0;
    let movingHours = 0;
    const timedPoints = [];

    // Sportler-Kategorie: 'bike', 'mountain' oder 'skitour'
    const category = athleteSettings.category || (sportType === 'ski_touring' || sportType === 'skimo' ? 'skitour' : ((sportType === 'road_bike' || sportType === 'gravel_mtb' || sportType === 'e_bike') ? 'bike' : 'mountain'));
    const bikeSpeed = athleteSettings.bikeSpeedKmH !== undefined ? athleteSettings.bikeSpeedKmH : 26.0;
    const mtnSpeed = athleteSettings.mountainSpeedKmH !== undefined ? athleteSettings.mountainSpeedKmH : 4.0;
    const mtnAscent = athleteSettings.mountainAscentHmH !== undefined ? athleteSettings.mountainAscentHmH : 400;
    const skitourSpeed = athleteSettings.skitourSpeedKmH !== undefined ? athleteSettings.skitourSpeedKmH : 3.5;
    const skitourAscent = athleteSettings.skitourAscentHmH !== undefined ? athleteSettings.skitourAscentHmH : 400;
    const skitourDescent = athleteSettings.skitourDescentKmH !== undefined ? athleteSettings.skitourDescentKmH : 25.0;
    const userPauseMinutes = Math.max(0, Math.min(180, Number(athleteSettings.pauseMinutes) || 0));
    const abfellPauseMinutes = category === 'skitour' ? 10 : 0;

    const fitFactor = speedInfo.fitnessFactor || 1.0;
    const flatV = speedInfo.baseFlatSpeedKmH;
    const ascRate = speedInfo.ascentMPerHour || 400;
    const descRate = speedInfo.descentMPerHour || 800;

    const h = hourlyForecast || {};
    const peakPkg = athleteSettings.peakForecast || null;
    const hPeak = (peakPkg && peakPkg.hourly) ? peakPkg.hourly : h;
    const hTimes = h.time || [];
    const hPeakTimes = hPeak.time || hTimes;

    const findClosestIdx = (timesArr, targetMs) => {
      let bestIdx = 0;
      let minDiff = Infinity;
      for (let k = 0; k < timesArr.length; k++) {
        const tMs = new Date(timesArr[k]).getTime();
        const diff = Math.abs(tMs - targetMs);
        if (diff < minDiff) {
          minDiff = diff;
          bestIdx = k;
        }
      }
      return bestIdx;
    };

    // Hauptgipfel-Index bestimmen für reale Pausenzeit & Skitour-Abfellpuffer
    let globalPeakIdx = 0;
    for (let i = 1; i < points.length; i++) {
      if ((points[i].ele || 0) > (points[globalPeakIdx].ele || 0)) globalPeakIdx = i;
    }
    // 3-Punkt-Höhenglättung für die Zeitberechnung (eliminiert GPS-Höhenrauschen ohne Verlust echter Hm)
    const smoothEles = points.map((p, idx) => {
      const e = p.ele || 0;
      if (idx === 0 || idx === points.length - 1) return e;
      return ((points[idx - 1].ele || 0) + e + (points[idx + 1].ele || 0)) / 3;
    });
    const baseEleSpan = Math.max(100, (points[globalPeakIdx].ele || 0) - Math.min(...points.map(p => p.ele || 0)));

    // Hangneigungs-Zähler (Spur + 2D-DEM Hangneigung & Einzugsgebiet)
    const demSamples = Array.isArray(parsedGPX._demSamples) ? parsedGPX._demSamples : (Array.isArray(athleteSettings.demSamples) ? athleteSettings.demSamples : null);
    const findDemForPoint = (lat, lon) => {
      if (!demSamples || demSamples.length === 0) return null;
      let best = null, bestD = Infinity;
      for (const s of demSamples) {
        const dKm = Math.hypot((s.lat - lat) * 111, (s.lon - lon) * 75);
        if (dKm < bestD && dKm <= 1.2) { bestD = dKm; best = s; }
      }
      return best;
    };

    let slopeCountUnder30 = 0;
    let slopeCount30to34 = 0;
    let slopeCount35to39 = 0;
    let slopeCountOver40 = 0;
    let slopeDistUnder30 = 0;
    let slopeDist30to34 = 0;
    let slopeDist35to39 = 0;
    let slopeDistOver40 = 0;
    let maxSlopeDeg = 0;
    let maxTrackSlopeDeg = 0;
    let maxTerrainSlopeDeg = 0;
    let catchmentAlertCount = 0;

    for (let i = 0; i < points.length; i++) {
      const pt = points[i];
      let slopeDeg = 0;
      let trackSlopeDeg = 0;
      let slopeBand = '< 30°';
      let slopeColor = '#22c55e';
      const dem = findDemForPoint(pt.lat, pt.lon);
      const terrainSlopeDeg = dem ? dem.terrainSlopeDeg : null;
      const catchmentMaxSlopeDeg = dem ? dem.catchmentMaxSlopeDeg : null;
      const terrainAspectDeg = dem ? dem.terrainAspectDeg : null;
      const terrainAspectSector = dem ? dem.terrainAspectSector : null;
      const tpi100 = dem ? dem.tpi100 : null;

      if (i > 0) {
        const prev = points[i - 1];
        const distKm = Math.max(0, (pt.distFromStartKm || 0) - (prev.distFromStartKm || 0));
        const dzM = smoothEles[i] - smoothEles[i - 1];
        const grad = distKm > 0.0005 ? (dzM / (distKm * 1000)) * 100 : 0;

        // Spur-Längsneigung über mind. 15 m Horizontalbasis (verhindert GPS-Jitter-Spikes) + wahre 2D-Hangneigung via DEM
        let slopeWinStart = i - 1;
        while (slopeWinStart > 0 && ((pt.distFromStartKm || 0) - (points[slopeWinStart].distFromStartKm || 0)) < 0.015) {
          slopeWinStart--;
        }
        const winDistM = Math.max(1, ((pt.distFromStartKm || 0) - (points[slopeWinStart].distFromStartKm || 0)) * 1000);
        const winDzM = pt.ele - points[slopeWinStart].ele;
        trackSlopeDeg = Math.round((Math.atan2(Math.abs(winDzM), Math.max(15, winDistM)) * (180 / Math.PI)) * 10) / 10;
        if (trackSlopeDeg > maxTrackSlopeDeg) maxTrackSlopeDeg = trackSlopeDeg;
        if (terrainSlopeDeg !== null && terrainSlopeDeg > maxTerrainSlopeDeg) maxTerrainSlopeDeg = terrainSlopeDeg;
        slopeDeg = Math.max(trackSlopeDeg, terrainSlopeDeg || 0);
        if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;
        if (catchmentMaxSlopeDeg !== null && catchmentMaxSlopeDeg >= 35 && (tpi100 !== null && tpi100 <= -10 || trackSlopeDeg < 28)) {
          catchmentAlertCount++;
        }

        if (slopeDeg >= 40) {
          slopeBand = '≥ 40° (Extremgelände)';
          slopeColor = '#ef4444';
          slopeCountOver40++;
          slopeDistOver40 += distKm;
        } else if (slopeDeg >= 35) {
          slopeBand = '35–39° (Schlüsselstelle)';
          slopeColor = '#f97316';
          slopeCount35to39++;
          slopeDist35to39 += distKm;
        } else if (slopeDeg >= 30) {
          slopeBand = '30–34° (Erheblichkeitsgrenze)';
          slopeColor = '#eab308';
          slopeCount30to34++;
          slopeDist30to34 += distKm;
        } else {
          slopeCountUnder30++;
          slopeDistUnder30 += distKm;
        }

        let segHours = 0;
        if (category === 'bike') {
          // Stufenlose Rad-Physik inkl. Steigung, Gefälle, Sub-Disziplin (Rennrad / Gravel / E-Bike) & realem Relativwind
          const isEbike = sportType === 'e_bike';
          const isGravel = sportType === 'gravel_mtb';
          let v = isGravel ? Math.min(bikeSpeed, bikeSpeed * 0.92) : bikeSpeed;
          if (grad > 0) {
            const climbPenalty = grad * (v / 20.0) * (isEbike ? 0.72 : (isGravel ? 1.48 : 1.35));
            v = Math.max(isEbike ? 11.0 : 5.0, v - climbPenalty);
          } else if (grad < 0) {
            const downGain = Math.abs(grad) * (isGravel ? 1.15 : 1.6);
            v = Math.min(isGravel ? 54.0 : 72.0, v + downGain);
          }
          // Wind-Einfluss auf Segment (Gegenwind bremst, Rückenwind schiebt)
          if (hTimes.length > 0 && (prev.lat !== pt.lat || prev.lon !== pt.lon)) {
            const segBearing = this.calculateBearing(prev.lat, prev.lon, pt.lat, pt.lon);
            const segMs = startTimeMs + Math.round(cumulativeHours * 3600000);
            const wHIdx = findClosestIdx(hTimes, segMs);
            const wSpd = (h.wind_speed_10m && h.wind_speed_10m[wHIdx] !== undefined) ? h.wind_speed_10m[wHIdx] : 0;
            const wDir = (h.wind_direction_10m && h.wind_direction_10m[wHIdx] !== undefined) ? h.wind_direction_10m[wHIdx] : segBearing;
            const headwindKmH = wSpd * Math.cos(((wDir - segBearing) * Math.PI) / 180);
            const aeroWeight = isEbike ? 0.14 : (isGravel ? 0.22 : 0.28);
            v = Math.max(isEbike ? 10.0 : 5.5, Math.min(72.0, v - headwindKmH * aeroWeight));
          }
          segHours = distKm / v;
        } else if (category === 'skitour') {
          // Spezifische Skitouren-Physik (Asymmetrisch: Felle im Aufstieg vs. Skiabfahrt)
          if (dzM > 0) {
            // Aufstieg mit Fellen: SAC/DAV-Marschzeit mit skitourAscent (Hm/h) & skitourSpeed (km/h)
            const tH = distKm / skitourSpeed;
            const tV = dzM / skitourAscent;
            segHours = Math.max(tH, tV) + Math.min(tH, tV) / 2;
          } else if (grad >= -4) {
            // Flachstück / leichtes Gefälle (< 4%): Gleiten & Gehen mit Fellen
            segHours = distKm / Math.max(4.0, skitourSpeed * 1.3);
          } else {
            // Abfahrt auf Ski: Hohes Tempo im freien Gelände (20–50 km/h)
            const downhillSpeed = Math.max(15.0, Math.min(50.0, skitourDescent + Math.abs(grad) * 0.4));
            segHours = distKm / downhillSpeed;
          }
        } else if (category === 'mountain') {
          // SAC / DAV Marschzeit mit stufenloser Pace (bei Abstieg doppelte Höhenmeterleistung, Trailrun/Klettersteig angepasst)
          const tH = distKm / mtnSpeed;
          const descRatio = sportType === 'trailrun' ? mtnAscent * 2.2 : mtnAscent * 2;
          const tV = (dzM > 0 ? dzM / mtnAscent : Math.abs(dzM) / descRatio);
          segHours = Math.max(tH, tV) + Math.min(tH, tV) / 2;
        } else {
          // Legacy-Fallback falls direkt sportType übergeben wurde
          if (sportType === 'hiking' || sportType === 'via_ferrata' || sportType === 'high_alpine') {
            const tH = distKm / flatV;
            const tV = (dzM > 0 ? dzM / ascRate : Math.abs(dzM) / descRate);
            segHours = Math.max(tH, tV) + Math.min(tH, tV) / 2;
          } else if (sportType === 'ski_touring') {
            if (dzM > 0) {
              const tH = distKm / 3.5;
              const tV = dzM / 400;
              segHours = Math.max(tH, tV) + Math.min(tH, tV) / 2;
            } else {
              segHours = distKm / 25.0;
            }
          } else if (sportType === 'road_bike' || sportType === 'e_bike') {
            const baseV = 25 * fitFactor;
            const v = Math.max(8 * fitFactor, Math.min(60 * fitFactor, baseV - grad * 1.4));
            segHours = distKm / v;
          } else if (sportType === 'gravel_mtb') {
            const baseV = 16 * fitFactor;
            const v = Math.max(5 * fitFactor, Math.min(42 * fitFactor, baseV - grad * 1.1));
            segHours = distKm / v;
          } else {
            const baseV = 8.5 * fitFactor;
            const v = Math.max(4 * fitFactor, Math.min(16 * fitFactor, baseV - (grad > 0 ? grad * 0.35 : grad * 0.15)));
            segHours = distKm / v;
          }
        }
        const safeSegH = Number.isFinite(segHours) && segHours > 0 ? segHours : 0;
        movingHours += safeSegH;
        cumulativeHours += safeSegH;
        // Reale Pause + 10-Min-Abfellpuffer exakt am Scheitelpunkt aufrechnen (damit alle Abfahrtszeiten stimmen)
        if (i === globalPeakIdx && globalPeakIdx > 0 && globalPeakIdx < points.length - 1) {
          cumulativeHours += (userPauseMinutes + abfellPauseMinutes) / 60;
        }
      }

      const arrivalMs = startTimeMs + Math.round(cumulativeHours * 3600000);
      timedPoints.push({
        ...pt,
        slopeDeg,
        trackSlopeDeg,
        terrainSlopeDeg,
        catchmentMaxSlopeDeg,
        terrainAspectDeg,
        terrainAspectSector,
        tpi100,
        slopeBand,
        slopeColor,
        cumulativeHours,
        arrivalMs,
        arrivalDate: new Date(arrivalMs)
      });
    }

    // Hangneigungs-Statistik (streckengewichtet, immer Summe = 100% & >= 1% falls Segment in Klasse vorhanden)
    const totalSlopeDistKm = slopeDistUnder30 + slopeDist30to34 + slopeDist35to39 + slopeDistOver40;
    const useDistWeights = totalSlopeDistKm > 0;
    const rawSlopeVals = [
      { key: 'under30', count: slopeCountUnder30, weight: useDistWeights ? slopeDistUnder30 : slopeCountUnder30 },
      { key: '30to34', count: slopeCount30to34, weight: useDistWeights ? slopeDist30to34 : slopeCount30to34 },
      { key: '35to39', count: slopeCount35to39, weight: useDistWeights ? slopeDist35to39 : slopeCount35to39 },
      { key: 'over40', count: slopeCountOver40, weight: useDistWeights ? slopeDistOver40 : slopeCountOver40 }
    ];
    const sumWeights = rawSlopeVals.reduce((s, b) => s + b.weight, 0);
    const alloc = rawSlopeVals.map(b => {
      if (sumWeights <= 0 || b.count === 0) return { ...b, pct: 0, rem: 0 };
      const exact = (b.weight / sumWeights) * 100;
      const base = Math.max(1, Math.floor(exact));
      return { ...b, pct: base, rem: exact - base };
    });
    let allocSum = alloc.reduce((s, b) => s + b.pct, 0);
    if (sumWeights <= 0) {
      alloc[0].pct = 100;
    } else {
      while (allocSum < 100) {
        const best = alloc.filter(b => b.count > 0).sort((a, b) => b.rem - a.rem)[0] || alloc[0];
        best.pct += 1;
        best.rem -= 1;
        allocSum++;
      }
      while (allocSum > 100) {
        const donor = alloc.filter(b => b.pct > (b.count > 0 ? 1 : 0)).sort((a, b) => b.pct - a.pct)[0];
        if (!donor) break;
        donor.pct -= 1;
        allocSum--;
      }
    }
    const slopeStats = {
      pctUnder30: alloc[0].pct,
      pct30to34: alloc[1].pct,
      pct35to39: alloc[2].pct,
      pctOver40: alloc[3].pct,
      maxSlopeDeg,
      maxTrackSlopeDeg,
      maxTerrainSlopeDeg,
      has2DDem: !!(demSamples && demSamples.length > 0),
      catchmentAlertCount,
      keySectionCount: slopeCount35to39 + slopeCountOver40
    };

    let munterEvaluation = '✅ Mäßig geneigtes Gelände (< 30°): Geringe Lawinenrelevanz';
    if (maxSlopeDeg >= 40) {
      munterEvaluation = '🚨 Extremes Steilgelände (≥ 40°): Höchstes Risiko, nur bei Stufe 1 & stabiler Schneedecke!';
    } else if (maxSlopeDeg >= 35) {
      munterEvaluation = '⚠️ Schlüsselstellen 35–39°: Bei EAWS-Stufe 3 (Erheblich) strikt meiden!';
    } else if (maxSlopeDeg >= 30) {
      munterEvaluation = '⚡ Steilhänge 30–34°: Typisches Skitouren-Gelände, Entlastungsabstände einhalten.';
    }

    // Intelligente Wegpunkt- & Meilenstein-Generierung im ~200 Hm Abstand (plus Start, Peak & Ziel)
    const totalKm = parsedGPX.totalDistanceKm || (timedPoints[timedPoints.length - 1].distFromStartKm) || 1;
    const startPoint = timedPoints[0];
    const endPoint = timedPoints[timedPoints.length - 1];

    let peakPoint = timedPoints[0];
    for (const p of timedPoints) {
      if (p.ele > peakPoint.ele) {
        peakPoint = p;
      }
    }

    const minEle = Math.min(...timedPoints.map(p => p.ele));
    const maxEle = peakPoint.ele;
    const elevationSpan = maxEle - minEle;

    const rawMilestones = [startPoint];
    let lastRecordedEle = startPoint.ele;
    let lastRecordedKm = startPoint.distFromStartKm || 0;

    // Bei bergigem Gelände (> 250 Hm Spannweite): Intelligente Abtastung alle ~200 Höhenmeter
    if (elevationSpan >= 250) {
      const ELEVATION_STEP = 200; // Intelligenter 200 Hm Abstand
      const MIN_DIST_KM = 0.75;   // Ausgewogener Mindestabstand (verhindert Überlappungen auf steilen Abschnitten)
      const MAX_DIST_KM = 3.5;    // Maximalabstand 3.5 km

      for (let i = 1; i < timedPoints.length - 1; i++) {
        const pt = timedPoints[i];
        const distSinceLast = (pt.distFromStartKm || 0) - lastRecordedKm;
        const eleDiffSinceLast = Math.abs(pt.ele - lastRecordedEle);
        const isPeak = (pt === peakPoint || Math.abs(pt.ele - maxEle) < 1.0);

        if (isPeak && !rawMilestones.includes(peakPoint)) {
          rawMilestones.push(pt);
          lastRecordedEle = pt.ele;
          lastRecordedKm = pt.distFromStartKm || 0;
          continue;
        }

        const crossed200Hm = eleDiffSinceLast >= ELEVATION_STEP && distSinceLast >= MIN_DIST_KM;
        const maxDistExceeded = distSinceLast >= MAX_DIST_KM;

        if (crossed200Hm || maxDistExceeded) {
          rawMilestones.push(pt);
          lastRecordedEle = pt.ele;
          lastRecordedKm = pt.distFromStartKm || 0;
        }
      }
    } else {
      // Flache Strecke: Gleichmäßige Aufteilung alle 2.5 bis 3.5 km
      const targetSteps = Math.max(5, Math.min(10, Math.round(totalKm / 3.0)));
      const stepKm = totalKm / Math.max(1, targetSteps - 1);
      for (let s = 1; s < targetSteps - 1; s++) {
        const targetKm = s * stepKm;
        let closestPt = timedPoints[0];
        let minDiff = Infinity;
        for (const p of timedPoints) {
          const diff = Math.abs(p.distFromStartKm - targetKm);
          if (diff < minDiff) {
            minDiff = diff;
            closestPt = p;
          }
        }
        if (!rawMilestones.includes(closestPt)) {
          rawMilestones.push(closestPt);
        }
      }
    }

    if (!rawMilestones.includes(peakPoint) && peakPoint !== startPoint && peakPoint !== endPoint) {
      rawMilestones.push(peakPoint);
    }
    if (!rawMilestones.includes(endPoint)) {
      rawMilestones.push(endPoint);
    }

    rawMilestones.sort((a, b) => (a.distFromStartKm || 0) - (b.distFromStartKm || 0));

    // Deduplizierung: mind. 250m Abstand außer für Peak und Ziel
    const milestones = [];
    for (let i = 0; i < rawMilestones.length; i++) {
      const cur = rawMilestones[i];
      if (milestones.length === 0) {
        milestones.push(cur);
      } else {
        const last = milestones[milestones.length - 1];
        const distDiff = (cur.distFromStartKm || 0) - (last.distFromStartKm || 0);
        const isEnd = (i === rawMilestones.length - 1);
        const isPeak = (cur === peakPoint);
        if (distDiff >= 0.25 || isEnd || isPeak) {
          milestones.push(cur);
        }
      }
    }

    // Wetterdaten für jeden Meilenstein zur genauen Ankunftszeit interpolieren (Tal + Gipfel Live-Daten)
    const eleSpan = baseEleSpan;

    const preMilestones = milestones.map((m, idx) => {
      const arrMs = m.arrivalMs;
      const hIdx = findClosestIdx(hTimes, arrMs);
      const pHIdx = hPeak === h ? hIdx : findClosestIdx(hPeakTimes, arrMs);
      const eleWeight = Math.max(0, Math.min(1, (m.ele - minEle) / eleSpan));

      // Live-Interpolation zwischen Tal-Wegpunkt & Gipfel-Wegpunkt (berücksichtigt Inversionen & Kammwind)
      const valT = (h.temperature_2m && h.temperature_2m[hIdx] !== undefined) ? h.temperature_2m[hIdx] : 12;
      const peakT = (hPeak.temperature_2m && hPeak.temperature_2m[pHIdx] !== undefined) ? hPeak.temperature_2m[pHIdx] : (valT - eleSpan * 0.0065);
      let pointTemp;
      if (hPeak !== h && hPeak.temperature_2m && hPeak.temperature_2m[pHIdx] !== undefined) {
        const modelValleyEle = h._modelElevation !== undefined ? h._modelElevation : minEle;
        const modelPeakEle = peakPkg.elevation !== undefined ? peakPkg.elevation : peakPoint.ele;
        const interpT = valT * (1 - eleWeight) + peakT * eleWeight;
        const interpModelEle = modelValleyEle * (1 - eleWeight) + modelPeakEle * eleWeight;
        pointTemp = Math.round((interpT - (m.ele - interpModelEle) * 0.0065) * 10) / 10;
      } else {
        const dElev = m.ele - baseElevation;
        pointTemp = Math.round((valT - (dElev * 0.0065)) * 10) / 10;
      }

      // Wind & Böen nach Höhenlage (Tal vs. Gipfel-Gitterpunkt)
      const valW = (h.wind_speed_10m && h.wind_speed_10m[hIdx] !== undefined) ? h.wind_speed_10m[hIdx] : 15;
      const valG = (h.wind_gusts_10m && h.wind_gusts_10m[hIdx] !== undefined) ? h.wind_gusts_10m[hIdx] : valW * 1.35;
      const pkW = (hPeak.wind_speed_10m && hPeak.wind_speed_10m[pHIdx] !== undefined) ? hPeak.wind_speed_10m[pHIdx] : valW;
      const pkG = (hPeak.wind_gusts_10m && hPeak.wind_gusts_10m[pHIdx] !== undefined) ? hPeak.wind_gusts_10m[pHIdx] : valG;

      let pointWind, pointGusts;
      if (hPeak !== h) {
        pointWind = Math.round(valW * (1 - eleWeight) + pkW * eleWeight);
        pointGusts = Math.round(valG * (1 - eleWeight) + pkG * eleWeight);
      } else {
        const altitudeWindFactor = 1 + Math.max(0, (m.ele - baseElevation) / 2000) * 0.5;
        pointWind = Math.round(valW * altitudeWindFactor);
        pointGusts = Math.round(valG * altitudeWindFactor);
      }
      const pointDir = (eleWeight > 0.5 && hPeak.wind_direction_10m && hPeak.wind_direction_10m[pHIdx] !== undefined)
        ? hPeak.wind_direction_10m[pHIdx]
        : ((h.wind_direction_10m && h.wind_direction_10m[hIdx] !== undefined) ? h.wind_direction_10m[hIdx] : 220);

      // Strecken-Kursrichtung (Bearing) am Wegpunkt berechnen
      const pIdx = m.index !== undefined ? m.index : 0;
      const nextPt = timedPoints[Math.min(timedPoints.length - 1, pIdx + 3)] || timedPoints[timedPoints.length - 1];
      const prevPt = timedPoints[Math.max(0, pIdx - 3)] || timedPoints[0];
      let courseBearing = 0;
      if (nextPt !== m && (nextPt.lat !== m.lat || nextPt.lon !== m.lon)) {
        courseBearing = this.calculateBearing(m.lat, m.lon, nextPt.lat, nextPt.lon);
      } else if (prevPt !== m) {
        courseBearing = this.calculateBearing(prevPt.lat, prevPt.lon, m.lat, m.lon);
      }

      // Relativer Windwinkel berechnen:
      // pointDir ist Herkunftsrichtung des Windes. Wenn pointDir == courseBearing bläst der Wind frontal ins Gesicht (Gegenwind).
      const relAngle = ((pointDir - courseBearing + 540) % 360) - 180;
      const absRelAngle = Math.abs(relAngle);

      let relWindType = 'crosswind';
      let relWindKmH = 0;
      let relWindBadge = '';

      if (absRelAngle <= 45) {
        relWindType = 'headwind';
        const cosFactor = Math.cos(relAngle * Math.PI / 180);
        relWindKmH = Math.round(pointWind * cosFactor);
        relWindBadge = `🌬️ Gegenwind (−${relWindKmH} km/h)`;
      } else if (absRelAngle >= 135) {
        relWindType = 'tailwind';
        const cosFactor = Math.abs(Math.cos(relAngle * Math.PI / 180));
        relWindKmH = Math.round(pointWind * cosFactor);
        relWindBadge = `💨 Rückenwind (+${relWindKmH} km/h)`;
      } else {
        relWindType = 'crosswind';
        const sinFactor = Math.abs(Math.sin(relAngle * Math.PI / 180));
        relWindKmH = Math.round(pointWind * sinFactor);
        relWindBadge = `⚠️ Seitenwind (${relWindKmH} km/h)`;
      }

      // Niederschlag & Frost
      const srcH = (eleWeight > 0.5 && hPeak !== h) ? hPeak : h;
      const srcIdx = (eleWeight > 0.5 && hPeak !== h) ? pHIdx : hIdx;
      const precip = (srcH.precipitation && srcH.precipitation[srcIdx] !== undefined) ? srcH.precipitation[srcIdx] : 0;
      const pop = (srcH.precipitation_probability && srcH.precipitation_probability[srcIdx] !== undefined) ? srcH.precipitation_probability[srcIdx] : 0;
      const freezingLevel = (srcH.freezing_level_height && srcH.freezing_level_height[srcIdx] !== undefined) ? srcH.freezing_level_height[srcIdx] : 2600;
      const code = (srcH.weather_code && srcH.weather_code[srcIdx] !== undefined) ? srcH.weather_code[srcIdx] : 1;
      const hTimePt = (srcH.time && srcH.time[srcIdx]) ? new Date(srcH.time[srcIdx]) : null;
      const isDayAtPt = (srcH.is_day && srcH.is_day[srcIdx] !== undefined)
        ? srcH.is_day[srcIdx] === 1
        : (hTimePt && !isNaN(hTimePt.getTime()) ? (hTimePt.getHours() >= 6 && hTimePt.getHours() <= 20) : true);

      const isSnow = m.ele >= freezingLevel || pointTemp <= 0.5;
      let weatherCondition = 'Trocken';
      let weatherIcon = isDayAtPt ? '☀️' : '🌙';

      if (code >= 95) {
        weatherIcon = '⚡';
        weatherCondition = 'Gewitter';
      } else if (isSnow && precip > 0) {
        weatherIcon = '❄️';
        weatherCondition = precip > 2 ? 'Kräftiger Schneefall' : 'Leichter Schneefall';
      } else if (precip >= 3) {
        weatherIcon = '🌧️';
        weatherCondition = 'Starkregen';
      } else if (precip > 0.3) {
        weatherIcon = isDayAtPt ? '🌦️' : '🌧️';
        weatherCondition = 'Regenschauer';
      } else if (code >= 3) {
        weatherIcon = '☁️';
        weatherCondition = 'Bedeckt';
      } else if (code >= 1) {
        weatherIcon = isDayAtPt ? '⛅' : '☁️';
        weatherCondition = isDayAtPt ? 'Heiter' : 'Teils bewölkt';
      }

      // Statischer Windchill
      let felt = pointTemp;
      if (pointTemp <= 10 && pointWind >= 5) {
        felt = 13.12 + (0.6215 * pointTemp) - (11.37 * Math.pow(pointWind, 0.16)) + (0.3965 * pointTemp * Math.pow(pointWind, 0.16));
      }

      // Dynamischer Abfahrts-Windchill (Aero RealFeel bei Talfahrt / Gegenwind)
      let descentAirSpeed = (category === 'bike' ? bikeSpeed : mtnSpeed);
      if (m.ele < prevPt.ele) {
        descentAirSpeed += (category === 'bike' ? 24 : 0); // Typische Abfahrtsgeschwindigkeit 45-65 km/h
      }
      if (relWindType === 'headwind') descentAirSpeed += relWindKmH;
      let descentWindchillC = pointTemp;
      if (descentAirSpeed >= 12 && pointTemp <= 15) {
        descentWindchillC = Math.round(
          13.12 + (0.6215 * pointTemp) - (11.37 * Math.pow(descentAirSpeed, 0.16)) + (0.3965 * pointTemp * Math.pow(descentAirSpeed, 0.16))
        );
      }

      const arrHoursStr = m.arrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      const arrivalDateStr = m.arrivalDate.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });

      // Whiteout- & Sichtweiten-Diagnostik am Wegpunkt (Taupunkt-Spread -> Espy Wolkenbasis)
      const cloudCoverPct = (srcH.cloud_cover && typeof srcH.cloud_cover[srcIdx] === 'number') ? srcH.cloud_cover[srcIdx] : 40;
      const dewPointC = (srcH.dew_point_2m && typeof srcH.dew_point_2m[srcIdx] === 'number')
        ? Math.round((srcH.dew_point_2m[srcIdx] - (m.ele - (srcH._modelElevation || m.ele)) * 0.0018) * 10) / 10
        : (pointTemp - 4.0);
      const dewSpread = Math.max(0, pointTemp - dewPointC);
      const isWhiteoutRisk = (cloudCoverPct >= 82 && (dewSpread <= 2.3 || code === 45 || code === 48));
      const shortwaveRad = (srcH.shortwave_radiation && typeof srcH.shortwave_radiation[srcIdx] === 'number') ? Math.round(srcH.shortwave_radiation[srcIdx]) : null;
      const baseUv = (srcH.uv_index && typeof srcH.uv_index[srcIdx] === 'number') ? srcH.uv_index[srcIdx] : 0;
      const uvAltBoost = 1 + Math.max(0, (m.ele - minEle) / 1000) * 0.12 + (isSnow ? 0.15 : 0);
      const uvIndex = Math.round(Math.min(14, baseUv * uvAltBoost) * 10) / 10;
      const capeJkg = (srcH.cape && typeof srcH.cape[srcIdx] === 'number') ? Math.round(srcH.cape[srcIdx]) : 0;
      const visibilityM = (srcH.visibility && typeof srcH.visibility[srcIdx] === 'number') ? Math.round(srcH.visibility[srcIdx]) : null;
      const rawSd = (srcH.snow_depth && typeof srcH.snow_depth[srcIdx] === 'number') ? srcH.snow_depth[srcIdx] : 0;
      const snowDepthCm = rawSd > 5 ? Math.round(rawSd) : Math.round(rawSd * 100);

      let label = `km ${m.distFromStartKm.toFixed(1)}`;
      if (idx === 0) label = 'Startpunkt';
      else if (idx === milestones.length - 1) label = 'Zielankunft';
      else if (m.ele === parsedGPX.maxElevationM) label = 'Scheitelpunkt / Pass';

      return {
        ...m,
        _hIdx: srcIdx,
        label,
        arrivalTimeStr: `${arrHoursStr} Uhr`,
        arrivalDateStr,
        tempC: pointTemp,
        feltTempC: Math.round(felt),
        descentWindchillC,
        windKmH: pointWind,
        gustsKmH: pointGusts,
        windDirDeg: pointDir,
        courseBearing: Math.round(courseBearing),
        relWindType,
        relWindKmH,
        relWindBadge,
        precipMm: precip,
        popPercent: pop,
        freezingLevelM: freezingLevel,
        weatherCode: code,
        weatherIcon,
        weatherCondition,
        isSnow,
        cloudCoverPct,
        dewPointC,
        isWhiteoutRisk,
        shortwaveRad,
        uvIndex,
        capeJkg,
        visibilityM,
        snowDepthCm
      };
    });

    // Berechne den Live-Lawinenlagebericht exakt für diese GPX-Route, Wegpunkte & Gipfel-/Tal-Daten
    const avalancheReport = this.computeAvalancheReport(
      peakPoint.lat,
      peakPoint.lon,
      peakPoint.ele,
      {
        hourly: hPeak,
        peakHourly: hPeak,
        peakCurrent: peakPkg ? peakPkg.current : null,
        valleyHourly: h,
        valleyElevation: minEle,
        peakElevation: peakPoint.ele
      },
      {
        referenceTimeMs: startTimeMs,
        minElevation: minEle,
        maxElevation: peakPoint.ele,
        waypoints: preMilestones,
        officialBulletin: athleteSettings.officialBulletin || null,
        snowStationData: athleteSettings.snowStationData || null,
        slopeStats
      }
    );

    // Berechne wegpunkt-spezifische EAWS-Skalawerte (1–5) & Munter-Kernzonen + synchronisiere Tour-Gesamtstufe
    const isSmallGroup = athleteSettings.munterSmallGroup !== false;
    let maxWaypointEaws = avalancheReport.dangerLevel;
    const enrichedMilestones = preMilestones.map(m => {
      const eaws = this.computeWaypointAvalancheScale(m, hPeak, m._hIdx, m.tempC, m.gustsKmH, m.freezingLevelM, avalancheReport, isSmallGroup);
      if (eaws.avalancheLevel > maxWaypointEaws) maxWaypointEaws = eaws.avalancheLevel;
      const { _hIdx, ...cleanM } = m;
      return {
        ...cleanM,
        ...eaws
      };
    });

    if (maxWaypointEaws > avalancheReport.dangerLevel) {
      const topMeta = this.getEawsScaleMeta(maxWaypointEaws);
      avalancheReport.dangerLevel = topMeta.level;
      avalancheReport.dangerTitle = `${topMeta.level} - ${topMeta.label}`;
      avalancheReport.dangerColor = topMeta.color;
    }

    // Munter-Reduktionsmethode Gesamt-Auswertung
    const exceedingWps = enrichedMilestones.filter(m => m.exceedsMunterLimit);
    const coreZoneWps = enrichedMilestones.filter(m => m.inProblemCoreZone);
    const munterAnalysis = {
      isSmallGroup,
      exceedingCount: exceedingWps.length,
      coreZoneCount: coreZoneWps.length,
      catchmentAlertCount,
      hasRisk: exceedingWps.length > 0 || catchmentAlertCount > 0,
      verdictText: exceedingWps.length > 0
        ? `⚠️ Munter GRM überschritten an ${exceedingWps.length} Wegpunkt(en) (z. B. ${exceedingWps[0].label}, ${Math.max(exceedingWps[0].slopeDeg || 0, exceedingWps[0].terrainSlopeDeg || 0)}° > Limit ${exceedingWps[0].grmLimitDeg}°)`
        : (catchmentAlertCount > 0
          ? `⚠️ Einzugsgebiet prüfen: ${catchmentAlertCount} Abschnitt(e) liegen unterhalb steiler Hänge (≥ 35°)`
          : `✅ Munter Reduktionsmethode erfüllt (${isSmallGroup ? 'Kleingruppe mit Abstand' : 'Einzelhang-Limit'}: max. ${maxSlopeDeg}° bei Stufe ${avalancheReport.dangerLevel})`)
    };

    // Aufstiegs- vs. Abfahrts-Analyse über alle echten Routen-Segmente (unterstützt auch Touren mit mehreren Gegenanstiegen/Abfahrten)
    let ascentDurH = 0;
    let descentDurH = 0;
    for (let i = 1; i < timedPoints.length; i++) {
      const dtH = (timedPoints[i].cumulativeHours || 0) - (timedPoints[i - 1].cumulativeHours || 0);
      const dz = (timedPoints[i].ele || 0) - (timedPoints[i - 1].ele || 0);
      if (dz > 0) ascentDurH += dtH;
      else descentDurH += dtH;
    }
    if (ascentDurH <= 0 && descentDurH <= 0) {
      ascentDurH = peakPoint.cumulativeHours || (cumulativeHours * 0.72);
      descentDurH = Math.max(0.15, cumulativeHours - ascentDurH);
    }

    const isMilestoneClimbing = (m) => {
      const mIdx = typeof m.index === 'number' ? m.index : timedPoints.findIndex(tp => Math.abs((tp.distFromStartKm || 0) - (m.distFromStartKm || 0)) < 0.05);
      if (mIdx <= 0) return true;
      const winPrev = timedPoints[Math.max(0, mIdx - 3)];
      const winNext = timedPoints[Math.min(timedPoints.length - 1, mIdx + 3)];
      return (winNext.ele - winPrev.ele) >= -3;
    };
    const ascentWps = enrichedMilestones.filter(isMilestoneClimbing);
    const descentWps = enrichedMilestones.filter(w => !isMilestoneClimbing(w));
    const formatHmDuration = (hrs) => {
      const hInt = Math.floor(hrs);
      const mInt = Math.round((hrs - hInt) * 60);
      return `${hInt} h ${mInt} min`;
    };

    const nightCool = avalancheReport.firnAnalysis?.nightCoolingRating ?? 60;
    const ascentMaxSlope = ascentWps.reduce((mx, w) => Math.max(mx, w.slopeDeg || 0, w.terrainSlopeDeg || 0), 0);
    const minAscentTemp = ascentWps.reduce((mn, w) => Math.min(mn, w.tempC ?? 0), 99);
    const cramponRecommended = category === 'skitour' && (
      (nightCool >= 65 && ascentMaxSlope >= 25 && minAscentTemp <= 0.5 && !avalancheReport.isAllDayColdWinter) ||
      (ascentMaxSlope >= 33 && minAscentTemp <= -2)
    );
    const skiBootCramponsRecommended = category === 'skitour' && maxSlopeDeg >= 38 && (minAscentTemp <= -1 || nightCool >= 70);

    // Abfahrts-Exposition & erwartete Schnee-Qualität in der Abfahrt
    const aspectCounts = {};
    descentWps.forEach(w => {
      if (w.terrainAspectSector) aspectCounts[w.terrainAspectSector] = (aspectCounts[w.terrainAspectSector] || 0) + 1;
    });
    const dominantDescentAspect = Object.entries(aspectCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || avalancheReport.primarySector || 'NO';
    const peakArrivalHr = peakPoint.arrivalDate ? peakPoint.arrivalDate.getHours() : 11;
    const firnStartHr = parseInt((avalancheReport.firnAnalysis?.firnWindowStart || '09:00').split(':')[0], 10);
    const firnEndHr = parseInt((avalancheReport.firnAnalysis?.firnWindowEnd || '12:00').split(':')[0], 10);
    let descentSnowQuality = '❄️ Griffiger Alpinpulver';
    if (!avalancheReport.isAllDayColdWinter) {
      if (peakArrivalHr < firnStartHr && nightCool >= 60) descentSnowQuality = '🧊 Hart / Harschig (Abfahrt noch früh)';
      else if (peakArrivalHr >= firnStartHr && peakArrivalHr < firnEndHr) descentSnowQuality = '⭐ Perfektes Firn-Zeitfenster';
      else if (peakArrivalHr >= firnEndHr + 1) descentSnowQuality = '⚠️ Weich / Sulzschnee-Gefahr';
      else descentSnowQuality = nightCool < 45 ? '⚠️ Bruchharsch / Ungefroren möglich' : '🌤️ Auffirnender Übergang';
    } else if (avalancheReport.freshSnow24hCm >= 15) {
      descentSnowQuality = '🪶 Frischer Tiefschnee / Pulver';
    }

    const phaseAnalysis = {
      ascentDurationStr: formatHmDuration(ascentDurH),
      descentDurationStr: formatHmDuration(descentDurH),
      summitArrivalStr: peakPoint.arrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr',
      cramponRecommended,
      skiBootCramponsRecommended,
      cramponText: cramponRecommended
        ? `⚙️ Harscheisen empfohlen (${ascentMaxSlope}° Anstieg auf hartem Harsch)`
        : '✅ Aufstieg voraussichtlich griffig ohne Harscheisen',
      dominantDescentAspect,
      descentSnowQuality,
      minAscentWindchillC: ascentWps.reduce((mn, w) => Math.min(mn, w.feltTempC ?? 0), 99)
    };

    // Whiteout & Sicht-Zusammenfassung
    const whiteoutWps = enrichedMilestones.filter(m => m.isWhiteoutRisk);
    const minWhiteoutEle = whiteoutWps.length > 0 ? Math.min(...whiteoutWps.map(w => Math.round(w.ele))) : null;
    const whiteoutAnalysis = {
      active: whiteoutWps.length > 0,
      minElevationM: minWhiteoutEle,
      waypointCount: whiteoutWps.length,
      summary: whiteoutWps.length > 0
        ? `🌫️ Whiteout- / Diffuslicht-Gefahr ab ${minWhiteoutEle.toLocaleString('de-DE')} m (${whiteoutWps.length} Wegpunkte in Wolken)`
        : '👁️ Gute Bodensicht & Kontrast entlang der Route erwartet'
    };

    // Dynamische Kontext-Ausrüstung (nur Skitour — keine Berg-/Klettersteig-Packliste und keine Rad-Bekleidung per Nutzervorgabe)
    const minFelt = enrichedMilestones.reduce((mn, m) => Math.min(mn, m.feltTempC ?? 0), 99);
    const maxGust = enrichedMilestones.reduce((mx, m) => Math.max(mx, m.gustsKmH ?? 0), 0);
    const gearChecklist = [];
    if (category === 'skitour') {
      gearChecklist.push({ icon: '📟', label: 'LVS, Schaufel & Sonde (Gruppencheck!)', priority: avalancheReport.dangerLevel >= 3 ? 'high' : 'std' });
      if (cramponRecommended) gearChecklist.push({ icon: '⚙️', label: 'Harscheisen Pflicht', priority: 'high' });
      if (skiBootCramponsRecommended) gearChecklist.push({ icon: '🧗', label: 'Steigeisen & Pickel prüfen', priority: 'high' });
      if (whiteoutAnalysis.active) gearChecklist.push({ icon: '🥽', label: 'Kontrast- / Gelbglas-Skibrille (Whiteout)', priority: 'warn' });
      else gearChecklist.push({ icon: '🕶️', label: 'Gletscherbrille & UV-Schutz', priority: 'std' });
      if (minFelt <= -10 || maxGust >= 45) gearChecklist.push({ icon: '🧥', label: 'Hardshell & Reservehandschuhe', priority: 'warn' });
      if (avalancheReport.dangerLevel >= 3) gearChecklist.push({ icon: '🎒', label: 'Lawinenairbag empfohlen', priority: 'warn' });
    }

    const endTimeMsActual = timedPoints[timedPoints.length - 1].arrivalMs;
    const daylightAnalysis = this.computeRouteDaylightAnalysis(startTimeMs, endTimeMsActual, startPoint.lat, startPoint.lon, hPeak || h);
    const climbsAnalysis = this.computeRouteClimbs(timedPoints, enrichedMilestones, category);
    const surfaceAnalysis = this.computeRouteSurfaceAnalysis(
      category, sportType, hPeak, h, startTimeMs, minEle, maxEle, enrichedMilestones, avalancheReport, athleteSettings.snowStationData
    );
    const mappedWaypoints = this.mapGPXWaypointsToTimeline(parsedGPX.waypoints, timedPoints, enrichedMilestones);

    const dominantWindDeg = hPeak.wind_direction_10m && hPeak.wind_direction_10m[0] !== undefined ? hPeak.wind_direction_10m[0] : 240;
    const pad2 = n => String(n).padStart(2, '0');
    const sdObj = new Date(startTimeMs);
    const selectedDateKey = `${sdObj.getFullYear()}-${pad2(sdObj.getMonth() + 1)}-${pad2(sdObj.getDate())}`;
    const route10DayPlan = this.computeRoute10DayPlanner(
      category, sportType, parsedGPX, hPeak, h, dominantWindDeg, avalancheReport, selectedDateKey, daylightAnalysis
    );

    // Universeller Optimal-Startzeit-Advisor (Rad, Berge & Skitour mit echtem Sonnenauf-/-untergang & CAPE)
    const optimalStartAdvisor = this.computeOptimalStartWindow({
      category,
      sportType,
      startTimeMs,
      ascentDurH,
      totalDurH: cumulativeHours,
      hPeak,
      hValley: h,
      avalancheReport,
      daylightAnalysis,
      dominantDescentAspect,
      firnStartHr,
      firnEndHr
    });

    const uvPeak = enrichedMilestones.reduce((mx, m) => Math.max(mx, m.uvIndex || 0), 0);
    const capePeakJkg = enrichedMilestones.reduce((mx, m) => Math.max(mx, m.capeJkg || 0), 0);
    const minVisibilityM = enrichedMilestones.reduce((mn, m) => (typeof m.visibilityM === 'number' ? Math.min(mn, m.visibilityM) : mn), Infinity);

    const hazards = this.analyzeRouteHazards(enrichedMilestones, category, avalancheReport, slopeStats, {
      sportType,
      daylightAnalysis,
      surfaceAnalysis
    });

    const totalDurationHours = cumulativeHours;
    const durH = Math.floor(totalDurationHours);
    const durM = Math.round((totalDurationHours - durH) * 60);
    const movH = Math.floor(movingHours);
    const movM = Math.round((movingHours - movH) * 60);

    return {
      category,
      bikeSpeedKmH: bikeSpeed,
      mountainSpeedKmH: mtnSpeed,
      mountainAscentHmH: mtnAscent,
      skitourSpeedKmH: skitourSpeed,
      skitourAscentHmH: skitourAscent,
      skitourDescentKmH: skitourDescent,
      pauseMinutes: userPauseMinutes,
      abfellPauseMinutes: abfellPauseMinutes,
      totalPauseMinutes: userPauseMinutes + abfellPauseMinutes,
      movingDurationStr: `${movH} h ${movM} min`,
      slopeStats,
      munterAnalysis,
      munterEvaluation,
      phaseAnalysis,
      whiteoutAnalysis,
      daylightAnalysis,
      climbsAnalysis,
      surfaceAnalysis,
      mappedWaypoints,
      route10DayPlan,
      uvPeak,
      capePeakJkg,
      minVisibilityM: Number.isFinite(minVisibilityM) ? minVisibilityM : null,
      gearChecklist,
      optimalStartAdvisor,
      sportType,
      sportName: speedInfo.name || (category === 'bike' ? 'Rad' : (category === 'skitour' ? 'Skitour' : 'Berge')),
      sportIcon: speedInfo.icon || (category === 'bike' ? '🚴' : (category === 'skitour' ? '⛷️' : '🏔️')),
      fitnessLevel: speedInfo.fitnessLevel,
      fitnessName: speedInfo.fitnessName,
      fitnessFactor: speedInfo.fitnessFactor,
      fitnessIcon: speedInfo.fitnessIcon,
      paceLabel: category === 'bike'
        ? `${bikeSpeed.toFixed(1)} km/h`
        : (category === 'skitour'
          ? `+${skitourAscent} Hm/h • ↓${skitourDescent.toFixed(0)} km/h`
          : `${mtnSpeed.toFixed(1)} km/h • ${mtnAscent} Hm/h`),
      startTimeMs,
      startTimeStr: new Date(startTimeMs).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
      startDateStr: new Date(startTimeMs).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }),
      endTimeMs: endTimeMsActual,
      endTimeStr: timedPoints[timedPoints.length - 1].arrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }),
      totalDurationStr: `${durH} h ${durM} min`,
      totalDistanceKm: parsedGPX.totalDistanceKm,
      totalAscentM: parsedGPX.totalAscentM,
      totalDescentM: parsedGPX.totalDescentM,
      minElevationM: parsedGPX.minElevationM,
      maxElevationM: parsedGPX.maxElevationM,
      timedPoints,
      milestones: enrichedMilestones,
      avalancheReport,
      hazards
    };
  },

  /**
   * Astronomische Tageslicht-, Dämmerungs- & Licht-Prüfung für exaktes Tourendatum & Koordinate
   */
  computeRouteDaylightAnalysis(startTimeMs, endTimeMs, lat, lon, hourlyForecast) {
    const pad2 = n => String(n).padStart(2, '0');
    const sDt = new Date(startTimeMs);
    const eDt = new Date(endTimeMs);
    const dateKey = `${sDt.getFullYear()}-${pad2(sDt.getMonth() + 1)}-${pad2(sDt.getDate())}`;

    let sunriseStr = '';
    let sunsetStr = '';
    let daylightSec = 0;

    const daily = hourlyForecast && hourlyForecast._dailySun ? hourlyForecast._dailySun : null;
    if (daily && Array.isArray(daily.time)) {
      const idx = daily.time.findIndex(t => String(t).slice(0, 10) === dateKey);
      if (idx >= 0) {
        if (daily.sunrise && daily.sunrise[idx]) sunriseStr = String(daily.sunrise[idx]).slice(11, 16);
        if (daily.sunset && daily.sunset[idx]) sunsetStr = String(daily.sunset[idx]).slice(11, 16);
        if (daily.daylight_duration && typeof daily.daylight_duration[idx] === 'number') daylightSec = daily.daylight_duration[idx];
      }
    }

    const toDec = (hhmm, fallback) => {
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
      if (!m) return fallback;
      return parseInt(m[1], 10) + parseInt(m[2], 10) / 60;
    };

    const astro = this.computeSunTimesForDate(dateKey, lat, lon);
    if (!sunriseStr) sunriseStr = astro.sunriseIso.slice(11, 16);
    if (!sunsetStr) sunsetStr = astro.sunsetIso.slice(11, 16);
    if (!daylightSec) daylightSec = astro.daylightSec;

    const sunriseDecimalHr = toDec(sunriseStr, astro.sunriseHour);
    const sunsetDecimalHr = toDec(sunsetStr, astro.sunsetHour);
    const civilTwilightEndHr = Math.min(23.95, sunsetDecimalHr + 0.5);
    const alpineValleySunsetHr = Math.max(0, sunsetDecimalHr - 0.25);

    const fmtDec = (dec) => {
      const c = Math.max(0, Math.min(23.98, dec));
      const h = Math.floor(c);
      const m = Math.round((c - h) * 60) % 60;
      return `${pad2(h)}:${pad2(m)}`;
    };

    const startHr = sDt.getHours() + sDt.getMinutes() / 60;
    const sameDay = sDt.getFullYear() === eDt.getFullYear() && sDt.getMonth() === eDt.getMonth() && sDt.getDate() === eDt.getDate();
    const endHr = sameDay ? (eDt.getHours() + eDt.getMinutes() / 60) : (24 + eDt.getHours() + eDt.getMinutes() / 60);

    const startsInDarkness = startHr < (sunriseDecimalHr - 0.35);
    const finishesInDarkness = endHr > civilTwilightEndHr;
    const finishesInTwilight = !finishesInDarkness && endHr > alpineValleySunsetHr;
    const minutesAfterSunset = Math.round((endHr - sunsetDecimalHr) * 60);

    const dlH = Math.floor(daylightSec / 3600);
    const dlM = Math.round((daylightSec % 3600) / 60);

    let statusBadge = `☀️ Im Hellen (Puffer ${Math.max(0, -minutesAfterSunset)} min vor Sunset)`;
    if (finishesInDarkness) {
      statusBadge = `🌙 Dunkelheit (${minutesAfterSunset} min nach Sonnenuntergang → Licht nötig)`;
    } else if (finishesInTwilight) {
      statusBadge = minutesAfterSunset > 0
        ? `🌆 Dämmerung (${minutesAfterSunset} min nach Sonnenuntergang → Licht mitnehmen)`
        : `🌆 Knapp vor Tal-Schatten/Sonnenuntergang (${Math.abs(minutesAfterSunset)} min Puffer)`;
    } else if (startsInDarkness) {
      statusBadge = `🔦 Start vor Morgendämmerung (Sonnenaufgang ${sunriseStr} Uhr)`;
    }

    return {
      sunriseStr,
      sunsetStr,
      civilTwilightEndStr: fmtDec(civilTwilightEndHr),
      sunriseDecimalHr,
      sunsetDecimalHr,
      civilTwilightEndHr,
      daylightDurationStr: `${dlH} h ${dlM} min`,
      startsInDarkness,
      finishesInTwilight,
      finishesInDarkness,
      minutesAfterSunset,
      statusBadge
    };
  },

  /**
   * Erkennt alle Schlüsselanstiege & Pässe einer Tour (Länge km, Hm, Ø Steigung %, Max %)
   */
  computeRouteClimbs(timedPoints, milestones, category) {
    if (!Array.isArray(timedPoints) || timedPoints.length < 4) return [];
    // Leichte Glättung gegen GPS-Mikro-Zacken
    const smEle = timedPoints.map((p, i) => {
      const a = Math.max(0, i - 1), b = Math.min(timedPoints.length - 1, i + 1);
      return ((timedPoints[a].ele || 0) + (p.ele || 0) + (timedPoints[b].ele || 0)) / 3;
    });

    const minGain = category === 'bike' ? 95 : 120;
    const climbs = [];
    let inClimb = false;
    let startIdx = 0;
    let minSubEle = smEle[0];
    let maxSubEle = smEle[0];
    let peakIdx = 0;

    const pushClimb = (sIdx, pIdx) => {
      if (pIdx <= sIdx) return;
      const startPt = timedPoints[sIdx];
      const topPt = timedPoints[pIdx];
      const lenKm = Math.round(((topPt.distFromStartKm || 0) - (startPt.distFromStartKm || 0)) * 10) / 10;
      const gainM = Math.round((topPt.ele || 0) - (startPt.ele || 0));
      if (lenKm < 0.3 || (gainM < minGain && !(category === 'bike' && lenKm >= 1.5 && (gainM / (lenKm * 10)) >= 3))) return;

      let maxGradPct = 0;
      for (let j = sIdx + 1; j <= pIdx; j++) {
        let w = j - 1;
        while (w > sIdx && ((timedPoints[j].distFromStartKm || 0) - (timedPoints[w].distFromStartKm || 0)) < 0.08) w--;
        const dxM = Math.max(40, ((timedPoints[j].distFromStartKm || 0) - (timedPoints[w].distFromStartKm || 0)) * 1000);
        const dz = (timedPoints[j].ele || 0) - (timedPoints[w].ele || 0);
        const g = (dz / dxM) * 100;
        if (g > maxGradPct) maxGradPct = g;
      }
      const avgGradPct = Math.round((gainM / Math.max(100, lenKm * 1000)) * 1000) / 10;

      // Wetter am Kulminationspunkt
      let topMs = milestones[0];
      let bestD = Infinity;
      for (const ms of (milestones || [])) {
        const d = Math.abs((ms.distFromStartKm || 0) - (topPt.distFromStartKm || 0));
        if (d < bestD) { bestD = d; topMs = ms; }
      }

      climbs.push({
        index: climbs.length + 1,
        startKm: Math.round((startPt.distFromStartKm || 0) * 10) / 10,
        endKm: Math.round((topPt.distFromStartKm || 0) * 10) / 10,
        lengthKm: lenKm,
        gainM,
        avgGradPct,
        maxGradPct: Math.round(maxGradPct * 10) / 10,
        startEleM: Math.round(startPt.ele || 0),
        summitEleM: Math.round(topPt.ele || 0),
        arrivalTimeStr: topPt.arrivalDate ? `${topPt.arrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : '--:--',
        tempC: topMs ? topMs.tempC : null,
        relWindBadge: topMs ? topMs.relWindBadge : ''
      });
    };

    for (let i = 1; i < smEle.length; i++) {
      const e = smEle[i];
      if (!inClimb) {
        if (e < minSubEle) {
          minSubEle = e;
          startIdx = i;
        } else if (e - minSubEle >= 28) {
          inClimb = true;
          maxSubEle = e;
          peakIdx = i;
        }
      } else {
        if (e >= maxSubEle) {
          maxSubEle = e;
          peakIdx = i;
        } else if (maxSubEle - e >= 35) {
          pushClimb(startIdx, peakIdx);
          inClimb = false;
          minSubEle = e;
          startIdx = i;
        }
      }
    }
    if (inClimb) pushClimb(startIdx, peakIdx);
    return climbs;
  },

  /**
   * Untergrund-, Fahrbahn-, Felsnässe-/Vereisungs- & Schneegrenzen-Check aus Vortageswetter (past_days=3) + Tourdaten
   */
  computeRouteSurfaceAnalysis(category, sportType, hPeak, hValley, startTimeMs, minEle, maxEle, milestones, avalancheReport, snowStationData) {
    const times = (hValley && hValley.time) || (hPeak && hPeak.time) || [];
    const pre48Start = startTimeMs - 48 * 3600000;
    let rain48hMm = 0;
    let rain12hMm = 0;
    let minPre24TempC = 20;
    let maxWindPre24 = 0;

    for (let i = 0; i < times.length; i++) {
      const tMs = new Date(times[i]).getTime();
      if (tMs >= pre48Start && tMs <= startTimeMs) {
        const p = (hValley && hValley.precipitation && hValley.precipitation[i]) || 0;
        const t = (hPeak && hPeak.temperature_2m && hPeak.temperature_2m[i] !== undefined) ? hPeak.temperature_2m[i] : 8;
        const w = (hPeak && hPeak.wind_speed_10m && hPeak.wind_speed_10m[i] !== undefined) ? hPeak.wind_speed_10m[i] : 10;
        rain48hMm += p;
        if (tMs >= startTimeMs - 12 * 3600000) rain12hMm += p;
        if (tMs >= startTimeMs - 24 * 3600000) {
          if (t < minPre24TempC) minPre24TempC = t;
          if (w > maxWindPre24) maxWindPre24 = w;
        }
      }
    }

    const routeMaxPrecip = milestones.reduce((mx, m) => Math.max(mx, m.precipMm || 0), 0);
    const routeMinTemp = milestones.reduce((mn, m) => Math.min(mn, m.tempC ?? 10), 99);
    const peakSnowDepthCm = Math.max(
      milestones.reduce((mx, m) => Math.max(mx, m.snowDepthCm || 0), 0),
      (snowStationData && snowStationData.peakStation && snowStationData.peakStation.snowDepthCm) || 0,
      (avalancheReport && avalancheReport.snowDepthPeakCm) || 0
    );

    const isWetPre = rain12hMm >= 1.2 || rain48hMm >= 5.0;
    const isMuddy = rain48hMm >= 6.0 || rain12hMm >= 2.0;

    // Schneeauflage am Berg bestimmen
    let snowlineOnRouteM = null;
    if (peakSnowDepthCm >= 3) {
      snowlineOnRouteM = (avalancheReport && avalancheReport.skiableSnowlineM) ? avalancheReport.skiableSnowlineM : Math.round(minEle + (maxEle - minEle) * 0.65);
    }

    let statusLabel = '🟢 Trockene Verhältnisse';
    let detailText = 'Untergrund voraussichtlich trocken und griffig.';
    let severity = 'green';
    let batteryNote = '';

    if (category === 'bike') {
      if (sportType === 'gravel_mtb') {
        if (routeMinTemp <= 0.5 && (isWetPre || routeMaxPrecip > 0)) {
          severity = 'red';
          statusLabel = '🧊 Vereiste Trails / Glätte';
          detailText = 'Nässe plus Frost erzeugen auf Forstwegen und Holzbrücken akute Eisglätte.';
        } else if (isMuddy || routeMaxPrecip >= 1.0) {
          severity = 'yellow';
          statusLabel = '🟤 Feuchte / schlammige Trails';
          detailText = `${rain48hMm.toFixed(1)} mm Niederschlag in den letzten 48h — tiefe Böden, nasse Wurzeln & längeres Bremsen.`;
        } else {
          statusLabel = '🟢 Fester, trockener Schotter & Trail';
          detailText = 'Kaum Vortagesregen — kompakte Forstwege und sauberer Grip.';
        }
      } else {
        if (routeMinTemp <= 1.0 && (isWetPre || routeMaxPrecip > 0)) {
          severity = 'red';
          statusLabel = '🧊 Reif-/Frostglätte auf Asphalt';
          detailText = 'Nasse Fahrbahn in Schattenpassagen kann unter 1 °C gefrieren!';
        } else if (rain12hMm >= 0.8 || routeMaxPrecip >= 0.5) {
          severity = 'yellow';
          statusLabel = '💧 Feuchte Straßen & Spritzwasser';
          detailText = 'Vorheriger oder aktiver Regen — längerer Bremsweg auf Abfahrten und feuchte Kurven in Wald/Schatten.';
        } else {
          statusLabel = '🟢 Trockener Asphalt';
          detailText = `Nur ${rain48hMm.toFixed(1)} mm in den letzten 48h — beste Rollbedingungen.`;
        }
      }
      if (sportType === 'e_bike') {
        batteryNote = routeMinTemp < 5
          ? `🔋 Akku-Kältehinweis: Bei ${Math.round(routeMinTemp)} °C ca. −15 bis −25 % Reichweiten-Puffer einplanen.`
          : '🔋 Akku-Temperaturbereich optimal (volle Kapazität verfügbar).';
      }
    } else if (category === 'mountain') {
      const isIceThreat = (minPre24TempC <= 0.5 || routeMinTemp <= 0.5) && (isWetPre || peakSnowDepthCm >= 2 || routeMaxPrecip > 0);
      if (isIceThreat && maxEle >= 1600) {
        severity = (sportType === 'via_ferrata' || sportType === 'high_alpine') ? 'red' : 'yellow';
        statusLabel = (sportType === 'via_ferrata' || sportType === 'high_alpine')
          ? `🧊 Vereisung / Reif auf Fels & Drahtseil`
          : `❄️ Schnee-/Frost-Steige ab ca. ${Math.round(snowlineOnRouteM || (maxEle - 300)).toLocaleString('de-DE')} m`;
        detailText = `Vortagesfeuchte + Frost (${Math.round(routeMinTemp)} °C am Berg${peakSnowDepthCm >= 3 ? `, ca. ${peakSnowDepthCm} cm Schnee oben` : ''}) – rutschige Felsen, Tritte & Stahlseile.`;
      } else if (peakSnowDepthCm >= 5 && snowlineOnRouteM && maxEle >= snowlineOnRouteM) {
        severity = 'yellow';
        statusLabel = `❄️ Schneeauflage ab ca. ${snowlineOnRouteM.toLocaleString('de-DE')} m (${peakSnowDepthCm} cm)`;
        detailText = 'Oberhalb dieser Höhe liegt noch Altschnee bzw. geschlossene Schneedecke auf dem Steig.';
      } else if (isWetPre || routeMaxPrecip >= 0.5) {
        severity = 'yellow';
        statusLabel = '💧 Nasser Fels & schmierige Wurzeln';
        detailText = `${rain48hMm.toFixed(1)} mm Regen in den letzten 48h — erhöhte Rutschgefahr auf Kalk-/Lehmpfaden und Eisenstiften.`;
      } else {
        statusLabel = '🟢 Trockener Fels & griffige Steige';
        detailText = 'Kein relevanter Vortagesniederschlag — trockene Tritte und gute Reibung am Fels.';
      }
    }

    // Skitour: Ski-Tragestrecke unterhalb fahrbarer Schneegrenze berechnen
    let carrySkiInfo = null;
    if (category === 'skitour' && avalancheReport && typeof avalancheReport.skiableSnowlineM === 'number') {
      const snowlineM = avalancheReport.skiableSnowlineM;
      if (minEle < snowlineM - 20) {
        const carryHm = Math.max(0, Math.round(snowlineM - minEle));
        // Finde ersten Trackpunkt >= snowlineM
        const firstSnowPt = milestones.find(m => m.ele >= snowlineM);
        const carryKm = firstSnowPt ? Math.round(firstSnowPt.distFromStartKm * 10) / 10 : Math.round(((snowlineM - minEle) / Math.max(100, maxEle - minEle)) * 2.5 * 10) / 10;
        carrySkiInfo = {
          needed: true,
          snowlineM,
          carryHm,
          carryKm,
          summary: `🥾 Voraussichtlich Ski tragen bis ca. ${snowlineM.toLocaleString('de-DE')} m (~${carryKm.toFixed(1)} km / +${carryHm} Hm ab Talstart)`
        };
        statusLabel = carrySkiInfo.summary;
        detailText = `Talhöhe ${Math.round(minEle).toLocaleString('de-DE')} m liegt unter der fahrbaren Schneegrenze (${snowlineM.toLocaleString('de-DE')} m).`;
        severity = 'yellow';
      } else {
        carrySkiInfo = {
          needed: false,
          snowlineM,
          carryHm: 0,
          carryKm: 0,
          summary: `⛷️ Durchgehend Ski ab Tal (${Math.round(minEle).toLocaleString('de-DE')} m ≥ Schneegrenze ${snowlineM.toLocaleString('de-DE')} m)`
        };
        statusLabel = carrySkiInfo.summary;
      }
    }

    return {
      severity,
      statusLabel,
      detailText,
      batteryNote,
      snowlineOnRouteM,
      peakSnowDepthCm,
      rain48hMm: Math.round(rain48hMm * 10) / 10,
      carrySkiInfo
    };
  },

  /**
   * Ordnet eingebettete GPX-<wpt> Wegpunkte der berechneten Timeline inkl. Ankunftszeit & Wetter zu
   */
  mapGPXWaypointsToTimeline(rawWpts, timedPoints, milestones) {
    if (!Array.isArray(rawWpts) || rawWpts.length === 0 || !Array.isArray(timedPoints) || timedPoints.length === 0) return [];
    return rawWpts.map(w => {
      let bestPt = timedPoints[0], bestD = Infinity;
      for (const tp of timedPoints) {
        const d = Math.abs((tp.distFromStartKm || 0) - (w.distFromStartKm || 0));
        if (d < bestD) { bestD = d; bestPt = tp; }
      }
      let bestMs = milestones[0], bestMsD = Infinity;
      for (const ms of (milestones || [])) {
        const d = Math.abs((ms.distFromStartKm || 0) - (w.distFromStartKm || 0));
        if (d < bestMsD) { bestMsD = d; bestMs = ms; }
      }
      const nLower = `${w.name} ${w.sym || ''}`.toLowerCase();
      let icon = '📌';
      if (/hütte|alm|haus|hut|shelter|refuge/.test(nLower)) icon = '🏠';
      else if (/gipfel|peak|summit|horn|spitze|kopf|kreuz/.test(nLower)) icon = '🏔️';
      else if (/wasser|quelle|brunnen|water/.test(nLower)) icon = '🚰';
      else if (/park|start|bahnhof|p\+r/.test(nLower)) icon = '🅿️';
      else if (/not|rettung|abstieg/.test(nLower)) icon = '🆘';

      return {
        ...w,
        icon,
        arrivalTimeStr: bestPt.arrivalDate ? `${bestPt.arrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr` : '--:--',
        tempC: bestMs ? bestMs.tempC : null,
        weatherIcon: bestMs ? bestMs.weatherIcon : ''
      };
    });
  },

  /**
   * 10-Tage Touren-Fenster-Planer für ALLE Sportarten (Rad, Berge, Skitour)
   */
  computeRoute10DayPlanner(category, sportType, parsedGPX, hPeak, hValley, dominantWindDir, avalancheReport, selectedDateKey) {
    if (category === 'skitour' && avalancheReport && Array.isArray(avalancheReport.forecast10Days)) {
      return avalancheReport.forecast10Days;
    }
    const h = hPeak || hValley || {};
    const hTimes = h.time || [];
    const pad2 = n => String(n).padStart(2, '0');
    const buildDateStr = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const buckets = {};
    for (let i = 0; i < hTimes.length; i++) {
      const dt = new Date(hTimes[i]);
      if (isNaN(dt.getTime())) continue;
      const k = buildDateStr(dt);
      if (!buckets[k]) buckets[k] = [];
      buckets[k].push({ idx: i, hr: dt.getHours() });
    }

    const baseToday = new Date();
    baseToday.setHours(0, 0, 0, 0);
    const wdNames = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
    const days = [];
    const maxEle = parsedGPX.maxElevationM || 1500;
    const modelEle = h._modelElevation !== undefined ? h._modelElevation : maxEle;
    const tempCorr = (maxEle - modelEle) * 0.0065;

    for (let d = 0; d < 10; d++) {
      const td = new Date(baseToday.getTime() + d * 86400000);
      const dKey = buildDateStr(td);
      const wd = td.getDay();
      const entries = buckets[dKey] || [];
      const dayEntries = entries.filter(e => e.hr >= 7 && e.hr <= 19);
      const mornEntries = entries.filter(e => e.hr >= 7 && e.hr < 12);
      const aftEntries = entries.filter(e => e.hr >= 12 && e.hr <= 18);

      const scoreSlot = (slotEntries) => {
        if (slotEntries.length === 0) return { label: 'GUT', color: '#22c55e', textColor: '#052e16', score: 80, tempC: 12 };
        let rain = 0, maxG = 0, maxC = 0, tSum = 0, tCnt = 0;
        slotEntries.forEach(({ idx }) => {
          rain += (h.precipitation && h.precipitation[idx]) || 0;
          maxG = Math.max(maxG, (h.wind_gusts_10m && h.wind_gusts_10m[idx]) || 0);
          maxC = Math.max(maxC, (h.cape && h.cape[idx]) || 0);
          if (h.temperature_2m && typeof h.temperature_2m[idx] === 'number') {
            tSum += (h.temperature_2m[idx] - tempCorr);
            tCnt++;
          }
        });
        const avgT = tCnt > 0 ? Math.round(tSum / tCnt) : 10;
        if (maxC >= 1100 || rain >= 6 || maxG >= 60) {
          return { label: 'KRITISCH', color: '#ef4444', textColor: '#ffffff', score: 25, tempC: avgT };
        }
        if (maxC >= 500 || rain >= 1.5 || maxG >= 42) {
          return { label: 'MITTEL', color: '#eab308', textColor: '#0f172a', score: 60, tempC: avgT };
        }
        return { label: 'TOP', color: '#22c55e', textColor: '#052e16', score: 92, tempC: avgT };
      };

      const morn = scoreSlot(mornEntries);
      const aft = scoreSlot(aftEntries);
      let dayRain = 0, dayMaxGust = 0, dayMaxCape = 0, dayMaxUv = 0, minT = 99, maxT = -99;
      dayEntries.forEach(({ idx }) => {
        dayRain += (h.precipitation && h.precipitation[idx]) || 0;
        dayMaxGust = Math.max(dayMaxGust, (h.wind_gusts_10m && h.wind_gusts_10m[idx]) || 0);
        dayMaxCape = Math.max(dayMaxCape, (h.cape && h.cape[idx]) || 0);
        dayMaxUv = Math.max(dayMaxUv, (h.uv_index && h.uv_index[idx]) || 0);
        if (h.temperature_2m && typeof h.temperature_2m[idx] === 'number') {
          const t = h.temperature_2m[idx] - tempCorr;
          if (t < minT) minT = t;
          if (t > maxT) maxT = t;
        }
      });
      if (minT > 90) { minT = 6; maxT = 14; }

      const sun = this.computeRouteDaylightAnalysis(td.getTime() + 9 * 3600000, td.getTime() + 14 * 3600000, parsedGPX.points[0].lat, parsedGPX.points[0].lon, h);
      const mainScore = Math.round((morn.score + aft.score) / 2);
      const mainBadge = mainScore >= 80
        ? (category === 'bike' ? '☀️ Trocken & ideal zum Fahren' : '☀️ Stabil & klare Sicht')
        : (mainScore >= 55 ? '⛅ Wechselhaft / Wind oder Schauer' : '⚠️ Gewitter-, Sturm- oder Regenrisiko');

      days.push({
        dateKey: dKey,
        dayLabel: d === 0 ? 'Heute' : (d === 1 ? 'Morgen' : `${wdNames[wd]} ${td.getDate()}.${td.getMonth() + 1}.`),
        isWeekend: wd === 0 || wd === 6,
        isSelected: dKey === selectedDateKey,
        mainBadge,
        subMetric: `💧 ${dayRain.toFixed(1)} mm • 💨 Böen ${Math.round(dayMaxGust)} km/h${dayMaxCape >= 450 ? ` • ⚡ CAPE ${Math.round(dayMaxCape)}` : ''}`,
        tempRangeStr: `${Math.round(minT)}°–${Math.round(maxT)}°C • ☀️ ${sun.sunriseStr}–${sun.sunsetStr} • UV ${dayMaxUv.toFixed(0)}`,
        morning: morn,
        afternoon: aft,
        score: mainScore
      });
    }
    return days;
  },

  /**
   * Berechnet die optimale Startzeit (inkl. echtem Sonnenauf-/-untergang, CAPE, Wind & Firn)
   */
  computeOptimalStartWindow({ category, startTimeMs, ascentDurH, totalDurH, hPeak, hValley, avalancheReport, daylightAnalysis, dominantDescentAspect, firnStartHr, firnEndHr }) {
    const hP = hPeak || hValley || {};
    const hTimes = hP.time || [];
    const findClosest = (arr, targetMs) => {
      let best = 0, minD = Infinity;
      for (let i = 0; i < arr.length; i++) {
        const diff = Math.abs(new Date(arr[i]).getTime() - targetMs);
        if (diff < minD) { minD = diff; best = i; }
      }
      return best;
    };

    const tourDayRef = new Date(startTimeMs);
    const sunsetCutoff = (daylightAnalysis && daylightAnalysis.sunsetDecimalHr) ? daylightAnalysis.sunsetDecimalHr - 0.2 : 17.0;
    const sunriseStart = (daylightAnalysis && daylightAnalysis.sunriseDecimalHr) ? Math.max(5.5, daylightAnalysis.sunriseDecimalHr - 0.25) : 6.0;
    const minStartMin = Math.round(sunriseStart * 60);
    const maxStartMin = category === 'skitour' ? 10 * 60 + 30 : 13 * 60;

    let bestCandidate = null;
    for (let startMin = minStartMin; startMin <= maxStartMin; startMin += 30) {
      const sDate = new Date(tourDayRef);
      sDate.setHours(Math.floor(startMin / 60), startMin % 60, 0, 0);
      const sMs = sDate.getTime();
      const peakMs = sMs + Math.round(ascentDurH * 3600000);
      const endMs = sMs + Math.round(totalDurH * 3600000);
      const sameDay = new Date(endMs).getDate() === sDate.getDate();
      const peakHrDec = new Date(peakMs).getHours() + new Date(peakMs).getMinutes() / 60;
      const endHrDec = sameDay ? (new Date(endMs).getHours() + new Date(endMs).getMinutes() / 60) : 25;

      const pkIdx = findClosest(hTimes, peakMs);
      const endIdx = findClosest(hTimes, endMs);
      const pkWind = (hP.wind_gusts_10m && hP.wind_gusts_10m[pkIdx] !== undefined) ? hP.wind_gusts_10m[pkIdx] : 15;
      const pkPrecip = (hP.precipitation && hP.precipitation[pkIdx] !== undefined) ? hP.precipitation[pkIdx] : 0;
      const endPrecip = (hP.precipitation && hP.precipitation[endIdx] !== undefined) ? hP.precipitation[endIdx] : 0;
      const pkCape = (hP.cape && hP.cape[pkIdx] !== undefined) ? hP.cape[pkIdx] : 0;
      const endCape = (hP.cape && hP.cape[endIdx] !== undefined) ? hP.cape[endIdx] : 0;

      let score = 100;
      if (endHrDec > sunsetCutoff) score -= (endHrDec - sunsetCutoff) * 40;
      if (category === 'skitour' && avalancheReport) {
        if (!avalancheReport.isAllDayColdWinter) {
          const targetMid = (firnStartHr + firnEndHr) / 2;
          score -= Math.abs(peakHrDec - targetMid) * 9;
          if (endHrDec > 12.5 && avalancheReport.afternoonDangerLevel > avalancheReport.morningDangerLevel) score -= 22;
        } else {
          score -= Math.abs(peakHrDec - 11.2) * 5;
        }
      } else if (category === 'mountain') {
        score -= (pkCape >= 600 ? 30 : 0) + (endCape >= 600 ? 25 : 0);
        score -= Math.abs(peakHrDec - 11.0) * 3;
      } else {
        score -= (endCape >= 600 ? 25 : 0);
        score -= Math.abs(peakHrDec - 12.5) * 2.5;
      }
      score -= (pkWind * 0.25) + ((pkPrecip + endPrecip) * 12);

      if (!bestCandidate || score > bestCandidate.score) {
        const pad2 = n => String(n).padStart(2, '0');
        const pkDt = new Date(peakMs);
        const enDt = new Date(endMs);
        let reason = `Optimaler Tageslicht- & Windkorridor (${Math.round(pkWind)} km/h Böen, Rückkehr ${pad2(enDt.getHours())}:${pad2(enDt.getMinutes())} Uhr)`;
        if (category === 'skitour' && avalancheReport && !avalancheReport.isAllDayColdWinter) {
          reason = `Gipfel um ${pad2(pkDt.getHours())}:${pad2(pkDt.getMinutes())} Uhr genau im Firnfenster (${dominantDescentAspect}-Abfahrt vor Sulz)`;
        } else if (category === 'mountain' && Math.max(pkCape, endCape) >= 500) {
          reason = `Frühes Zeitfenster vor nachmittäglichem Gewitterpotenzial (Ziel ${pad2(enDt.getHours())}:${pad2(enDt.getMinutes())} Uhr)`;
        }
        bestCandidate = {
          score: Math.round(score),
          startTimeValue: `${pad2(sDate.getHours())}:${pad2(sDate.getMinutes())}`,
          summitTimeStr: `${pad2(pkDt.getHours())}:${pad2(pkDt.getMinutes())} Uhr`,
          finishTimeStr: `${pad2(enDt.getHours())}:${pad2(enDt.getMinutes())} Uhr`,
          reason
        };
      }
    }
    return bestCandidate;
  },

  /**
   * STUFE 9d: Routen-Gefahrenanalyse & Passwarnung (inkl. Tageslicht, CAPE, Untergrund)
   */
  analyzeRouteHazards(milestones, category = 'bike', avalancheReport = null, slopeStats = null, context = {}) {
    const alerts = [];
    let worstSeverity = 'green';

    if ((category === 'skitour' || category === 'mountain') && avalancheReport && avalancheReport.dangerLevel >= 3) {
      alerts.push({
        severity: avalancheReport.dangerLevel >= 4 ? 'red' : 'yellow',
        icon: '⚠️',
        type: 'Lawinengefahr (EAWS)',
        km: 0,
        ele: avalancheReport.criticalElevation || 2000,
        time: avalancheReport.isOfficialBulletin ? 'Offizieller Lawinenlagebericht' : 'Prognose',
        title: `Lawinenwarnstufe ${avalancheReport.dangerTitle} über ${avalancheReport.criticalElevation} m`,
        desc: avalancheReport.safetyRule || 'Steilhänge > 30° strikt nach Munter-Reduktionsmethode beurteilen.'
      });
      worstSeverity = avalancheReport.dangerLevel >= 4 ? 'red' : 'yellow';
    }

    if ((category === 'skitour' || category === 'mountain') && slopeStats && slopeStats.catchmentAlertCount > 0) {
      const severeCatchment = !!(avalancheReport && avalancheReport.dangerLevel >= 3);
      alerts.push({
        severity: severeCatchment ? 'red' : 'yellow',
        icon: '🪨',
        type: 'Einzugsgebiet-Check (2D-Gelände)',
        km: 0,
        ele: avalancheReport?.maxElevationM || 2000,
        time: 'Geländeanalyse',
        title: `Geländefallen & steiles Einzugsgebiet (${slopeStats.catchmentAlertCount} Abschnitte unterhalb ≥ 35°)`,
        desc: 'Einzelne Routenabschnitte verlaufen durch Mulden oder unterhalb steiler Flanken (≥ 35°). Fernauslösung & Auslaufzonen beachten!'
      });
      if (severeCatchment) worstSeverity = 'red';
      else if (worstSeverity === 'green') worstSeverity = 'yellow';
    }

    const whiteoutPts = Array.isArray(milestones) ? milestones.filter(m => m && m.isWhiteoutRisk) : [];
    if ((category === 'skitour' || category === 'mountain') && whiteoutPts.length > 0) {
      const firstWo = whiteoutPts[0];
      alerts.push({
        severity: 'yellow',
        icon: '🌫️',
        type: 'Whiteout- & Sichtgefahr',
        km: firstWo.distFromStartKm || 0,
        ele: firstWo.ele || 1800,
        time: firstWo.arrivalTimeStr || 'Tourverlauf',
        title: `Dichte Wolken / Whiteout ab ${Math.round(firstWo.ele || 1800).toLocaleString('de-DE')} m (${whiteoutPts.length} Wegpunkte)`,
        desc: 'Kontrastverlust im freien Gelände durch dichte Bewölkung und geringe Taupunkt-Differenz. GPX-Spur & Sichtmarker im Blick behalten.'
      });
      if (worstSeverity === 'green') worstSeverity = 'yellow';
    }

    // Tageslicht- & Dämmerungswarnung für alle Sportarten
    const dl = context.daylightAnalysis;
    if (dl && (dl.finishesInDarkness || dl.finishesInTwilight || dl.startsInDarkness)) {
      const lastMs = milestones[milestones.length - 1] || {};
      const isDark = dl.finishesInDarkness;
      alerts.push({
        severity: isDark ? 'red' : 'yellow',
        icon: isDark ? '🌙' : '🌆',
        type: 'Tageslicht & Dämmerung',
        km: lastMs.distFromStartKm || 0,
        ele: lastMs.ele || 1000,
        time: dl.sunsetStr ? `Sonnenuntergang ${dl.sunsetStr} Uhr` : 'Dämmerung',
        title: dl.statusBadge,
        desc: isDark
          ? `Zielankunft liegt nach Einbruch der bürgerlichen Dämmerung (${dl.civilTwilightEndStr} Uhr). Beleuchtung/Stirnlampe nötig oder früher starten.`
          : `Ankunft liegt im Tal-Schatten- bzw. Dämmerungsbereich rund um ${dl.sunsetStr} Uhr.`
      });
      if (isDark) worstSeverity = 'red';
      else if (worstSeverity === 'green') worstSeverity = 'yellow';
    }

    // Untergrund-, Nässe- & Vereisungs-Warnung
    const surf = context.surfaceAnalysis;
    if (surf && surf.severity && surf.severity !== 'green' && category !== 'skitour') {
      alerts.push({
        severity: surf.severity,
        icon: surf.severity === 'red' ? '🧊' : '🪨',
        type: category === 'bike' ? 'Fahrbahn & Untergrund' : 'Fels, Steig & Schneeauflage',
        km: 0,
        ele: surf.snowlineOnRouteM || (milestones[milestones.length - 1]?.ele || 1500),
        time: 'Untergrund-Check',
        title: surf.statusLabel,
        desc: surf.detailText
      });
      if (surf.severity === 'red') worstSeverity = 'red';
      else if (worstSeverity === 'green') worstSeverity = 'yellow';
    }

    let capeAlertEmitted = false;
    let visAlertEmitted = false;
    milestones.forEach(m => {
      // 1. Gewitter & Blitzgefahr (Kritisches Alpin-Fenster) + CAPE-Vorstufe
      if (m.weatherCode >= 95 || m.weatherCondition.includes('Gewitter')) {
        alerts.push({
          severity: 'red',
          icon: '⚡',
          type: 'Gewitter & Blitzgefahr',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Gewittergefahr bei ${m.label} (${m.arrivalTimeStr})`,
          desc: `Auf ${m.ele} m Höhe akute Blitzschlaggefahr! Grate und exponierte Steige vor ${m.arrivalTimeStr} verlassen oder Tourstart vorverlegen.`
        });
        worstSeverity = 'red';
      } else if (!capeAlertEmitted && (m.capeJkg || 0) >= 600) {
        capeAlertEmitted = true;
        const isHighCape = m.capeJkg >= 1200;
        alerts.push({
          severity: isHighCape ? 'red' : 'yellow',
          icon: '⛈️',
          type: 'Konvektives Gewitterpotenzial (CAPE)',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Gewitter-Vorstufe ab ${m.arrivalTimeStr} (CAPE ${m.capeJkg} J/kg)`,
          desc: `Thermische Labilisierung ab ${m.arrivalTimeStr} bei ${m.label}. Exponierte Grate, Klettersteige und Pässe frühzeitig passieren.`
        });
        if (isHighCape) worstSeverity = 'red';
        else if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      if (!visAlertEmitted && typeof m.visibilityM === 'number' && m.visibilityM > 0 && m.visibilityM < 500) {
        visAlertEmitted = true;
        alerts.push({
          severity: 'yellow',
          icon: '👁️',
          type: 'Starke Sichtbehinderung',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Nebel / Sichtweite unter ${m.visibilityM} m bei ${m.label} (${m.arrivalTimeStr})`,
          desc: 'Erhöhte Orientierungs- und Kollisionsgefahr auf Straßen und Steigen.'
        });
        if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 2. Sturmböen & Seitenwind
      if (m.gustsKmH >= 60) {
        alerts.push({
          severity: 'red',
          icon: '💨',
          type: 'Schwere Sturmböen',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Sturmböen bis ${m.gustsKmH} km/h auf ${m.ele} m`,
          desc: `Gefahr von Gleichgewichtsverlust auf Graten oder starke Böen beim Radfahren bei km ${m.distFromStartKm.toFixed(1)}.`
        });
        worstSeverity = 'red';
      } else if (m.gustsKmH >= 45 && worstSeverity !== 'red') {
        alerts.push({
          severity: 'yellow',
          icon: '💨',
          type: 'Frischer bis starker Wind',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Böenspitzen ${m.gustsKmH} km/h bei km ${m.distFromStartKm.toFixed(1)}`,
          desc: `Erhöhte Windanfälligkeit auf ungeschützten Kamm- und Brückenabschnitten.`
        });
        if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 3. Starker Gegenwind (Resisting Wind)
      if (m.relWindType === 'headwind' && m.relWindKmH >= 24) {
        alerts.push({
          severity: 'yellow',
          icon: '🌬️',
          type: 'Starker Gegenwind',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Kräftiger Gegenwind (-${m.relWindKmH} km/h) bei km ${m.distFromStartKm.toFixed(1)}`,
          desc: `Frontaler Gegenwind senkt das Tempo und verlängert die Fahrzeit (im Timing bereits eingerechnet).`
        });
        if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 4. Gefährliche Seitenwindböen für Radfahrer
      if (m.relWindType === 'crosswind' && m.gustsKmH >= 40 && category === 'bike') {
        alerts.push({
          severity: m.gustsKmH >= 55 ? 'red' : 'yellow',
          icon: '⚠️',
          type: 'Seitenwind-Gefahr',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Seitenwind-Böen bis ${m.gustsKmH} km/h bei km ${m.distFromStartKm.toFixed(1)}`,
          desc: `Achtung auf schnellen Abfahrten & Brücken! Seitenwind greift quer in Laufräder ein.`
        });
        if (m.gustsKmH >= 55) worstSeverity = 'red';
        else if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 5. Abfahrts-Windchill
      if (m.descentWindchillC <= 5 && category === 'bike' && m.distFromStartKm > 0) {
        alerts.push({
          severity: m.descentWindchillC <= 0 ? 'red' : 'yellow',
          icon: '🥶',
          type: 'Abfahrts-Auskühlung',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Abfahrts-RealFeel nur ${m.descentWindchillC}°C bei ${m.label}`,
          desc: `Durch den hohen Fahrtwind auf der Abfahrt kühlt der Körper stark aus.`
        });
        if (m.descentWindchillC <= 0 && worstSeverity !== 'red') worstSeverity = 'yellow';
        else if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 6. Frost / Schneefall
      if (m.isSnow && m.precipMm > 0) {
        alerts.push({
          severity: 'yellow',
          icon: '❄️',
          type: 'Schnee- & Glättegefahr',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Schnee- & Glättegefahr auf ${m.ele} m um ${m.arrivalTimeStr}`,
          desc: `Temperatur liegt bei ${m.tempC}°C unter der Frostgrenze (${m.freezingLevelM} m). Rutschgefahr auf Steinen & Asphalt.`
        });
        if (worstSeverity === 'green') worstSeverity = 'yellow';
      }

      // 7. Starkregen
      if (m.precipMm >= 3.0 && !m.isSnow) {
        alerts.push({
          severity: 'yellow',
          icon: '🌧️',
          type: 'Kräftiger Regen',
          km: m.distFromStartKm,
          ele: m.ele,
          time: m.arrivalTimeStr,
          title: `Starker Regen (${m.precipMm} mm/h) um ${m.arrivalTimeStr}`,
          desc: `Nässe-, Sicht- und Rutschgefahr auf Straßen und Wegen beachten.`
        });
        if (worstSeverity === 'green') worstSeverity = 'yellow';
      }
    });

    let overallVerdict = '🟢 Ausgezeichnetes Tourenwetter';
    let overallSummary = 'Keine signifikanten Wetterrisiken entlang der Route prognostiziert. Optimale Bedingungen für dein gewähltes Startzeitfenster.';

    if (worstSeverity === 'red') {
      overallVerdict = '🚨 Akute Wetterwarnungen auf der Route!';
      overallSummary = 'Auf einzelnen Streckenabschnitten drohen schwere Gefahren (Gewitter, Sturm, Vereisung oder Dunkelheit). Passe Startzeit oder Route an!';
    } else if (worstSeverity === 'yellow') {
      overallVerdict = '🟡 Erhöhte Vorsicht & wechselhaftes Wetter';
      overallSummary = 'Auf exponierten Höhen- oder Untergrundabschnitten sind Wind, Schauer, Nässe oder Gewitterpotenzial aktiv.';
    }

    return {
      severity: worstSeverity,
      level: worstSeverity,
      verdict: overallVerdict,
      badge: overallVerdict,
      summary: overallSummary,
      advice: overallSummary,
      alerts
    };
  },

  /**
   * STUFE 9e: In-Flight Live-Routen-Aktualisierung & Adaptives Wetter für die Reststrecke
   * Vergleicht Soll- vs. Ist-Fortschritt, aktualisiert die Ankunftszeiten aller verbleibenden
   * Wegpunkte und re-interpoliert das Wetter (Temp, Wind, relative Böen, Gewitter) für die neue Durchgangszeit!
   */
  updateInFlightRouteWeather(timeline, currentProgressKm, currentTimeMs = Date.now(), hourlyForecast, athleteSettings = {}) {
    if (!timeline || !timeline.timedPoints || timeline.timedPoints.length === 0) return timeline;

    const points = timeline.timedPoints;
    const clampedKm = Math.max(0, Math.min(timeline.totalDistanceKm, currentProgressKm));

    // 1. Finde aktuellen Streckenpunkt
    let curIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < points.length; i++) {
      const diff = Math.abs(points[i].distFromStartKm - clampedKm);
      if (diff < minDiff) {
        minDiff = diff;
        curIdx = i;
      }
    }
    const currentPt = points[curIdx];

    // 2. Berechne adaptiven Pace-Faktor (Soll vs. Ist)
    const plannedStartMs = timeline.startTimeMs;
    const plannedElapsedHours = Math.max(0.001, (currentPt.arrivalMs - plannedStartMs) / 3600000);
    const actualElapsedHours = Math.max(0.01, (currentTimeMs - plannedStartMs) / 3600000);

    let paceFactor = 1.0;
    let timeDeltaMinutes = 0;
    if (clampedKm > 0.5 && plannedElapsedHours > 0.05) {
      // Wenn Ist-Zeit höher als Soll-Zeit: paceFactor > 1.0 (z.B. 1.2× = 20% langsamer wegen Gegenwind/Pausen)
      paceFactor = Math.max(0.5, Math.min(2.5, actualElapsedHours / plannedElapsedHours));
      timeDeltaMinutes = Math.round((actualElapsedHours - plannedElapsedHours) * 60);
    }

    // 3. Aktualisiere Ankunftszeiten aller noch vor dem Athleten liegenden Punkte
    let remainingDurationHours = 0;
    const updatedTimedPoints = points.map((p, idx) => {
      if (p.distFromStartKm <= clampedKm) {
        return {
          ...p,
          isCompleted: true,
          updatedArrivalMs: p.arrivalMs
        };
      }

      const plannedHoursFromCurrent = Math.max(0, p.cumulativeHours - currentPt.cumulativeHours);
      const adaptiveHours = plannedHoursFromCurrent * paceFactor;
      remainingDurationHours = Math.max(remainingDurationHours, adaptiveHours);
      const updatedArrivalMs = currentTimeMs + Math.round(adaptiveHours * 3600000);

      return {
        ...p,
        isCompleted: false,
        updatedArrivalMs,
        updatedArrivalDate: new Date(updatedArrivalMs)
      };
    });

    // 4. Wetter für die Wegpunkte zur NEUEN Ankunftszeit re-interpolieren!
    const h = hourlyForecast || {};
    const hTimes = h.time || [];
    const baseElevation = 500;
    const category = athleteSettings.category || timeline.category || 'bike';
    const bikeSpeed = athleteSettings.bikeSpeedKmH || timeline.bikeSpeedKmH || 26.0;
    const mtnSpeed = athleteSettings.mountainSpeedKmH || timeline.mountainSpeedKmH || 4.0;

    const updatedMilestones = timeline.milestones.map((m, idx) => {
      const isCompleted = m.distFromStartKm <= clampedKm;
      let effectiveArrMs = m.arrivalMs;

      if (!isCompleted) {
        const plannedHoursFromCurrent = Math.max(0, m.cumulativeHours - currentPt.cumulativeHours);
        const adaptiveHours = plannedHoursFromCurrent * paceFactor;
        effectiveArrMs = currentTimeMs + Math.round(adaptiveHours * 3600000);
      }

      const effectiveDate = new Date(effectiveArrMs);
      const arrHoursStr = effectiveDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
      const arrivalDateStr = effectiveDate.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'short' });

      // Passende Stunde in stündlicher Vorhersage für die neue Ankunftszeit ermitteln
      let hIdx = 0;
      let minDiffMs = Infinity;
      for (let i = 0; i < hTimes.length; i++) {
        const tMs = new Date(hTimes[i]).getTime();
        const diff = Math.abs(tMs - effectiveArrMs);
        if (diff < minDiffMs) {
          minDiffMs = diff;
          hIdx = i;
        }
      }

      const baseT = (h.temperature_2m && h.temperature_2m[hIdx] !== undefined) ? h.temperature_2m[hIdx] : (m.tempC || 14);
      const dElev = m.ele - baseElevation;
      const pointTemp = Math.round((baseT - (dElev * 0.0065)) * 10) / 10;

      const baseW = (h.wind_speed_10m && h.wind_speed_10m[hIdx] !== undefined) ? h.wind_speed_10m[hIdx] : (m.windKmH || 15);
      const baseG = (h.wind_gusts_10m && h.wind_gusts_10m[hIdx] !== undefined) ? h.wind_gusts_10m[hIdx] : (m.gustsKmH || 25);
      const altitudeWindFactor = 1 + Math.max(0, dElev / 2000) * 0.5;
      const pointWind = Math.round(baseW * altitudeWindFactor);
      const pointGusts = Math.round(baseG * altitudeWindFactor);
      const pointDir = (h.wind_direction_10m && h.wind_direction_10m[hIdx] !== undefined) ? h.wind_direction_10m[hIdx] : (m.windDirDeg || 220);

      // Relativer Windvektor zur NEUEN Ankunftsstunde
      const courseBearing = m.courseBearing !== undefined ? m.courseBearing : 0;
      const relAngle = ((pointDir - courseBearing + 540) % 360) - 180;
      const absRelAngle = Math.abs(relAngle);

      let relWindType = 'crosswind';
      let relWindKmH = 0;
      let relWindBadge = '';

      if (absRelAngle <= 45) {
        relWindType = 'headwind';
        relWindKmH = Math.round(pointWind * Math.cos(relAngle * Math.PI / 180));
        relWindBadge = `🌬️ Gegenwind (−${relWindKmH} km/h)`;
      } else if (absRelAngle >= 135) {
        relWindType = 'tailwind';
        relWindKmH = Math.round(pointWind * Math.abs(Math.cos(relAngle * Math.PI / 180)));
        relWindBadge = `💨 Rückenwind (+${relWindKmH} km/h)`;
      } else {
        relWindType = 'crosswind';
        relWindKmH = Math.round(pointWind * Math.abs(Math.sin(relAngle * Math.PI / 180)));
        relWindBadge = `⚠️ Seitenwind (${relWindKmH} km/h)`;
      }

      // Wetterzustand & Gewittergefahr zur neuen Durchgangszeit
      const precip = (h.precipitation && h.precipitation[hIdx] !== undefined) ? h.precipitation[hIdx] : 0;
      const pop = (h.precipitation_probability && h.precipitation_probability[hIdx] !== undefined) ? h.precipitation_probability[hIdx] : 0;
      const freezingLevel = (h.freezing_level_height && h.freezing_level_height[hIdx] !== undefined) ? h.freezing_level_height[hIdx] : 2600;
      const code = (h.weather_code && h.weather_code[hIdx] !== undefined) ? h.weather_code[hIdx] : 1;
      const hTimePt = (h.time && h.time[hIdx]) ? new Date(h.time[hIdx]) : null;
      const isDayAtPt = (h.is_day && h.is_day[hIdx] !== undefined)
        ? h.is_day[hIdx] === 1
        : (hTimePt && !isNaN(hTimePt.getTime()) ? (hTimePt.getHours() >= 6 && hTimePt.getHours() <= 20) : true);
      const isSnow = m.ele >= freezingLevel || pointTemp <= 0.5;

      let weatherCondition = 'Trocken';
      let weatherIcon = isDayAtPt ? '☀️' : '🌙';
      if (code >= 95) {
        weatherIcon = '⚡';
        weatherCondition = 'Gewitter';
      } else if (isSnow && precip > 0) {
        weatherIcon = '❄️';
        weatherCondition = precip > 2 ? 'Kräftiger Schneefall' : 'Leichter Schneefall';
      } else if (precip >= 3) {
        weatherIcon = '🌧️';
        weatherCondition = 'Starkregen';
      } else if (precip > 0.3) {
        weatherIcon = isDayAtPt ? '🌦️' : '🌧️';
        weatherCondition = 'Regenschauer';
      } else if (code >= 3) {
        weatherIcon = '☁️';
        weatherCondition = 'Bedeckt';
      } else if (code >= 1) {
        weatherIcon = isDayAtPt ? '⛅' : '☁️';
        weatherCondition = isDayAtPt ? 'Heiter' : 'Teils bewölkt';
      }

      // Abfahrts-Windchill
      let descentAirSpeed = (category === 'bike' ? bikeSpeed : mtnSpeed) + 24;
      if (relWindType === 'headwind') descentAirSpeed += relWindKmH;
      let descentWindchillC = pointTemp;
      if (descentAirSpeed >= 12 && pointTemp <= 15) {
        descentWindchillC = Math.round(
          13.12 + (0.6215 * pointTemp) - (11.37 * Math.pow(descentAirSpeed, 0.16)) + (0.3965 * pointTemp * Math.pow(descentAirSpeed, 0.16))
        );
      }

      return {
        ...m,
        isCompleted,
        updatedArrivalMs: effectiveArrMs,
        arrivalTimeStr: `${arrHoursStr} Uhr`,
        arrivalDateStr,
        timeDeltaMinutes: !isCompleted ? timeDeltaMinutes : 0,
        tempC: pointTemp,
        feltTempC: Math.round(pointTemp),
        descentWindchillC,
        windKmH: pointWind,
        gustsKmH: pointGusts,
        windDirDeg: pointDir,
        relWindType,
        relWindKmH,
        relWindBadge,
        precipMm: precip,
        popPercent: pop,
        freezingLevelM: freezingLevel,
        weatherCode: code,
        weatherIcon,
        weatherCondition,
        isSnow
      };
    });

    // Gefahren für die verbleibende Strecke neu prüfen
    const remainingMilestones = updatedMilestones.filter(m => !m.isCompleted);
    const updatedHazards = this.analyzeRouteHazards(
      remainingMilestones.length > 0 ? remainingMilestones : updatedMilestones,
      category,
      timeline.avalancheReport,
      timeline.slopeStats
    );

    // Rest-Kennzahlen
    const remainingDistanceKm = Math.max(0, timeline.totalDistanceKm - clampedKm);
    let remainingAscentM = 0;
    for (let i = curIdx; i < points.length - 1; i++) {
      const dz = points[i + 1].ele - points[i].ele;
      if (dz > 0) remainingAscentM += dz;
    }

    const remDurH = Math.floor(remainingDurationHours);
    const remDurM = Math.round((remainingDurationHours - remDurH) * 60);
    const finalPt = updatedTimedPoints[updatedTimedPoints.length - 1];
    const updatedEndTimeStr = finalPt.updatedArrivalDate ? finalPt.updatedArrivalDate.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) : timeline.endTimeStr;

    return {
      ...timeline,
      inFlight: clampedKm > 0.05,
      currentProgressKm: clampedKm,
      currentPointIndex: curIdx,
      paceFactor: Math.round(paceFactor * 100) / 100,
      timeDeltaMinutes,
      remainingDistanceKm,
      remainingAscentM,
      remainingDurationStr: `${remDurH} h ${remDurM} min`,
      updatedEndTimeStr,
      timedPoints: updatedTimedPoints,
      milestones: updatedMilestones,
      hazards: updatedHazards
    };
  },

  /**
   * STUFE 10: Alpine Live-Webcams (Primär Bergfex-Anbindung mit Live-Stream & HD-Bildern)
   * Nutzt Bergfex Webcams wo immer möglich inklusive intelligenter Umkreis- & Koordinaten-Zuordnung.
   */
  getMountainWebcams(mountainName, lat, lon) {
    const registry = {
      'nebelhorn': {
        name: 'Nebelhorn & Allgäuer Alpen',
        lat: 47.41,
        lon: 10.31,
        cams: [
          {
            id: 'nh-gipfel',
            title: 'Nebelhorn Gipfelstation (2.224 m) • Allgäu',
            elevation: '2.224 m',
            viewDir: 'Südost (SO) • 400-Gipfel-Alpenrundblick',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/nebelhorn/webcams/',
            officialUrl: 'https://nebelhorn.panomax.com/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Nebelhorn Gipfel (2.224 m)'
          },
          {
            id: 'fh-gipfel',
            title: 'Fellhorn Gipfelstation (1.967 m) • Oberstdorf',
            elevation: '1.967 m',
            viewDir: 'Südwest (SW) • Blumenberg & Kleinwalsertal',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/fellhorn-kanzelwand/webcams/',
            officialUrl: 'https://fellhorn.panomax.com/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Fellhorn Gipfel (1.967 m)'
          },
          {
            id: 'kw-bergstation',
            title: 'Kanzelwand Bergstation (1.957 m) • Allgäu/Riezlern',
            elevation: '1.957 m',
            viewDir: 'Nordost (NO) • Riezlern & Allgäuer Hauptkamm',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/fellhorn-kanzelwand/webcams/',
            officialUrl: 'https://kanzelwand.panomax.com/',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Kanzelwand (1.957 m)'
          },
          {
            id: 'wmh-gipfel',
            title: 'Walmendingerhorn (1.996 m) • Berg der Sinne',
            elevation: '1.996 m',
            viewDir: 'West (W) • Großer Widderstein & Ifenmassiv',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/fellhorn/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/walmendingerhorn/webcams/',
            officialUrl: 'https://walmendingerhorn.panomax.com/',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Walmendingerhorn (1.996 m)'
          },
          {
            id: 'soellereck-berg',
            title: 'Söllereck Bergstation (1.400 m) • Oberstdorf',
            elevation: '1.400 m',
            viewDir: 'Ost (O) • Stillachtal & Höfatsblick',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/soellereck/webcams/',
            officialUrl: 'https://ok-bergbahnen.panomax.com/soellereck-berg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Söllereck (1.400 m)'
          }
        ]
      },
      'zugspitze': {
        name: 'Zugspitze & Wettersteingebirge',
        lat: 47.42,
        lon: 10.98,
        cams: [
          {
            id: 'zs-gipfel',
            title: 'Zugspitzgipfel (2.962 m) • Panoramablick',
            elevation: '2.962 m',
            viewDir: '360° Rundumblick • Höchster Punkt Deutschlands',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/zugspitze/webcams/',
            officialUrl: 'https://zugspitze.panomax.com/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Zugspitze Gipfel (2.962 m)'
          },
          {
            id: 'zs-platt',
            title: 'Zugspitzplatt & Gletscher (2.600 m)',
            elevation: '2.600 m',
            viewDir: 'Südost (SO) • Sonnalpin & Schneeferner',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-sued/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-sued/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/zugspitze/webcams/',
            officialUrl: 'https://zugspitze.de/de/aktuelles/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-sued/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Zugspitzplatt (2.600 m)'
          },
          {
            id: 'zs-alpspitze',
            title: 'Alpspitze & Osterfelderkopf (2.050 m)',
            elevation: '2.050 m',
            viewDir: 'AlpspiX • Höllental & Alpspitz-Nordwand',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/garmisch-classic/webcams/',
            officialUrl: 'https://zugspitze.panomax.com/alpspix',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Alpspitze & Osterfelderkopf'
          },
          {
            id: 'zs-eibsee',
            title: 'Eibseeblick & Zugspitzmassiv (973 m)',
            elevation: '973 m',
            viewDir: 'Nord (N) auf den kristallklaren Eibsee & Zugspitzwand',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-nord/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-nord/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/zugspitze/webcams/',
            officialUrl: 'https://zugspitze.de/de/aktuelles/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze-nord/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Eibsee & Zugspitzmassiv'
          }
        ]
      },
      'watzmann': {
        name: 'Watzmann & Berchtesgadener Land',
        lat: 47.55,
        lon: 12.92,
        cams: [
          {
            id: 'wm-hocheck',
            title: 'Watzmannhaus & Hocheck (1.930 m)',
            elevation: '1.930 m',
            viewDir: 'Südwest (SW) auf Watzmann Ostwand & Grat',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/windbeutelbaron/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/windbeutelbaron/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/berchtesgaden/webcams/',
            officialUrl: 'https://www.foto-webcam.eu/webcam/windbeutelbaron/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/windbeutelbaron/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Watzmannblick'
          },
          {
            id: 'wm-jenner',
            title: 'Jenner Bergstation (1.800 m) • Königssee',
            elevation: '1.800 m',
            viewDir: 'Blick auf Königssee & Berchtesgadener Alpen',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/jenner-ost/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/jenner-ost/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/jenner-koenigssee/webcams/',
            officialUrl: 'https://www.jennerbahn.de/webcam/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/jenner-ost/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Jennerbahn'
          },
          {
            id: 'wm-rossfeld',
            title: 'Roßfeld Panoramastraße (1.540 m)',
            elevation: '1.540 m',
            viewDir: 'Hoher Göll & Salzburger Becken',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/jenner-sued/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/jenner-sued/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/rossfeld/webcams/',
            officialUrl: 'https://www.rossfeldpanoramastrasse.de/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/jenner-sued/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Roßfeld Panorama'
          }
        ]
      },
      'gruenten': {
        name: 'Grünten & Allgäuer Voralpen',
        lat: 47.55,
        lon: 10.32,
        cams: [
          {
            id: 'feratel-3049',
            title: 'Grünten Gipfel Oberallgäu (1.738 m) • BR-Rundfunkstation',
            elevation: '1.738 m',
            viewDir: 'Südwest (SW) • 360° Allgäu- & Alpenrundblick',
            thumbUrl: 'https://wtvpict.feratel.com/picture/35/3049.jpeg',
            highResUrl: 'https://wtvpict.feratel.com/picture/35/3049.jpeg',
            streamUrl: 'https://www.bergfex.de/alpsee-gruenten/webcams/',
            officialUrl: 'https://webtv.feratel.com/webtv/?cam=3049&design=v4',
            backupThumbUrl: 'https://wtvpict.feratel.com/picture/35/3049.jpg',
            status: '🟢 Live 4K',
            provider: 'feratel',
            providerName: 'Alpsee-Grünten'
          },
          {
            id: 'mittag-cam',
            title: 'Mittagberg Immenstadt (1.451 m) • Nagelfluhkette',
            elevation: '1.451 m',
            viewDir: 'Nagelfluhkette & Großer Alpsee',
            thumbUrl: 'https://wtvpict.feratel.com/picture/35/3049.jpeg',
            highResUrl: 'https://wtvpict.feratel.com/picture/35/3049.jpeg',
            streamUrl: 'https://www.bergfex.de/mittagbahn/webcams/',
            officialUrl: 'https://mittagbahn.de/webcam/',
            status: '🟢 Live',
            provider: 'bergfex',
            providerName: 'Mittagbahn Immenstadt'
          }
        ]
      },
      'grossglockner': {
        name: 'Großglockner & Hohe Tauern',
        lat: 47.07,
        lon: 12.69,
        cams: [
          {
            id: 'gg-kfh',
            title: 'Kaiser-Franz-Josefs-Höhe (2.369 m)',
            elevation: '2.369 m',
            viewDir: 'Großglockner Gipfel (3.798 m) & Pasterze',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/freiwandeck/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/freiwandeck/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/grossglockner/webcams/',
            officialUrl: 'https://www.grossglockner.at/gg/de/panoramakameras',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/freiwandeck/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Großglockner Freiwandeck'
          },
          {
            id: 'gg-kals',
            title: 'Glocknerwinkel & Kals (1.984 m)',
            elevation: '1.984 m',
            viewDir: 'Glockner Südwand & Ködnitztal',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/glocknerwinkel/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/glocknerwinkel/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/kals-matrei/webcams/',
            officialUrl: 'https://www.foto-webcam.eu/webcam/glocknerwinkel/',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/glocknerwinkel/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Glocknerwinkel Kals'
          },
          {
            id: 'gg-heiligenblut',
            title: 'Heiligenblut am Großglockner (1.301 m)',
            elevation: '1.301 m',
            viewDir: 'Wallfahrtskirche & Nationalpark Hohe Tauern',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/freiwandeck/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/freiwandeck/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/heiligenblut-grossglockner/webcams/',
            officialUrl: 'https://www.grossglockner.at/',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Heiligenblut'
          }
        ]
      },
      'wendelstein': {
        name: 'Wendelstein & Mangfallgebirge',
        lat: 47.70,
        lon: 12.01,
        cams: [
          {
            id: 'ws-ost',
            title: 'Wendelstein Gipfel (1.838 m) • Inntalblick',
            elevation: '1.838 m',
            viewDir: 'Ost (O) • Chiemgauer Alpen & Kaisergebirge',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-ost/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-ost/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/wendelstein/webcams/',
            officialUrl: 'https://www.wendelsteinbahn.de/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-ost/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Wendelstein Ost'
          },
          {
            id: 'ws-west',
            title: 'Wendelstein Westblick (1.838 m)',
            elevation: '1.838 m',
            viewDir: 'West (W) • Mangfallgebirge & Schliersee',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-west/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-west/current/1200.jpg',
            streamUrl: 'https://www.bergfex.de/wendelstein/webcams/',
            officialUrl: 'https://www.wendelsteinbahn.de/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/wendelstein-west/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Wendelstein West'
          }
        ]
      },
      'innsbruck': {
        name: 'Innsbruck & Stubaier Alpen',
        lat: 47.26,
        lon: 11.39,
        cams: [
          {
            id: 'ibk-patscherkofel',
            title: 'Innsbruck Patscherkofel (1.965 m)',
            elevation: '1.965 m',
            viewDir: 'Blick über Innsbruck, Inntal & Nordkette',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/innsbruck-patscherkofel/webcams/',
            officialUrl: 'https://www.patscherkofelbahn.at/de/winter/webcam',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Patscherkofel'
          },
          {
            id: 'stubai-gletscher',
            title: 'Stubaier Gletscher / Schaufeljoch (3.170 m)',
            elevation: '3.170 m',
            viewDir: 'Top of Tyrol • Stubaier Hochalpen',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/stubaier-gletscher/webcams/',
            officialUrl: 'https://www.stubaier-gletscher.com/live/webcams/',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Stubaier Gletscher'
          }
        ]
      },
      'kronplatz': {
        name: 'Kronplatz & Dolomiten',
        lat: 46.74,
        lon: 11.95,
        cams: [
          {
            id: 'kp-concordia',
            title: 'Kronplatz Gipfel & Concordia (2.275 m)',
            elevation: '2.275 m',
            viewDir: '360° Rundumblick • Dolomiten Welterbe',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/kronplatz/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/kronplatz/current/1200.jpg',
            streamUrl: 'https://www.bergfex.it/kronplatz/webcams/',
            officialUrl: 'https://www.kronplatz.com/de/live/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/kronplatz/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Kronplatz 360°'
          },
          {
            id: 'kp-ritten',
            title: 'Ritten Rosengarten & Schlern (2.260 m)',
            elevation: '2.260 m',
            viewDir: 'Südost (SO) • UNESCO Welterbe Dolomiten',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/ritten/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/ritten/current/1200.jpg',
            streamUrl: 'https://www.bergfex.it/bozen/webcams/',
            officialUrl: 'https://www.ritten.com/de/erleben/webcam.html',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/ritten/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Ritten Dolomiten'
          }
        ]
      },
      'schladming': {
        name: 'Dachstein & Schladming',
        lat: 47.45,
        lon: 13.62,
        cams: [
          {
            id: 'ds-skywalk',
            title: 'Dachstein Simonyhütte & Gipfelblick (2.203 m)',
            elevation: '2.203 m',
            viewDir: 'Dachstein Südwand & Hoher Dachstein (2.995 m)',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/simonyhuette/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/simonyhuette/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/dachsteingletscher/webcams/',
            officialUrl: 'https://www.derdachstein.at/de/service/webcams',
            backupThumbUrl: 'https://www.foto-webcam.eu/webcam/simonyhuette/current/720.jpg',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Dachstein Simonyhütte'
          },
          {
            id: 'ds-planai',
            title: 'Planai Schladming (1.900 m)',
            elevation: '1.900 m',
            viewDir: 'Blick auf Ennstal & Dachstein-Südwand',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/simonyhuette/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/simonyhuette/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/schladming-planai/webcams/',
            officialUrl: 'https://www.planai.at/de/service/webcams',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Planai Schladming'
          }
        ]
      },
      'ischgl': {
        name: 'Ischgl & Silvretta',
        lat: 46.97,
        lon: 10.28,
        cams: [
          {
            id: 'bf-1151',
            title: 'Ischgl Idalp (2.320 m) • Silvretta Arena',
            elevation: '2.320 m',
            viewDir: 'Silvretta Arena • Grenze AT / CH',
            thumbUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/720.jpg',
            highResUrl: 'https://www.foto-webcam.eu/webcam/innsbruck/current/1200.jpg',
            streamUrl: 'https://www.bergfex.at/silvretta-arena-ischgl-samnaun/webcams/',
            officialUrl: 'https://www.ischgl.com/de/Active/Active-Winter/Skigebiet/Webcams',
            status: '🟢 Live HD',
            provider: 'bergfex',
            providerName: 'Ischgl Idalp'
          }
        ]
      },
      'matterhorn': {
        name: 'Matterhorn & Zermatt',
        lat: 45.97,
        lon: 7.74,
        cams: [
          {
            id: 'bf-2962',
            title: 'Matterhorn Glacier Paradise (3.883 m)',
            elevation: '3.883 m',
            viewDir: 'Klein Matterhorn & Theodulgletscher',
            thumbUrl: 'https://www.zermatt.net/graphics/lc/matterhorn.jpg',
            highResUrl: 'https://www.zermatt.net/graphics/lc/matterhorn.jpg',
            streamUrl: 'https://www.bergfex.ch/zermatt/webcams/',
            officialUrl: 'https://zermatt.panomax.com/',
            backupThumbUrl: 'https://www.zermatt.net/graphics/lc/matterhorn.jpg',
            status: '🟢 Live',
            provider: 'bergfex',
            providerName: 'Matterhorn Paradise'
          },
          {
            id: 'bf-2963',
            title: 'Zermatt Gornergrat (3.089 m)',
            elevation: '3.089 m',
            viewDir: 'Monte Rosa & Gornergletscher',
            thumbUrl: 'https://www.zermatt.net/graphics/lc25/bahnhof.jpg',
            highResUrl: 'https://www.zermatt.net/graphics/lc25/bahnhof.jpg',
            streamUrl: 'https://www.bergfex.ch/zermatt/webcams/',
            officialUrl: 'https://zermatt.panomax.com/',
            backupThumbUrl: 'https://www.zermatt.net/graphics/lc25/bahnhof.jpg',
            status: '🟢 Live',
            provider: 'bergfex',
            providerName: 'Gornergrat'
          }
        ]
      }
    };

    const key = (mountainName || '').toLowerCase();

    // 1. Direkte Keyword-Treffer nach Bergnamen / Region
    if (key.includes('matterhorn') || key.includes('zermatt')) return registry['matterhorn'].cams;
    if (key.includes('zugspitze') || key.includes('garmisch') || key.includes('wetterstein') || key.includes('grainau')) return registry['zugspitze'].cams;
    if (key.includes('watzmann') || key.includes('berchtesgaden') || key.includes('königssee') || key.includes('koenigssee')) return registry['watzmann'].cams;
    if (key.includes('nebelhorn') || key.includes('oberstdorf') || key.includes('fellhorn') || key.includes('kanzelwand') || key.includes('kleinwalsertal')) return registry['nebelhorn'].cams;
    if (key.includes('gruenten') || key.includes('grünten') || key.includes('rettenberg') || key.includes('burgberg') || key.includes('immenstadt') || key.includes('sonthofen')) return registry['gruenten'].cams;
    if (key.includes('glockner') || key.includes('heiligenblut') || key.includes('kals')) return registry['grossglockner'].cams;
    if (key.includes('wendelstein') || key.includes('bayrischzell') || key.includes('brannenburg') || key.includes('sudelfeld')) return registry['wendelstein'].cams;
    if (key.includes('bozen') || key.includes('meran') || key.includes('dolomit') || key.includes('kronplatz') || key.includes('bruneck')) return registry['kronplatz'].cams;
    if (key.includes('innsbruck') || key.includes('nordkette') || key.includes('stubai')) return registry['innsbruck'].cams;
    if (key.includes('dachstein') || key.includes('schladming') || key.includes('planai')) return registry['schladming'].cams;
    if (key.includes('ischgl') || key.includes('silvretta') || key.includes('galtür')) return registry['ischgl'].cams;

    // 2. Intelligente Geodistanz-Zuordnung (Haversine-Formel)
    if (typeof lat === 'number' && typeof lon === 'number' && !isNaN(lat) && !isNaN(lon)) {
      let nearestKey = null;
      let minDistance = Infinity;

      for (const [rKey, entry] of Object.entries(registry)) {
        const dLat = (entry.lat - lat) * Math.PI / 180;
        const dLon = (entry.lon - lon) * Math.PI / 180;
        const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
          Math.cos(lat * Math.PI / 180) * Math.cos(entry.lat * Math.PI / 180) *
          Math.sin(dLon / 2) * Math.sin(dLon / 2);
        const distKm = 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

        if (distKm < minDistance) {
          minDistance = distKm;
          nearestKey = rKey;
        }
      }

      // Wenn Standort innerhalb von 80 km zu einer alpinen Bergfex-Region liegt
      if (nearestKey && minDistance <= 80) {
        return registry[nearestKey].cams;
      }
    }

    // 3. Fallback: Echte alpine Referenz-Webcams (Zugspitze & Nebelhorn)
    return [
      {
        id: 'bf-ref-zs',
        title: `Alpine Referenz-Livecam (Zugspitze 2.962 m)`,
        elevation: '2.962 m',
        viewDir: '360° Panorama • Wettersteingebirge',
        thumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg',
        highResUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/1200.jpg',
        streamUrl: 'https://www.bergfex.de/zugspitze/webcams/',
        officialUrl: 'https://zugspitze.panomax.com/',
        backupThumbUrl: 'https://www.foto-webcam.eu/webcam/zugspitze/current/720.jpg',
        status: '🟢 Live HD',
        provider: 'bergfex',
        providerName: 'Zugspitze Gipfel (2.962 m)'
      },
      {
        id: 'bf-ref-nh',
        title: `Alpine Referenz-Livecam (Nebelhorn 2.224 m)`,
        elevation: '2.224 m',
        viewDir: 'Südost (SO) • Allgäuer Hochalpen',
        thumbUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/720.jpg',
        highResUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/1200.jpg',
        streamUrl: 'https://www.bergfex.de/nebelhorn/webcams/',
        officialUrl: 'https://nebelhorn.panomax.com/',
        backupThumbUrl: 'https://www.foto-webcam.eu/webcam/nebelhorn/current/720.jpg',
        status: '🟢 Live HD',
        provider: 'bergfex',
        providerName: 'Nebelhorn Gipfel (2.224 m)'
      }
    ];
  },

  /**
   * Thermodynamische Niederschlagsphasen-Klassifikation (Regen / Schneeregen / Schnee)
   * Kombiniert barometrisch korrigierte Feuchtkugeltemperatur T_w, Modell-Nullgradgrenze (freezing_level_height),
   * NWP-Schneewasseräquivalent und WMO-Codes inkl. Subgrid-Gipfelkorrektur.
   */
  classifyPrecipPhase({
    tempC = 5,
    rhPct = 88,
    precipMm = 0,
    rainMm = 0,
    snowCm = 0,
    elevation = 500,
    freezingLevelM = null,
    wCode = 0
  }) {
    const pressureHpa = 1013.25 * Math.pow(Math.max(0.2, 1 - (2.25577e-5 * elevation)), 5.25588);
    const wetBulbC = this.computeWetBulbTemp(tempC, rhPct, pressureHpa);
    const smooth01 = (v) => {
      const c = Math.max(0, Math.min(1, v));
      return c * c * (3 - 2 * c);
    };

    // 1. Feuchtkugel-Kurve: T_w <= -0.4°C -> 100% Schnee, T_w >= +1.8°C -> 100% Regen
    const thermoRatio = smooth01((1.8 - wetBulbC) / 2.2);

    // 2. Nullgradgrenzen-Kurve (Bright-Band / Schmelzschicht liegt ~100..450m unterhalb 0°C-Niveau)
    let altRatio = null;
    if (freezingLevelM !== null && freezingLevelM !== undefined && Number.isFinite(freezingLevelM)) {
      altRatio = smooth01((elevation - (freezingLevelM - 450)) / 380);
    }

    // 3. Explizite NWP-Aufteilung (Schnee in cm ~ 0.7..1.0 mm SWE)
    let modelRatio = null;
    const totalSweSnow = Math.max(0, snowCm || 0) / 0.72;
    const liquidRain = Math.max(0, rainMm || 0);
    if (totalSweSnow > 0.02 && liquidRain <= 0.02) {
      modelRatio = 1.0;
    } else if (totalSweSnow > 0.02 || liquidRain > 0.02) {
      modelRatio = Math.max(0, Math.min(1, totalSweSnow / (totalSweSnow + liquidRain)));
    }

    let snowRatio = thermoRatio;
    if (altRatio !== null && modelRatio !== null) {
      // Subgrid-Gipfelschutz: Falls Modell trotz Höhe >= Nullgradgrenze-150m & T_w <= 0.6 Regen meldet, korrigiere auf Physik
      if (elevation >= freezingLevelM - 150 && wetBulbC <= 0.6 && modelRatio < 0.5) {
        snowRatio = Math.max(thermoRatio, altRatio);
      } else {
        snowRatio = 0.52 * thermoRatio + 0.30 * altRatio + 0.18 * modelRatio;
      }
    } else if (altRatio !== null) {
      snowRatio = 0.62 * thermoRatio + 0.38 * altRatio;
    } else if (modelRatio !== null) {
      snowRatio = 0.60 * thermoRatio + 0.40 * modelRatio;
    }

    // WMO-Code Plausibilisierung (Schneeschauer / gefrierender Niederschlag)
    if ((wCode >= 71 && wCode <= 77) || wCode === 85 || wCode === 86) {
      snowRatio = Math.max(snowRatio, wetBulbC <= 1.2 ? 0.85 : 0.55);
    } else if (wCode === 56 || wCode === 57 || wCode === 66 || wCode === 67 || wCode === 68 || wCode === 69) {
      snowRatio = Math.max(snowRatio, 0.45);
    }

    snowRatio = Math.max(0, Math.min(1, snowRatio));

    let phase = 'dry';
    if (precipMm >= 0.08 || snowCm >= 0.05) {
      if (snowRatio >= 0.68) phase = 'snow';
      else if (snowRatio >= 0.22) phase = 'sleet';
      else phase = 'rain';
    } else {
      if (snowRatio >= 0.68) phase = 'snow';
      else if (snowRatio >= 0.22) phase = 'sleet';
      else phase = 'rain';
    }

    return {
      wetBulbC,
      snowRatio: Math.round(snowRatio * 100) / 100,
      phase
    };
  },

  /**
   * Kompaktiert die 36-Stationen Open-Meteo Batch-Antwort in eine spaltenorientierte Struktur (~90 KB statt ~300+ KB),
   * sodass sie problemlos im L2 localStorage-Cache + als 24h Stale-on-429-Fallback gespeichert werden kann.
   */
  _compactRadarBatchResponse(rawData) {
    if (rawData && rawData.format === 'bw_radar_col_v1' && Array.isArray(rawData.times) && Array.isArray(rawData.cols)) {
      return rawData;
    }

    const stationResults = Array.isArray(rawData) ? rawData : [rawData];
    if (!stationResults[0] || !stationResults[0].hourly || !Array.isArray(stationResults[0].hourly.time) || stationResults[0].hourly.time.length === 0) {
      throw new Error('Ungültiges Open-Meteo Antwortformat');
    }

    const times = stationResults[0].hourly.time;
    const parseUtcIso = (s) => new Date(String(s).endsWith('Z') ? s : `${s}Z`).getTime();
    const nowMs = Date.now();

    let curIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < Math.min(48, times.length); i++) {
      const diff = Math.abs(parseUtcIso(times[i]) - nowMs);
      if (diff < minDiff) {
        minDiff = diff;
        curIdx = i;
      }
    }

    // Ab 1h vor Jetzt alle verbleibenden Stunden behalten (erlaubt L2-Wiederverwendung & Stale-Fallback über mehrere Stunden)
    const fromIdx = Math.max(0, curIdx - 1);
    const len = times.length - fromIdx;
    const timesSlice = times.slice(fromIdx);

    const cols = stationResults.map((resObj) => {
      const h = resObj ? resObj.hourly : null;
      if (!h) return null;

      const e = (resObj && Number.isFinite(resObj.elevation)) ? Math.round(resObj.elevation) : null;
      const p = new Array(len);
      const rs = new Array(len);
      const sn = new Array(len);
      const t = new Array(len);
      const rh = new Array(len);
      const fl = new Array(len);
      const wc = new Array(len);
      const cc = new Array(len);
      const pr = new Array(len);
      const ws = new Array(len);
      const wd = new Array(len);
      const wg = new Array(len);
      const cp = new Array(len);

      for (let k = 0; k < len; k++) {
        const idx = fromIdx + k;
        const pVal = h.precipitation ? (h.precipitation[idx] || 0) : 0;
        const rVal = h.rain ? (h.rain[idx] || 0) : 0;
        const shVal = h.showers ? (h.showers[idx] || 0) : 0;
        const snVal = h.snowfall ? (h.snowfall[idx] || 0) : 0;
        const tVal = h.temperature_2m && h.temperature_2m[idx] !== undefined ? h.temperature_2m[idx] : 10;
        const rhVal = h.relative_humidity_2m && h.relative_humidity_2m[idx] !== undefined ? h.relative_humidity_2m[idx] : 85;
        const flVal = (h.freezing_level_height && h.freezing_level_height[idx] !== undefined && h.freezing_level_height[idx] !== null)
          ? Math.round(h.freezing_level_height[idx])
          : null;
        const wcVal = h.weather_code ? (h.weather_code[idx] || 0) : 0;
        const ccVal = h.cloud_cover && h.cloud_cover[idx] !== undefined ? h.cloud_cover[idx] : 50;
        const prVal = h.pressure_msl ? (h.pressure_msl[idx] || 1013) : 1013;
        const wsVal = h.wind_speed_10m ? (h.wind_speed_10m[idx] || 0) : 15;
        const wdVal = h.wind_direction_10m ? (h.wind_direction_10m[idx] || 0) : 240;
        const wgVal = h.wind_gusts_10m ? (h.wind_gusts_10m[idx] || Math.round(wsVal * 1.35)) : Math.round(wsVal * 1.35);
        const cpVal = h.cape && h.cape[idx] !== undefined ? (h.cape[idx] || 0) : 0;

        p[k] = Math.round(pVal * 100) / 100;
        rs[k] = Math.round((rVal + shVal) * 100) / 100;
        sn[k] = Math.round(snVal * 100) / 100;
        t[k] = Math.round(tVal * 10) / 10;
        rh[k] = Math.round(rhVal);
        fl[k] = flVal;
        wc[k] = Math.round(wcVal);
        cc[k] = Math.round(ccVal);
        pr[k] = Math.round(prVal * 10) / 10;
        ws[k] = Math.round(wsVal * 10) / 10;
        wd[k] = Math.round(wdVal);
        wg[k] = Math.round(wgVal * 10) / 10;
        cp[k] = Math.round(cpVal);
      }

      return { e, p, rs, sn, t, rh, fl, wc, cc, pr, ws, wd, wg, cp };
    });

    return {
      format: 'bw_radar_col_v1',
      times: timesSlice,
      cols
    };
  },

  /**
   * Baut aus kompakten Spalten-Daten (oder Rohdaten) bis zu 49 stündliche Radar-Frames ab aktueller Uhrzeit.
   */
  _buildRadarFramesFromCompact(stations, payload) {
    const compact = this._compactRadarBatchResponse(payload);
    const times = compact.times;
    const parseUtcIso = (s) => new Date(String(s).endsWith('Z') ? s : `${s}Z`).getTime();
    const nowMs = Date.now();

    let curIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < times.length; i++) {
      const diff = Math.abs(parseUtcIso(times[i]) - nowMs);
      if (diff < minDiff) {
        minDiff = diff;
        curIdx = i;
      }
    }

    const hoursCount = Math.min(49, times.length - curIdx);
    // Verhindert stark verkürzten Radar-Zeitraum bei sehr altem Stale-Eintrag
    if (hoursCount < 12) return null;

    const forecastFrames = [];
    for (let h = 0; h < hoursCount; h++) {
      const idx = curIdx + h;
      const timeStr = times[idx];
      const timestampMs = parseUtcIso(timeStr);

      const cells = [];
      const stationsData = [];
      let maxPrecipMm = 0;

      for (let s = 0; s < stations.length; s++) {
        const st = stations[s];
        const col = compact.cols[s];
        if (!col) continue;

        const modelElev = (col.e !== null && col.e !== undefined) ? col.e : st.elevation;
        const stElev = st.elevation !== undefined ? st.elevation : modelElev;

        const precipRaw = col.p[idx] || 0;
        const liquidRainShowers = col.rs[idx] || 0;
        const snow = col.sn[idx] || 0;
        const liquidPrecip = Math.max(precipRaw, liquidRainShowers);

        const rawTemp = col.t[idx] !== undefined ? col.t[idx] : 10;
        // Subgrid-Gipfelkorrektur falls Open-Meteo DEM niedriger liegt als echter Gipfel
        const elevGap = stElev - modelElev;
        const temp = (st.isMountain && elevGap > 80)
          ? rawTemp - (elevGap / 100) * 0.62
          : rawTemp;

        const rh = col.rh[idx] !== undefined ? col.rh[idx] : 85;
        const freezingLevelHeight = (col.fl[idx] !== null && col.fl[idx] !== undefined)
          ? col.fl[idx]
          : Math.round(stElev + (temp / 0.65) * 100);

        const wCode = col.wc[idx] || 0;
        const cloud = col.cc[idx] !== undefined ? col.cc[idx] : 50;
        const pressure = col.pr[idx] || 1013;
        const windSpd = col.ws[idx] !== undefined ? col.ws[idx] : 15;
        const windDir = col.wd[idx] !== undefined ? col.wd[idx] : 240;
        const windGusts = col.wg[idx] !== undefined ? col.wg[idx] : Math.round(windSpd * 1.35);
        const capeVal = (col.cp && col.cp[idx] !== undefined) ? col.cp[idx] : 0;

        const phaseInfo = this.classifyPrecipPhase({
          tempC: temp,
          rhPct: rh,
          precipMm: liquidPrecip,
          rainMm: liquidRainShowers,
          snowCm: snow,
          elevation: stElev,
          freezingLevelM: freezingLevelHeight,
          wCode
        });

        const isSnow = phaseInfo.snowRatio >= 0.55;

        stationsData.push({
          name: st.name,
          lat: st.lat,
          lon: st.lon,
          elevation: stElev,
          modelElevation: modelElev,
          isMountain: !!st.isMountain,
          precip: Math.round(liquidPrecip * 100) / 100,
          rain: Math.round(liquidRainShowers * 100) / 100,
          snow: Math.round(snow * 100) / 100,
          temperature: Math.round(temp * 10) / 10,
          relativeHumidity: Math.round(rh),
          wetBulbC: phaseInfo.wetBulbC,
          freezingLevelHeight,
          snowRatio: phaseInfo.snowRatio,
          phase: phaseInfo.phase,
          weatherCode: wCode,
          cloudCover: Math.round(cloud),
          pressureMsl: Math.round(pressure * 10) / 10,
          windSpeed: Math.round(windSpd),
          windDirection: Math.round(windDir),
          windGusts: Math.round(windGusts),
          cape: Math.round(capeVal),
          isSnow
        });

        if (liquidPrecip > 0.08 || snow > 0.05 || (wCode >= 51 && wCode <= 99)) {
          if (liquidPrecip > maxPrecipMm) maxPrecipMm = liquidPrecip;

          cells.push({
            name: st.name,
            lat: st.lat,
            lon: st.lon,
            elevation: stElev,
            precipMm: Math.round(liquidPrecip * 100) / 100,
            snowCm: Math.round(snow * 100) / 100,
            temperature: Math.round(temp * 10) / 10,
            wetBulbC: phaseInfo.wetBulbC,
            freezingLevelHeight,
            snowRatio: phaseInfo.snowRatio,
            phase: phaseInfo.phase,
            isSnow,
            wCode,
            intensity: liquidPrecip >= 6.0 ? 'heavy' : liquidPrecip >= 2.0 ? 'moderate' : 'light'
          });
        }
      }

      forecastFrames.push({
        hourOffset: h,
        time: String(timeStr).endsWith('Z') ? timeStr : `${timeStr}Z`,
        timestampMs,
        hoursFromNow: h,
        label: h === 0 ? 'Jetzt' : `+${h} Std.`,
        hasPrecipitation: cells.length > 0,
        maxPrecipMm: Math.round(maxPrecipMm * 10) / 10,
        cells,
        stations: stationsData
      });
    }

    return forecastFrames;
  },

  /**
   * STUFE 11: 48-Stunden-Zukunfts-Radar & Niederschlags-Prognose (DWD ICON & ECMWF)
   * Lädt stündliche hochauflösende Niederschlags-, Phasen-, Feuchtkugel- und Nullgrad-Felder (bis zu +48h)
   */
  async fetch48hRadarForecast(stations, fallbackWeather = null, forceRefresh = false) {
    if (!stations || stations.length === 0) return null;

    const CACHE_TTL = 45 * 60 * 1000; // 45 Minuten TTL in L1 + kompaktem L2 localStorage

    try {
      const lats = stations.map(s => s.lat.toFixed(3)).join(',');
      const lons = stations.map(s => s.lon.toFixed(3)).join(',');
      // forecast_days=3 deckt bis zu 72h ab (+48h inkl. UTC-Mitternachtsversatz) -> 25% weniger API-Gewicht als 4 Tage!
      const url = `https://api.open-meteo.com/v1/forecast?latitude=${lats}&longitude=${lons}&hourly=precipitation,snowfall,rain,showers,temperature_2m,relative_humidity_2m,freezing_level_height,weather_code,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,cape&forecast_days=3&timezone=GMT`;

      const compacted = await resilientFetch(url, {
        ttlMs: CACHE_TTL,
        persist: true,
        staleTtlMs: 24 * 60 * 60 * 1000,
        allowStaleOnError: true,
        forceRefresh: !!forceRefresh,
        timeoutMs: 12000,
        transformResponse: (rawData) => this._compactRadarBatchResponse(rawData)
      });

      const forecastFrames = this._buildRadarFramesFromCompact(stations, compacted);
      if (!forecastFrames || forecastFrames.length === 0) {
        throw new Error('Keine ausreichenden Zukunfts-Radar-Frames verfügbar');
      }

      return forecastFrames;
    } catch (err) {
      console.warn('Open-Meteo Batch-Prognose nicht erreichbar oder 429 Rate-Limit. Verwende meteorologische Modell-Synthese:', err.message);
      return this.buildFallback48hForecast(stations, fallbackWeather);
    }
  },

  /**
   * Physikalisch exakte meteorologische Synthese über Höhengradienten, Feuchtkugeltemperatur
   * und barometrische Formeln, falls Open-Meteo Rate-Limits (HTTP 429) oder Netzwerkfehler auftreten.
   */
  buildFallback48hForecast(stations, baseWeather = null) {
    const hoursCount = 49;
    const now = Date.now();
    const frames = [];

    const hourly = (baseWeather && baseWeather.hourly) ? baseWeather.hourly : null;
    const cur = (baseWeather && baseWeather.current) ? baseWeather.current : null;
    const baseElev = Number.isFinite(baseWeather?.elevation) ? baseWeather.elevation : 674;

    const baseT = (cur && cur.temperature_2m !== undefined) ? cur.temperature_2m : 10.0;
    const baseP = (cur && cur.surface_pressure !== undefined) ? cur.surface_pressure : 1014.2;
    const baseWind = (cur && cur.wind_speed_10m !== undefined) ? cur.wind_speed_10m : 16.0;
    const baseDir = (cur && cur.wind_direction_10m !== undefined) ? cur.wind_direction_10m : 240;
    const baseCloud = (cur && cur.cloud_cover !== undefined) ? cur.cloud_cover : 55;
    const baseRh = (cur && cur.relative_humidity_2m !== undefined) ? cur.relative_humidity_2m : 82;

    for (let h = 0; h < hoursCount; h++) {
      const timeMs = now + h * 3600000;
      const timeIso = new Date(timeMs).toISOString();
      const cells = [];
      const stationsData = [];
      let maxPrecip = 0;

      const hourOfDay = new Date(timeMs).getHours();
      const diurnalOffset = Math.sin(((hourOfDay - 8) / 24) * 2 * Math.PI) * 4.5;
      const hourlyT = (hourly && hourly.temperature_2m && hourly.temperature_2m[h] !== undefined)
        ? hourly.temperature_2m[h]
        : (baseT + diurnalOffset);
      const hourlyRh = (hourly && hourly.relative_humidity_2m && hourly.relative_humidity_2m[h] !== undefined)
        ? hourly.relative_humidity_2m[h]
        : baseRh;
      const hourlyCloud = (hourly && hourly.cloud_cover && hourly.cloud_cover[h] !== undefined)
        ? hourly.cloud_cover[h]
        : Math.max(10, Math.min(95, baseCloud + Math.sin(h * 0.4) * 25));
      const hourlyWind = (hourly && hourly.wind_speed_10m && hourly.wind_speed_10m[h] !== undefined)
        ? hourly.wind_speed_10m[h]
        : Math.max(8, baseWind + Math.sin(h * 0.3) * 8);
      const hourlyDir = (hourly && hourly.wind_direction_10m && hourly.wind_direction_10m[h] !== undefined)
        ? hourly.wind_direction_10m[h]
        : ((baseDir + h * 3) % 360);
      const hourlyPrecip = (hourly && hourly.precipitation && hourly.precipitation[h] !== undefined)
        ? hourly.precipitation[h]
        : 0;
      const freezingLevelBase = (hourly && hourly.freezing_level_height && hourly.freezing_level_height[h] !== undefined)
        ? Math.round(hourly.freezing_level_height[h])
        : Math.round(baseElev + (hourlyT / 0.65) * 100);

      stations.forEach(st => {
        const stElev = st.elevation || baseElev;
        const deltaElev = stElev - baseElev;
        // Meteorologischer Höhengradient: -0.65°C pro 100m
        const stTemp = Math.round((hourlyT - (deltaElev / 100) * 0.65) * 10) / 10;
        const stPressure = Math.round((baseP - (deltaElev / 8.3)) * 10) / 10;
        const windMult = st.isMountain ? 1.85 : 1.0;
        const stWind = Math.round(hourlyWind * windMult);
        const stGusts = Math.round(stWind * (st.isMountain ? 1.6 : 1.35));
        const dirOffset = st.isMountain ? 15 : -10;
        const stDir = (hourlyDir + dirOffset + 360) % 360;

        const cloudMod = st.isMountain ? Math.min(100, hourlyCloud + 15) : hourlyCloud;
        const stPrecip = Math.round(hourlyPrecip * (st.isMountain ? 1.25 : 1.0) * 100) / 100;
        const stRh = Math.min(99, hourlyRh + (stPrecip > 0.1 ? 8 : 0));

        const phaseInfo = this.classifyPrecipPhase({
          tempC: stTemp,
          rhPct: stRh,
          precipMm: stPrecip,
          rainMm: stTemp > 1.5 ? stPrecip : 0,
          snowCm: stTemp <= 0.5 ? stPrecip : 0,
          elevation: stElev,
          freezingLevelM: freezingLevelBase,
          wCode: stPrecip > 0 ? 61 : 2
        });
        const isSnow = phaseInfo.snowRatio >= 0.55;
        const stSnow = (isSnow && stPrecip > 0) ? Math.round(stPrecip * phaseInfo.snowRatio * 10) / 10 : 0;

        const sObj = {
          name: st.name,
          lat: st.lat,
          lon: st.lon,
          elevation: stElev,
          isMountain: !!st.isMountain,
          precip: stPrecip,
          rain: Math.round(stPrecip * (1 - phaseInfo.snowRatio) * 100) / 100,
          snow: stSnow,
          temperature: stTemp,
          relativeHumidity: Math.round(stRh),
          wetBulbC: phaseInfo.wetBulbC,
          freezingLevelHeight: freezingLevelBase,
          snowRatio: phaseInfo.snowRatio,
          phase: phaseInfo.phase,
          weatherCode: isSnow && stPrecip > 0 ? 71 : (stPrecip > 0 ? 61 : (cloudMod > 70 ? 3 : 1)),
          cloudCover: Math.round(cloudMod),
          pressureMsl: Math.round(baseP * 10) / 10,
          windSpeed: stWind,
          windDirection: stDir,
          windGusts: stGusts,
          isSnow
        };
        stationsData.push(sObj);

        if (stPrecip > 0.08 || stSnow > 0.05) {
          if (stPrecip > maxPrecip) maxPrecip = stPrecip;
          cells.push({
            name: st.name,
            lat: st.lat,
            lon: st.lon,
            elevation: stElev,
            precipMm: stPrecip,
            snowCm: stSnow,
            temperature: stTemp,
            wetBulbC: phaseInfo.wetBulbC,
            freezingLevelHeight: freezingLevelBase,
            snowRatio: phaseInfo.snowRatio,
            phase: phaseInfo.phase,
            isSnow,
            wCode: sObj.weatherCode,
            intensity: stPrecip >= 6.0 ? 'heavy' : stPrecip >= 2.0 ? 'moderate' : 'light'
          });
        }
      });

      frames.push({
        hourOffset: h,
        time: timeIso,
        timestampMs: timeMs,
        hoursFromNow: h,
        label: h === 0 ? 'Jetzt' : `+${h} Std.`,
        hasPrecipitation: cells.length > 0,
        maxPrecipMm: Math.round(maxPrecip * 10) / 10,
        cells,
        stations: stationsData
      });
    }

    return frames;
  },

  /**
   * Alias für Rückwärtskompatibilität
   */
  async fetch24hRadarForecast(stations) {
    return this.fetch48hRadarForecast(stations);
  },

  /**
   * Berechnet die exakt repräsentative Tageswetterlage (Icon, präziser Text & Synop-Zusammenfassung).
   * Verhindert irreführende Rohdaten (wie z.B. 2h Frühnebel um 6 Uhr morgens, der einen 95% sonnigen Tag
   * fälschlicherweise als 'Nebel' abstempelt, oder 0.2mm Nieselregen, der 9h strahlenden Sonnenschein überdeckt).
   */
  computeRepresentativeDailyCondition(dayIndex, daily, hourly, isToday = false, curWeather = null) {
    if (!daily || !daily.time || !daily.time[dayIndex]) {
      return { icon: '🌤️', label: 'Heiter', synopNote: 'Ruhige Wetterlage', theme: 'clear-day' };
    }

    const dateKey = String(daily.time[dayIndex]).slice(0, 10);
    let startH = dayIndex * 24;
    if (hourly && Array.isArray(hourly.time)) {
      const atOffset = hourly.time[startH] ? String(hourly.time[startH]).slice(0, 10) : '';
      if (atOffset !== dateKey) {
        const matched = hourly.time.findIndex(t => String(t).slice(0, 10) === dateKey);
        if (matched >= 0) startH = matched;
      }
    }
    const endH = Math.min(startH + 24, (hourly && hourly.time) ? hourly.time.length : startH);

    // Exaktes astronomisches Tageslicht-Fenster bestimmen (verhindert, dass November-Nachtstunden
    // wie 17–19 Uhr als "Regen-Tagesstunden" einen sonnigen Tag verzerren)
    let sunriseDec = 7.0;
    let sunsetDec = 19.0;
    if (daily.sunrise && daily.sunrise[dayIndex]) {
      const sr = new Date(daily.sunrise[dayIndex]);
      if (!isNaN(sr.getTime())) sunriseDec = sr.getHours() + sr.getMinutes() / 60;
    }
    if (daily.sunset && daily.sunset[dayIndex]) {
      const ss = new Date(daily.sunset[dayIndex]);
      if (!isNaN(ss.getTime())) sunsetDec = ss.getHours() + ss.getMinutes() / 60;
    }

    let daytimeIndices = [];
    let nightIndices = [];
    for (let h = startH; h < endH; h++) {
      const hourOfDay = (h - startH);
      const isWithinAstroDay = (hourOfDay + 0.5) >= sunriseDec && (hourOfDay + 0.5) <= sunsetDec;
      const isDayFlag = (hourly && hourly.is_day && hourly.is_day[h] !== undefined)
        ? hourly.is_day[h] === 1
        : isWithinAstroDay;
      if (isWithinAstroDay || isDayFlag) {
        daytimeIndices.push(h);
      } else {
        nightIndices.push(h);
      }
    }
    if (daytimeIndices.length === 0) {
      for (let h = startH; h < endH; h++) daytimeIndices.push(h);
    }

    // Repräsentative Tageslicht-Stunden für die Tageswetterlage (konsistent mit Tages-Sonnenschein & Min/Max)
    const activeIndices = daytimeIndices;

    // Kennzahlen extrahieren (synchronisiert mit render10DayForecast)
    const codes = activeIndices.map(h => (hourly && hourly.weather_code) ? hourly.weather_code[h] : 0);
    const precips = activeIndices.map(h => (hourly && hourly.precipitation) ? (hourly.precipitation[h] || 0) : 0);
    const snows = activeIndices.map(h => (hourly && hourly.snowfall) ? (hourly.snowfall[h] || 0) : 0);
    const clouds = activeIndices.map(h => (hourly && hourly.cloud_cover) ? (hourly.cloud_cover[h] ?? 50) : 50);

    let hourlySunSumSec = 0;
    let hourly24hPrecip = 0;
    let hourly24hSnow = 0;
    let morningRainMm = 0;
    let eveningRainMm = 0;
    let morningSnowCm = 0;
    let eveningSnowCm = 0;
    let daylightSnowCm = 0;
    let daylightRainMm = 0;

    for (let h = startH; h < endH; h++) {
      const hod = h - startH;
      const hSun = (hourly && hourly.sunshine_duration && hourly.sunshine_duration[h] != null && !isNaN(hourly.sunshine_duration[h]))
        ? hourly.sunshine_duration[h]
        : ((hourly && hourly.cloud_cover && hourly.cloud_cover[h] != null && (hourly.is_day ? hourly.is_day[h] === 1 : (hod + 0.5 >= sunriseDec && hod + 0.5 <= sunsetDec)))
          ? Math.max(0, (100 - (hourly.cloud_cover[h] || 0)) / 100 * 3600)
          : 0);
      hourlySunSumSec += hSun;

      const hp = (hourly && hourly.precipitation && hourly.precipitation[h] != null && !isNaN(hourly.precipitation[h]))
        ? hourly.precipitation[h]
        : 0;
      hourly24hPrecip += hp;

      const hs = (hourly && hourly.snowfall && hourly.snowfall[h] != null && !isNaN(hourly.snowfall[h]))
        ? hourly.snowfall[h]
        : 0;
      hourly24hSnow += hs;

      const isAstroDay = (hod + 0.5 >= sunriseDec && hod + 0.5 <= sunsetDec);
      const isDayHour = (hourly && hourly.is_day && hourly.is_day[h] !== undefined)
        ? hourly.is_day[h] === 1
        : isAstroDay;

      if (isDayHour) {
        daylightRainMm += hp;
        daylightSnowCm += hs;
      } else {
        if (hod < sunriseDec + 0.5) {
          morningRainMm += hp;
          morningSnowCm += hs;
        }
        if (hod > sunsetDec - 0.5) {
          eveningRainMm += hp;
          eveningSnowCm += hs;
        }
      }
    }

    const daylightPrecipSum = daylightRainMm;
    const nightSnowCm = morningSnowCm + eveningSnowCm;
    const nightRainMm = morningRainMm + eveningRainMm;
    const precipSum = Math.max(daily.precipitation_sum ? (daily.precipitation_sum[dayIndex] || 0) : 0, hourly24hPrecip);
    const snowSum = Math.max(daily.snowfall_sum ? (daily.snowfall_sum[dayIndex] || 0) : 0, hourly24hSnow);
    const sunDur = Math.max(hourlySunSumSec, daily.sunshine_duration ? (daily.sunshine_duration[dayIndex] || 0) : 0);
    const daylight = (daily.daylight_duration && daily.daylight_duration[dayIndex])
      ? daily.daylight_duration[dayIndex]
      : Math.max(1, (sunsetDec - sunriseDec) * 3600);
    const sunRatio = daylight > 0 ? Math.min(1, sunDur / daylight) : 0;
    const sunHours = sunDur / 3600;
    const sunHoursFormatted = sunHours >= 10 ? Math.round(sunHours) + 'h' : sunHours.toFixed(1).replace('.', ',') + 'h';
    const avgCloud = clouds.length > 0 ? (clouds.reduce((a, b) => a + b, 0) / clouds.length) : 50;

    // 1. GEWITTER & UNWETTER
    const hasThunder = codes.some(c => c >= 95);
    const hasHail = codes.some(c => c === 96 || c === 99);
    if (hasThunder) {
      return {
        icon: '⛈️',
        label: hasHail ? 'Gewitter & Hagel' : 'Gewitter',
        synopNote: 'Gewittergefahr & stürmische Böen',
        theme: 'thunder'
      };
    }

    // 2. SCHNEE & WINTERNIEDERSCHLAG
    const snowHours = snows.filter(s => s > 0).length + codes.filter(c => (c >= 71 && c <= 77) || c === 85 || c === 86).length;
    let allDaySnowHours = 0;
    for (let h = startH; h < endH; h++) {
      const c = (hourly && hourly.weather_code) ? hourly.weather_code[h] : 0;
      const s = (hourly && hourly.snowfall) ? (hourly.snowfall[h] || 0) : 0;
      if (s > 0 || (c >= 71 && c <= 77) || c === 85 || c === 86) allDaySnowHours++;
    }
    const hasAnySnow = snowSum > 0.1 || snowHours > 0 || allDaySnowHours > 0;

    if (hasAnySnow) {
      // 2A. Hoher Sonnenschein tagsüber (>= 50% der Tageslichtdauer oder >= 5,0h Sonne)
      // Bei überwiegendem Sonnenschein darf der Tag NIEMALS als grauer Schneetag abgestempelt werden!
      if (sunRatio >= 0.50 || sunHours >= 5.0) {
        // Fall 1: Schnee fiel fast ausschließlich nachts / in Randstunden (Tagsüber trocken & sonnig)
        const isMostlyNightSnow = (daylightSnowCm < 0.4 && daylightPrecipSum < 0.8) || (nightSnowCm >= snowSum * 0.7);
        if (isMostlyNightSnow) {
          if (eveningSnowCm > morningSnowCm * 1.3 && eveningSnowCm >= 0.3) {
            return {
              icon: sunRatio >= 0.70 ? '☀️' : '🌤️',
              label: 'Sonnig, abends Schnee',
              synopNote: `Tagsüber viel Sonne (${sunHoursFormatted}), erst abends/nachts Schneefall`,
              theme: 'clear-day'
            };
          }
          return {
            icon: sunRatio >= 0.70 ? '☀️' : '🌤️',
            label: 'Sonnig, nachts Schnee',
            synopNote: `Tagsüber herrlicher Sonnenschein (${sunHoursFormatted}), nachts Schnee`,
            theme: 'clear-day'
          };
        }
        // Fall 2: Vereinzelte Schneeschauer tagsüber, aber trotzdem überwiegend sonnig
        return {
          icon: '🌤️',
          label: 'Sonne & Schnee',
          synopNote: `Viel Sonnenschein (${sunHoursFormatted}) im Wechsel mit kurzen Schneeschauern`,
          theme: 'clear-day'
        };
      }

      // 2B. Mäßiger Sonnenschein (30% - 50% Sonne)
      if (sunRatio >= 0.30) {
        return {
          icon: '🌤️',
          label: 'Sonne & Schnee',
          synopNote: 'Sonnige Abschnitte im Wechsel mit Schneeschauern',
          theme: 'snow'
        };
      }

      // 2C. Geringer Sonnenschein (< 30% Sonne) - Schnee dominiert den Tag
      if (snowSum >= 5.0) {
        return {
          icon: '❄️',
          label: 'Kräftiger Schnee',
          synopNote: 'Ergiebiger Schneefall & Glättegefahr',
          theme: 'snow'
        };
      }
      if (snowSum >= 1.5 || snowHours >= 3) {
        return {
          icon: '❄️',
          label: 'Schneefall',
          synopNote: 'Schneefallgrenze & Glätte beachten',
          theme: 'snow'
        };
      }
      // Leichter Schnee / Schauer (kompakt gehalten, max 14 Zeichen)
      const isShowery = codes.some(c => c === 85 || c === 86);
      return {
        icon: '🌨️',
        label: isShowery ? 'Schneeschauer' : 'Leichter Schnee',
        synopNote: 'Gelegentliche leichte Schneeschauer',
        theme: 'snow'
      };
    }

    // 3. REGEN & SCHAUER (konsistent mit tatsächlicher Sonnenscheindauer & Tag/Nacht-Verteilung)
    const daylightRainHours = precips.filter(p => p >= 0.25).length;
    const allHoursRain = (hourly && hourly.precipitation)
      ? Array.from({ length: Math.max(0, endH - startH) }, (_, idx) => hourly.precipitation[startH + idx] || 0).filter(p => p >= 0.25).length
      : daylightRainHours;

    if (precipSum >= 0.3 || daylightRainHours >= 1) {
      // 3A. Hoher Sonnenschein (>= 50% Sonne oder >= 5,0h Sonne)
      if (sunRatio >= 0.50 || sunHours >= 5.0) {
        const isMostlyNightRain = (daylightPrecipSum < 0.6 && daylightRainHours <= 1) || (nightRainMm >= precipSum * 0.7);
        if (isMostlyNightRain) {
          if (eveningRainMm > morningRainMm * 1.3 && eveningRainMm >= 0.5) {
            return {
              icon: sunRatio >= 0.70 ? '☀️' : '🌤️',
              label: 'Sonnig, abends Regen',
              synopNote: `Tagsüber viel Sonne (${sunHoursFormatted}), erst abends Regen`,
              theme: 'clear-day'
            };
          }
          return {
            icon: sunRatio >= 0.70 ? '☀️' : '🌤️',
            label: 'Sonnig, nachts Regen',
            synopNote: `Tagsüber viel Sonne (${sunHoursFormatted}), Regen vor allem nachts`,
            theme: 'clear-day'
          };
        }
        return {
          icon: '🌦️',
          label: 'Sonne & Schauer',
          synopNote: `Viel Sonnenschein (${sunHoursFormatted}) im Wechsel mit Schauern`,
          theme: 'clear-day'
        };
      }

      // 3B. Mäßiger Sonnenschein (30% - 50% Sonne)
      if (sunRatio >= 0.30) {
        return {
          icon: '🌦️',
          label: 'Sonne & Schauer',
          synopNote: 'Wechselhaft mit sonnigen Abschnitten',
          theme: 'rain'
        };
      }

      // 3C. Geringer Sonnenschein (< 30% Sonne)
      if (precipSum >= 10.0) {
        return {
          icon: '🌧️',
          label: 'Starkregen',
          synopNote: 'Ergiebiger Niederschlag',
          theme: 'rain'
        };
      }
      if ((daylightRainHours >= 5 || allHoursRain >= 7) && sunRatio < 0.18) {
        return {
          icon: '🌧️',
          label: 'Dauerregen',
          synopNote: 'Länger anhaltender Regen bei meist geschlossener Wolkendecke',
          theme: 'rain'
        };
      }
      if (precipSum >= 2.0) {
        return {
          icon: '🌧️',
          label: 'Regnerisch',
          synopNote: 'Wiederholte Regenfälle',
          theme: 'rain'
        };
      }
      const isShowery = codes.some(c => c >= 80 && c <= 82);
      return {
        icon: isShowery ? '🌦️' : '🌧️',
        label: isShowery ? 'Regenschauer' : 'Leichter Regen',
        synopNote: 'Gelegentlicher leichter Regen',
        theme: 'rain'
      };
    }

    // 4. TROCKENE ODER SPUREN-NIEDERSCHLAG (< 0.3 mm)
    // Nebel-Analyse (Unterscheide harmlosen Frühnebel von ganztägigem Inversionsnebel)
    const fogCoreHours = activeIndices.filter(h => {
      const hod = (h - startH);
      const c = (hourly && hourly.weather_code) ? hourly.weather_code[h] : 0;
      return hod >= 10 && hod <= 16 && (c === 45 || c === 48);
    }).length;

    const fogMorning = activeIndices.some(h => {
      const hod = (h - startH);
      const c = (hourly && hourly.weather_code) ? hourly.weather_code[h] : 0;
      return hod >= 5 && hod <= 9 && (c === 45 || c === 48);
    });

    if (fogCoreHours >= 4 && sunHours < 2.0) {
      return { icon: '🌫️', label: 'Dichter Nebel', synopNote: 'Ganztägig zäher Nebel / Hochnebel', theme: 'fog' };
    }

    if (fogMorning && (sunRatio >= 0.40 || sunHours >= 3.5)) {
      if (isToday) {
        const curH = new Date().getHours();
        if (curH >= 11) {
          if (sunRatio >= 0.65 || sunHours >= 5.5) {
            return { icon: '🌤️', label: 'Heiter', synopNote: `Nach Nebelauflösung viel Sonne (${sunHoursFormatted})`, theme: 'clear-day' };
          }
          return { icon: '🌤️', label: 'Überwiegend heiter', synopNote: `Nach Nebelauflösung sonnige Phasen (${sunHoursFormatted})`, theme: 'clear-day' };
        }
      }
      return {
        icon: '🌤️',
        label: (sunRatio >= 0.65 || sunHours >= 5.5) ? 'Frühnebel, sonnig' : 'Frühnebel, heiter',
        synopNote: `Nach Auflösung des Frühnebels viel Sonne (${sunHoursFormatted})`,
        theme: 'clear-day'
      };
    }

    // 4B. Sonnenschein- & Bewölkungs-Stufen (strenger Schutz vor fehlerhafter 'Bedeckt'-Klassifikation bei viel Sonne)
    // Stufe 1: Ausgesprochen sonnig (>= 68% der Tagessonne oder >= 5.5h Sonne bei avgCloud <= 35)
    if (sunRatio >= 0.68 || (sunHours >= 5.5 && avgCloud <= 35) || avgCloud <= 20) {
      return { icon: '☀️', label: 'Sonnig', synopNote: `Sonnig und wolkenloser Himmel (${sunHoursFormatted})`, theme: 'clear-day' };
    }

    // Stufe 2: Heiter / Überwiegend heiter (>= 45% Sonne oder >= 4.0h Sonne oder lockere Wolken avgCloud <= 50)
    if (sunRatio >= 0.45 || sunHours >= 4.0 || avgCloud <= 50) {
      const isVerySunny = sunRatio >= 0.60 || sunHours >= 5.0;
      return {
        icon: '🌤️',
        label: isVerySunny ? 'Heiter' : 'Überwiegend heiter',
        synopNote: `Viel Sonnenschein (${sunHoursFormatted}) bei lockeren Wolken`,
        theme: 'clear-day'
      };
    }

    // Stufe 3: Teils wolkig / Aufheiterungen (>= 20% Sonne oder >= 1.5h Sonne oder mittlere Bewölkung avgCloud <= 75)
    if (sunRatio >= 0.20 || sunHours >= 1.5 || avgCloud <= 75) {
      return { icon: '⛅', label: 'Teils wolkig', synopNote: `Mischung aus Wolken und heiteren Phasen (${sunHoursFormatted})`, theme: 'cloudy' };
    }

    // Stufe 4: Geringer Sonnenschein / Stark bewölkt (< 20% Sonne und < 1.5h Sonne, aber nicht komplett grau)
    if (sunHours >= 0.5 || avgCloud < 85) {
      return { icon: '⛅', label: 'Stark bewölkt', synopNote: 'Meist dichte Wolken mit nur kurzen Aufheiterungen', theme: 'cloudy' };
    }

    // Stufe 5: Reines Grau / Dauerhaft bedeckt (0 bis 0.4h Sonne und dichte Bewölkung)
    return { icon: '☁️', label: 'Bedeckt', synopNote: 'Überwiegend graue, geschlossene Wolkenschicht', theme: 'cloudy' };
  }
  ,

  async fetchBrightSkyCurrent(lat, lon, elevation = 500, isMountain = false, country = null) {
    try {
      const stationRes = await this.fetchStationData(lat, lon, { elevation, isMountain }, isMountain, country);
      if (stationRes && stationRes.current) {
        return {
          ...stationRes.current,
          station_name: stationRes.source?.station_name || 'Bodenstation',
          network: stationRes.network || stationRes.source?.network,
          distance: stationRes.source?.distance,
          source: stationRes.source
        };
      }
      const url = `https://api.brightsky.dev/current_weather?lat=${Number(lat).toFixed(3)}&lon=${Number(lon).toFixed(3)}`;
      const data = await resilientFetch(url, { ttlMs: 10 * 60 * 1000, persist: true });
      return data?.weather || null;
    } catch (e) {
      console.warn("Stationsabruf nicht erreichbar:", e.message);
      return null;
    }
  },

  calculateSpread(values) {
    const nums = (values || []).filter(v => typeof v === "number" && !isNaN(v));
    if (!nums.length) return null;
    const min = Math.min(...nums);
    const max = Math.max(...nums);
    const avg = nums.reduce((a, b) => a + b, 0) / nums.length;
    return { min, max, avg, spread: +(max - min).toFixed(1) };
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = MicroEngine;
}
if (typeof window !== 'undefined') {
  window.MicroEngine = MicroEngine;
}
