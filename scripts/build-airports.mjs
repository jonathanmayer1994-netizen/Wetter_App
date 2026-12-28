/**
 * Baut data/airports.js: Flughäfen mit laufenden Wettermeldungen (METAR) aus dem Stationsverzeichnis des Iowa Environmental Mesonet.
 * Nur bei Bedarf von Hand starten; die Liste ändert sich selten. Deutschland, Österreich und die Schweiz haben eigene, dichtere Messnetze.
 */
import fs from 'node:fs';

const LIST_URL = 'https://mesonet.agron.iastate.edu/sites/networks.php?network=_ALL_&format=csv&nohtml=on';
const OWN_NETWORK = /^(DE|AT|CH|LI)__ASOS$/;

/** CSV-Zeile mit Namen in Anführungszeichen */
const cells = (line) => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1].replace(/^"|"$/g, '').replaceAll('""', '"'));

/** "NEW YORK/JF KENNEDY" → "New York/Jf Kennedy", ohne Kürzel der Messanlage */
function readable(raw) {
  const name = raw.replace(/\((ASOS|AWOS)\)|[|;`\\]/g, ' ').replace(/\bINTL\b/gi, 'International').replace(/\bARPT\b/gi, 'Airport').replace(/\s+/g, ' ').trim();
  const letters = name.replace('International', '').replace('Airport', '');
  return letters === letters.toUpperCase() ? name.toLowerCase().replace(/(^|[\s\-/(.])(\p{L})/gu, (_, before, letter) => before + letter.toUpperCase()) : name;
}

const csv = process.argv[2] ? fs.readFileSync(process.argv[2], 'utf8') : await (await fetch(LIST_URL)).text();
const [head, ...lines] = csv.split('\n').filter(Boolean);
const columns = cells(head.trim());
const seen = new Map();
for (const line of lines) {
  const row = Object.fromEntries(cells(line.trim()).map((value, i) => [columns[i], value]));
  const [lat, lon, elevation] = [row.lat, row.lon, row.elev].map(Number);
  if (!/ASOS$/.test(row.iem_network) || OWN_NETWORK.test(row.iem_network) || row.endts || !/^[A-Z0-9]{3,4}$/.test(row.stid)) continue;
  if (![lat, lon, elevation].every(Number.isFinite) || row.elev === '' || elevation < -430 || (lat === 0 && lon === 0)) continue;
  seen.set(row.stid, [row.stid, lat.toFixed(3), lon.toFixed(3), Math.round(elevation), readable(row.station_name)].join('|'));
}
const list = [...seen.values()].sort();
fs.writeFileSync('data/airports.js', `/**
 * BEST WEATHER — Flughäfen mit laufenden Wettermeldungen: Kennung | Breite | Länge | Höhe in m | Name
 * Quelle: Stationsverzeichnis des Iowa Environmental Mesonet. Nicht von Hand ändern, sondern mit scripts/build-airports.mjs neu bauen.
 */
export const AIRPORTS = \`${list.join('\n')}\`;
`);
console.log(`✓ ${list.length} Flughäfen, ${Math.round(fs.statSync('data/airports.js').size / 1024)} KB`);
