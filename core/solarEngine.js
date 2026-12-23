/**
 * BEST WEATHER — High-Precision Solar Astronomy & Day/Night Terminator Engine
 * Computes exact solar altitude, subsolar coordinates, twilight phases,
 * and geographic night terminator curves for seamless 60 FPS timeline lighting.
 */

const RAD = Math.PI / 180.0;
const DEG = 180.0 / Math.PI;

/**
 * Computes high-precision solar position, elevation angle, and lighting factors.
 * Based on Meeus / NOAA solar ephemeris algorithms.
 *
 * @param {number|Date} dateOrTimestampMs - Target timestamp in milliseconds or Date
 * @param {number} lat - Latitude in degrees (-90 to +90)
 * @param {number} lon - Longitude in degrees (-180 to +180)
 * @returns {object} Solar calculation result
 */
export function getSolarPosition(dateOrTimestampMs, lat, lon) {
  const dt = (typeof dateOrTimestampMs === 'number') ? new Date(dateOrTimestampMs) : dateOrTimestampMs;
  const timeMs = dt.getTime();

  // Julian Day from UTC
  const jd = timeMs / 86400000.0 + 2440587.5;
  const T = (jd - 2451545.0) / 36525.0;

  // Geometric Mean Anomaly of the Sun
  const M = (357.52911 + T * (35999.05029 - 0.0001537 * T)) % 360.0;
  const mRad = (M < 0 ? M + 360.0 : M) * RAD;

  // Equation of the Center
  const C = Math.sin(mRad) * (1.914602 - T * (0.004817 + 0.000014 * T)) +
            Math.sin(2 * mRad) * (0.019993 - 0.000101 * T) +
            Math.sin(3 * mRad) * 0.000289;

  // Geometric Mean Longitude
  const L0 = (280.46646 + T * (36000.76983 + 0.0003032 * T)) % 360.0;
  const sunLon = (L0 + C) % 360.0;
  const sunLonRad = (sunLon < 0 ? sunLon + 360.0 : sunLon) * RAD;

  // Mean Obliquity of the Ecliptic
  const eps0 = 23.0 + (26.0 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60.0) / 60.0;
  const eps = (eps0 + 0.00256 * Math.cos((125.04 - 1934.136 * T) * RAD)) * RAD;

  // Declination (delta) & Right Ascension (alpha)
  const sinDec = Math.sin(eps) * Math.sin(sunLonRad);
  const decRad = Math.asin(sinDec);
  const decDeg = decRad * DEG;
  const cosDec = Math.cos(decRad);

  const raRad = Math.atan2(Math.cos(eps) * Math.sin(sunLonRad), Math.cos(sunLonRad));

  // Greenwich Mean Sidereal Time (GMST)
  const gmst0 = (280.46061837 + 360.98564736629 * (jd - 2451545.0) + 0.000387933 * T * T - (T * T * T) / 38710000.0) % 360.0;
  const gmstDeg = gmst0 < 0 ? gmst0 + 360.0 : gmst0;
  const gmstRad = gmstDeg * RAD;

  // Subsolar Point on Earth
  let subSolarLon = (raRad - gmstRad) * DEG;
  subSolarLon = ((subSolarLon + 180.0) % 360.0) - 180.0;
  if (subSolarLon < -180.0) subSolarLon += 360.0;
  const subSolarLat = decDeg;

  // Local Hour Angle for specified lat/lon
  let H = gmstRad + (lon * RAD) - raRad;
  H = Math.atan2(Math.sin(H), Math.cos(H));

  // Solar Altitude (elevation angle above astronomical horizon)
  const phi = lat * RAD;
  const sinAlt = Math.sin(phi) * sinDec + Math.cos(phi) * cosDec * Math.cos(H);
  const clampedSinAlt = Math.max(-1.0, Math.min(1.0, sinAlt));
  const altitude = Math.asin(clampedSinAlt) * DEG;

  // Continuous Lighting Factor: 1.0 (Full Day) to 0.0 (Deep Night)
  // Transition window: +6 deg down to -8 deg (Civil to Nautical twilight)
  const normT = Math.max(0.0, Math.min(1.0, (altitude - (-8.0)) / 14.0));
  // Smooth Hermite interpolation (S-Curve)
  const lightFactor = normT * normT * (3.0 - 2.0 * normT);

  // Warmth factor: peaks at sunset / sunrise (golden hour / alpenglow) around 0 deg altitude
  // Gaussian bell curve centered around +0.5 deg with sigma ~ 3.5 deg
  const warmthDist = (altitude - 0.5) / 3.5;
  const warmthFactor = Math.max(0.0, Math.min(1.0, Math.exp(-0.5 * warmthDist * warmthDist)));

  // Solar Phase Classification & Iconography
  let phase = 'day';
  let icon = '☀️';
  let label = 'Tag';

  if (altitude > 6.0) {
    phase = 'day';
    icon = '☀️';
    label = 'Tag';
  } else if (altitude > 0.0) {
    phase = 'golden-hour';
    icon = '🌅';
    label = 'Goldene Stunde';
  } else if (altitude > -6.0) {
    phase = 'civil-twilight';
    icon = '🌅';
    label = 'Dämmerung';
  } else if (altitude > -12.0) {
    phase = 'nautical-twilight';
    icon = '🌙';
    label = 'Dämmerung';
  } else {
    phase = 'night';
    icon = '🌙';
    label = 'Nacht';
  }

  return {
    altitude,
    subSolarLat,
    subSolarLon,
    lightFactor,
    warmthFactor,
    phase,
    icon,
    label
  };
}

