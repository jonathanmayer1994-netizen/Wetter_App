/**
 * BEST WEATHER — Alpine Webcams als Links
 *
 * Bilder werden bewusst nicht eingebunden, dafür ist eine Erlaubnis der Betreiber nötig. Standort, Höhe und
 * Blickrichtung nach Angaben von foto-webcam.eu und zermatt.ch (Stand Dezember 2026).
 */

import { calculateHaversineDistanceKm } from '../core/domUtils.js';

const FOTO_WEBCAM = 'foto-webcam.eu';
const cam = (id, title, elevation, view, lat, lon) => ({ id, title, elevation, view, lat, lon, url: `https://www.foto-webcam.eu/webcam/${id}/`, provider: FOTO_WEBCAM });

const WEBCAMS = Object.freeze([
  cam('nebelhorn', 'Nebelhorn, Gipfelstation', 2224, 'Südosten', 47.4217, 10.3425),
  cam('fellhorn', 'Fellhorn, Gipfelstation', 1967, 'Südosten', 47.3481, 10.2162),
  cam('zugspitze', 'Zugspitze, Gipfel', 2962, 'Osten', 47.4208, 10.9847),
  cam('zugspitze-sued', 'Zugspitze, Zugspitzplatt', 2970, 'Süden', 47.4208, 10.9847),
  cam('zugspitze-nord', 'Zugspitze, Blick nach Norden', 2962, 'Norden', 47.4215, 10.9855),
  cam('windbeutelbaron', 'Obersalzberg, Blick zum Watzmann', 950, 'Westen', 47.6135, 13.0179),
  cam('jenner-ost', 'Jenner, Blick zum Hohen Brett', 1800, 'Nordosten', 47.5756, 13.0247),
  cam('jenner-sued', 'Jenner, Steinernes Meer', 1800, 'Süden', 47.5756, 13.0247),
  cam('freiwandeck', 'Freiwandeck, Blick zum Großglockner', 2755, 'Westen', 47.0782, 12.7564),
  cam('glocknerwinkel', 'Glocknerwinkel bei Kals', 1920, 'Norden', 47.0218, 12.6896),
  cam('heiligenblut', 'Heiligenblut, Blick zum Großglockner', 1490, 'Nordwesten', 47.0210, 12.8773),
  cam('wendelstein-ost', 'Wendelstein, Bergstation', 1724, 'Südosten', 47.7018, 12.0120),
  cam('wendelstein-west', 'Wendelstein, Bergstation', 1724, 'Westen', 47.7018, 12.0118),
  cam('innsbruck', 'Seegrube über Innsbruck', 1945, 'Süden', 47.3056, 11.3779),
  cam('kronplatz', 'Kronplatz, Tauferer Tal', 2275, 'Norden', 46.7405, 11.9592),
  cam('ritten', 'Ritten bei Bozen', 1420, 'Südosten', 46.5638, 11.4137),
  cam('simonyhuette', 'Dachstein, Simonyhütte', 2250, 'Süden', 47.5007, 13.6244),
  { id: 'zermatt', title: 'Webcams in Zermatt', elevation: null, view: '', lat: 46.0207, lon: 7.7491, url: 'https://www.zermatt.ch/Webcams', provider: 'zermatt.ch' }
]);

const REACH_KM = 40;

/** Webcams im Umkreis, die nächsten zuerst; leer, wenn es dort keine gibt. */
export function webcamsNear(lat, lon, limit = 4) {
  return WEBCAMS.map((c) => ({ ...c, distanceKm: calculateHaversineDistanceKm(lat, lon, c.lat, c.lon) }))
    .filter((c) => c.distanceKm <= REACH_KM)
    .sort((a, b) => a.distanceKm - b.distanceKm)
    .slice(0, limit);
}
