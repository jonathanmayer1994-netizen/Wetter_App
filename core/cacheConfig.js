/**
 * BEST WEATHER — Central Cache & Quota Configuration (Single Source of Truth)
 * Note: sw.js is a classic worker and mirrors these limits; tests/cacheConfig.test.js
 * enforces parity between core/cacheConfig.js and sw.js.
 */

export const CACHE_CONFIG = Object.freeze({
  staticTileCacheName: 'best-weather-static-tiles-v1',
  terrariumTileCacheName: 'best-weather-terrarium-tiles-v1',
  radarTileCacheName: 'best-weather-radar-tiles-v1',
  apiCacheName: 'best-weather-api-v1',
  offlineDataCaches: Object.freeze([
    'best-weather-static-tiles-v1',
    'best-weather-terrarium-tiles-v1',
    'best-weather-radar-tiles-v1',
    'best-weather-api-v1'
  ]),
  maxStaticTiles: 480,
  maxTerrariumTiles: 64,
  maxRadarTiles: 80,
  maxApiEntries: 30,
  maxIdbMapTiles: 480,
  maxIdbWeatherEntries: 80,
  maxVerificationEntries: 120,
  maxHttpL2TotalChars: 1_000_000,
  maxHttpL2Entries: 60,
  httpL2IndexKey: 'bw_http_l2_index_v1',
  httpL2KeyPrefix: 'bw_http_l2_'
});