/**
 * UV index for a clear sky from the sun's elevation (Madronich 2007, 330 DU ozone as in the mid-latitudes), +8 % per
 * 1000 m, reduced by cloud cover. Only used when a provider delivers no UV value of its own.
 */
export function estimateUvIndex(dateOrTimestampMs, lat, lon, elevationM = 0, cloudPct = 0) {
  const { altitude } = getSolarPosition(dateOrTimestampMs, lat, lon);
  if (!(altitude > 0)) return 0;
  const clear = 11.1 * Math.pow(Math.sin(altitude * Math.PI / 180), 2.42) * (1 + 0.08 * Math.max(0, elevationM) / 1000);
  return Math.round(clear * uvCloudFactor(cloudPct) * 10) / 10;
}

/** Cloud reduction of UV (Kasten & Czeplak form). */
export function uvCloudFactor(cloudPct) {
  return 1 - 0.75 * Math.pow(Math.max(0, Math.min(100, cloudPct)) / 100, 3.4);
}

/**
 * Generates the geographic coordinates of the Solar Terminator polygon
 * enclosing the nocturnal hemisphere of the Earth.
 *
 * @param {number|Date} dateOrTimestampMs
 * @param {number} stepDeg - Longitude sampling step in degrees (default 3 deg)
 * @returns {Array<[number, number]>} Closed polygon coordinates [[lat, lon], ...]
 */
export function getTerminatorPolygon(dateOrTimestampMs, stepDeg = 3) {
  const solar = getSolarPosition(dateOrTimestampMs, 0, 0);
  const subLatRad = solar.subSolarLat * RAD;
  const subLonDeg = solar.subSolarLon;

  // Prevent divide by zero when sun is exactly on the equator
  let tanSubLat = Math.tan(subLatRad);
  if (Math.abs(tanSubLat) < 1e-7) {
    tanSubLat = (tanSubLat < 0 ? -1e-7 : 1e-7);
  }

  const ring = [];
  const startLon = -180;
  const endLon = 180;

  for (let lon = startLon; lon <= endLon; lon += stepDeg) {
    const deltaLonRad = (lon - subLonDeg) * RAD;
    const tanLat = -Math.cos(deltaLonRad) / tanSubLat;
    let lat = Math.atan(tanLat) * DEG;
    // Clamp to valid range (-85 to +85)
    lat = Math.max(-85.0, Math.min(85.0, lat));
    ring.push([lat, lon]);
  }

  // Enclose the dark hemisphere around the appropriate pole:
  // When subLat < 0 (Sun in Southern hemisphere): North pole is dark (lat = +85)
  // When subLat >= 0 (Sun in Northern hemisphere): South pole is dark (lat = -85)
  const darkPoleLat = subLatRad < 0 ? 85.0 : -85.0;

  ring.push([darkPoleLat, 180]);
  ring.push([darkPoleLat, -180]);
  ring.push(ring[0]);

  return ring;
}

