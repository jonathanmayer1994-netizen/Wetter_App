/**
 * BEST WEATHER — Bekannte Gipfel und Orte als Vorschläge
 * @type {import('../core/contracts.js').Place[]}
 */
export const KNOWN_PLACES = [
  { name: 'Zugspitze', lat: 47.4211, lon: 10.9853, elevation: 2962, isMountain: true, country: 'Deutschland' },
  { name: 'Matterhorn', lat: 45.9763, lon: 7.6586, elevation: 4478, isMountain: true, country: 'Schweiz' },
  { name: 'Großglockner', lat: 47.0745, lon: 12.6939, elevation: 3798, isMountain: true, country: 'Österreich' },
  { name: 'Nebelhorn', lat: 47.4215, lon: 10.3418, elevation: 2224, isMountain: true, country: 'Deutschland' },
  { name: 'München', lat: 48.1371, lon: 11.5754, elevation: 519, isMountain: false, country: 'Deutschland' },
  { name: 'Innsbruck', lat: 47.2627, lon: 11.3945, elevation: 574, isMountain: false, country: 'Österreich' }
];