/**
 * Returns RGBA color styles for the ambient lighting shader.
 *
 * @param {object} solar - Solar position object from getSolarPosition
 * @returns {object} { overlayColor, tileBrightness, tileContrast, tileSaturate }
 */
export function getSolarAtmosphereStyle(solar) {
  const lf = solar.lightFactor; // 1.0 (Day) -> 0.0 (Night)
  const wf = solar.warmthFactor; // 0.0 -> 1.0 (Twilight)

  // Darkness overlay opacity: 0 at full day, up to 0.68 at deep night
  const nightOpacity = (1.0 - lf) * 0.68;

  // Warmth overlay: golden glow during sunrise/sunset
  const warmthOpacity = wf * 0.26;

  // Tile filter adjustments for crisp day/night balance
  // Brightness: 1.0 (day) down to 0.62 (night)
  const tileBrightness = 0.62 + 0.38 * lf;
  // Contrast: 1.0 (day) to 1.15 (night) for better radar/label contrast
  const tileContrast = 1.0 + 0.15 * (1.0 - lf);
  // Saturation: slight boost in golden hour, slightly desaturated at night
  const tileSaturate = 0.85 + 0.15 * lf + 0.20 * wf;

  return {
    lightFactor: lf,
    warmthFactor: wf,
    nightOpacity,
    warmthOpacity,
    tileBrightness,
    tileContrast,
    tileSaturate,
    overlayColor: `rgba(6, 12, 26, ${nightOpacity.toFixed(3)})`,
    warmthColor: `rgba(255, 140, 50, ${warmthOpacity.toFixed(3)})`
  };
}

/**
 * DYNAMISCHE PHYSIKALISCHE HARMONISIERUNG VON SONNENSCHEIN & NIEDERSCHLAG
 *
 * Berechnet die thermodynamisch und strahlungsphysikalisch exakte Sonnenscheindauer
 * pro Stunde unter Berücksichtigung von Konvektion, Sonnenhöhe, Schauerdauer
 * und Wolkenschichten. Verhindert Gitter-Diskrepanzen wie "60 min Sonne bei 1.1 l Regen".
 *
 * @param {object} params
 * @param {number} params.hour - Stunde (0-23)
 * @param {number} params.rawSunHours - Rohe Sonnenscheindauer in Stunden (0.0 bis 1.0)
 * @param {number} params.precipMm - Niederschlagsmenge in mm
 * @param {number} params.weatherCode - WMO Wettercode
 * @param {number} [params.cloudCoverTotal=50] - Gesamtbewölkung in %
 * @param {number} [params.cloudCoverLow=30] - Tiefe Bewölkung in %
 * @param {number} [params.cloudCoverMid=15] - Mittelhohe Bewölkung in %
 * @param {number} [params.cloudCoverHigh=10] - Hohe Bewölkung in %
 * @param {string} [params.sunriseStr='07:30'] - Sonnenaufgang HH:MM
 * @param {string} [params.sunsetStr='16:45'] - Sonnenuntergang HH:MM
 * @param {number} [params.windSpeedKmh=20] - Windgeschwindigkeit in km/h
 * @returns {number} Harmoniserte Sonnenscheindauer in Stunden (0.0 bis 1.0)
 */
export function calculateAccurateSolarDuration({
  hour,
  rawSunHours = 0,
  precipMm = 0,
  weatherCode = 0,
  cloudCoverTotal = 50,
  cloudCoverLow = 30,
  cloudCoverMid = 15,
  cloudCoverHigh = 10,
  sunriseStr = '07:30',
  sunsetStr = '16:45',
  windSpeedKmh = 20
}) {
  const rawSunMinutes = Math.max(0, Math.min(60, (Number(rawSunHours) || 0) * 60));

  // 1. Astronomisches Zeitfenster (S_astro) in Minuten berechnen
  let riseDec = 7.5;
  let setDec = 16.75;
  if (sunriseStr && typeof sunriseStr === 'string' && sunriseStr.includes(':')) {
    const parts = sunriseStr.split(':').map(Number);
    if (!isNaN(parts[0]) && !isNaN(parts[1])) riseDec = parts[0] + (parts[1] / 60);
  }
  if (sunsetStr && typeof sunsetStr === 'string' && sunsetStr.includes(':')) {
    const parts = sunsetStr.split(':').map(Number);
    if (!isNaN(parts[0]) && !isNaN(parts[1])) setDec = parts[0] + (parts[1] / 60);
  }

  // Liegt die Stunde komplett vor Sonnenaufgang oder nach Sonnenuntergang?
  if (hour < Math.floor(riseDec) || hour > Math.floor(setDec)) {
    return 0.0;
  }

  // Randstunden am Auf- und Untergang exakt minutengenau deckeln
  let astroMaxMin = 60;
  if (hour === Math.floor(riseDec)) {
    astroMaxMin = Math.max(0, Math.min(60, Math.round((1 - (riseDec - hour)) * 60)));
  } else if (hour === Math.floor(setDec)) {
    astroMaxMin = Math.max(0, Math.min(60, Math.round((setDec - hour) * 60)));
  }
  if (astroMaxMin <= 0) return 0.0;

  // 2. Trocken (kein nennenswerter Niederschlag): Astronomische Obergrenze beachten
  const pMm = Number(precipMm) || 0;
  if (pMm <= 0.05) {
    return Number((Math.min(rawSunMinutes, astroMaxMin) / 60).toFixed(2));
  }

  // 3. Stratiformer Landregen & Nieselregen (WMO 51-67): Dichte Wolkenschichten löschen Direktstrahlung aus
  const wCode = Number(weatherCode) || 0;
  const isStratiform = (wCode >= 51 && wCode <= 67);
  if (isStratiform) {
    if (cloudCoverLow >= 65 || pMm >= 0.35) {
      return 0.0;
    }
    const skyClearance = Math.max(0, 1 - (cloudCoverLow / 100));
    const stratMin = Math.min(rawSunMinutes, astroMaxMin * skyClearance * 0.2);
    return Number((stratMin / 60).toFixed(2));
  }

  // 4. Konvektiver Schauerregen (WMO 80-84, 95-99 oder Schauerwetter)
  // Reale, dynamische Schauer-Regenrate nach Marshall-Palmer (in mm/h)
  const rainRate = Math.max(4.0, 3.0 + 5.5 * Math.sqrt(pMm));
  const rainDurationHours = pMm / rainRate; // Reale Kerndauer des Schauers

  // Sonnenhöhe nähern (mittags höher, morgens/abends flacher)
  const daySpan = Math.max(1, setDec - riseDec);
  const fracDay = Math.max(0, Math.min(1, (hour + 0.5 - riseDec) / daySpan));
  const sunElevationDeg = Math.max(6, 25 * Math.sin(Math.PI * fracDay));
  const sunElevationRad = (sunElevationDeg * Math.PI) / 180;

  // Schatten-Hülle der Schauerwolke (Projektion + Eisschirm/Amboss)
  const windFactor = Math.sqrt(Math.max(8, Number(windSpeedKmh) || 20) / 15);
  const shadowMultiplier = 1 + (1.6 / (Math.tan(sunElevationRad) * windFactor));
  const shadowDurationHours = Math.min(1.0, rainDurationHours * shadowMultiplier);
  const shadowDurationMin = shadowDurationHours * 60;

  // Nicht-konvektive Umgebungsbewölkung außerhalb der Schauerzelle
  const cldAmbientLow = Math.max(0, cloudCoverLow - (pMm > 0 ? 30 : 0));
  const bgObstruction = (1.0 * (cldAmbientLow / 100)) + (0.35 * (cloudCoverMid / 100)) + (0.05 * (cloudCoverHigh / 100));
  const bgClearFactor = Math.max(0.20, Math.min(1.0, 1 - bgObstruction));

  // Dynamisch verbleibendes Sonnenzeit-Budget in den Lücken zwischen den Schauern
  const availableClearMin = Math.max(0, astroMaxMin - shadowDurationMin);
  const dynamicSunMin = Math.round(availableClearMin * bgClearFactor);

  // Physikalischer Wahrheitswert: Niemals mehr Sonnenzeit als die Himmelsgeometrie zulässt
  const finalMin = Math.min(rawSunMinutes, dynamicSunMin);
  return Number((finalMin / 60).toFixed(2));
}


