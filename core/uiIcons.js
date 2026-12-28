/**
 * BEST WEATHER — Gezeichnete Symbole statt Emojis
 *
 * Ein Beobachter ersetzt Emojis in sichtbarem Text durch Symbole, die auf jedem Gerät gleich aussehen, und
 * hält Zahl und Einheit zusammen („100 %“ bricht nicht um). Eingabefelder, Attribute und Datenwerte bleiben
 * unberührt.
 */

/** Farben aus styles/tokens.css, damit die Symbole auch im hellen Design gut zu sehen sind */
const C = Object.fromEntries(
  ['ice', 'iceLight', 'water', 'sun', 'amber', 'mint', 'green', 'red', 'coral', 'slate', 'muted', 'purple', 'moon', 'moonShade'].map((name) => [name, `var(--ic-${name.toLowerCase()})`])
);

/** Ein Symbol auf einem Feld von 24 × 24 */
const ic = (color, body) =>
  `<svg class="bw-i2-svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="${color}" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" style="color:${color}" aria-hidden="true">${body}</svg>`;

const CLOUD = (col = C.iceLight) =>
  `<path d="M6.6 15.2h10.2a3.4 3.4 0 0 0 .35-6.78A4.7 4.7 0 0 0 7.2 9.2a3.5 3.5 0 0 0-.6 6Z" fill="${col}" fill-opacity="0.22" stroke="${col}"/>`;

/** Sonne hinter einer Wolke: Gezeichnet ist nur der sichtbare Teil, damit sie nicht durch die Wolke scheint. */
const SUN_AND_CLOUD = (arc, rays, cloud) =>
  `<path d="${arc}" fill="${C.sun}" fill-opacity="0.28" stroke="${C.sun}"/><path d="${rays}" stroke="${C.sun}"/><path d="${cloud}" fill="${C.iceLight}" fill-opacity="0.24" stroke="${C.iceLight}"/>`;

/** Mondscheibe mit ihrem beleuchteten Teil */
const MOON = (lit = '') =>
  ic(C.slate, `<circle cx="12" cy="12" r="8" fill="${C.moonShade}"/>${lit && `<path d="${lit}" fill="${C.moon}" stroke="none"/>`}<circle cx="12" cy="12" r="8"/>`);

const MAP = {
  // --- Wetter und Himmel ---
  '☀': ic(C.sun, `<circle cx="12" cy="12" r="4.4" fill="${C.sun}" fill-opacity="0.28"/><path d="M12 2.8v2.1M12 19.1v2.1M2.8 12h2.1M19.1 12h2.1M5.5 5.5l1.5 1.5M17 17l1.5 1.5M18.5 5.5L17 7M7 17l-1.5 1.5"/>`),
  '🌤': ic(C.sun, SUN_AND_CLOUD('M10.53 11.19A4 4 0 1 1 12.51 13.23', 'M9.75 5.15L8.61 4.01M14.2 3.3V1.7M18.65 5.15l1.14-1.14M20.5 9.6h1.6M18.65 14.05l1.14 1.14', 'M4.56 19.63h6.73a2.24 2.24 0 0 0 .23-4.47 3.1 3.1 0 0 0-6.57.51 2.31 2.31 0 0 0-.39 3.96Z')),
  '⛅': ic(C.sun, SUN_AND_CLOUD('M13.03 7.56A3 3 0 1 1 16.05 11', 'M12.54 4.54l-.99-.99M16 3.1V1.7M19.46 4.54l.99-.99M20.9 8h1.4M19.46 11.46l.99.99', 'M5.17 18.88h9.39a3.13 3.13 0 0 0 .32-6.23 4.32 4.32 0 0 0-9.16.71 3.22 3.22 0 0 0-.55 5.52Z')),
  '☁': ic(C.slate, `<path d="M6.5 17.2h10.8a3.7 3.7 0 0 0 .35-7.38A5.1 5.1 0 0 0 7.1 10.6a3.8 3.8 0 0 0-.6 6.6Z" fill="${C.slate}" fill-opacity="0.22"/>`),
  '🌦': ic(C.ice, `${SUN_AND_CLOUD('M13.5 6.65A2.9 2.9 0 1 1 15.43 9.53', 'M13.08 3.48l-.92-.92M16.4 2.1V.9M19.72 3.48l.92-.92M21.1 6.8h1.3M19.72 10.12l.92.92', 'M5.08 16.67h8.77a2.92 2.92 0 0 0 .3-5.83 4.04 4.04 0 0 0-8.56.67 3.01 3.01 0 0 0-.51 5.16Z')}<path d="M7.6 19.3l-.9 2.6M12 19.3l-.9 2.6" stroke="${C.water}"/>`),
  '🌧': ic(C.ice, `${CLOUD(C.iceLight)}<path d="M8.8 17.8l-1 2.9M12.6 17.8l-1 2.9M16.4 17.8l-1 2.9" stroke="${C.water}"/>`),
  '🌧❄': ic(C.ice, `${CLOUD(C.iceLight)}<path d="M8.4 17.1l-.8 2.3M15.8 17.1l-.8 2.3" stroke="${C.water}"/><path d="M12.1 17.1l-.6 1.8" stroke="${C.ice}"/><path d="M6.2 21.3h11.6" stroke="${C.iceLight}" stroke-width="1.35" opacity="0.8"/><path d="M12 19.6l1.3 1.3-1.3 1.3-1.3-1.3Z" fill="${C.iceLight}" fill-opacity="0.9" stroke="none"/>`),
  '⛈': ic(C.amber, `${CLOUD(C.slate)}<path d="M12.8 14.5l-2.4 4h2.1l-1 3.3 3.5-4.5h-2.1l1.2-2.8Z" fill="${C.amber}" fill-opacity="0.32" stroke="${C.amber}"/>`),
  '🌩': ic(C.amber, `${CLOUD(C.slate)}<path d="M13.2 13.2l-2.8 4.6h2.6l-1.2 3.7 4-5.2h-2.5l1.5-3.1Z" fill="${C.amber}" fill-opacity="0.32" stroke="${C.amber}"/>`),
  '🌨': ic(C.iceLight, `${CLOUD(C.iceLight)}<circle cx="8.6" cy="18.6" r="1.2" fill="${C.ice}" stroke="none"/><circle cx="12.4" cy="20.2" r="1.2" fill="${C.iceLight}" stroke="none"/><circle cx="16" cy="18.6" r="1.2" fill="${C.ice}" stroke="none"/>`),
  '🌫': ic(C.muted, `<path d="M4 9h16M6 13h12M4 17h14" stroke-opacity="0.85"/><path d="M7 13h10" stroke="${C.iceLight}" stroke-opacity="0.5"/>`),
  '🌬': ic(C.ice, `<path d="M3 8.5h11.5a2.5 2.5 0 1 0-2.5-2.5M3 13h15a2.5 2.5 0 1 1-2.5 2.5M3 17.5h8.5" stroke="${C.ice}"/>`),
  '💨': ic(C.ice, `<path d="M3 9h11.2a2.4 2.4 0 1 0-2.4-2.4M3 13.2h15.2a2.3 2.3 0 1 1-2.3 2.3M3 17.5h8.2"/>`),
  '🌪': ic(C.iceLight, `<path d="M4 6h16M6 10h12M8.5 14h7M10.5 18h3.5M12 21h1"/>`),
  '⚡': ic(C.amber, `<path d="M13 2.5L4.8 13.5H11l-1 8 9.2-11H13l1-8Z" fill="${C.amber}" fill-opacity="0.28"/>`),
  '❄': ic(C.ice, `<path d="M12 2.5v19M2.5 12h19M5.3 5.3l13.4 13.4M18.7 5.3L5.3 18.7"/>`),
  '🧊': ic(C.ice, `<path d="M12 3l7.5 4.2v9.6L12 21l-7.5-4.2V7.2L12 3Z" fill="${C.ice}" fill-opacity="0.22"/><path d="M12 12l7.5-4.8M12 12v9M12 12L4.5 7.2"/>`),
  '💧': ic(C.water, `<path d="M12 3s6.4 7 6.4 11.4a6.4 6.4 0 0 1-12.8 0C5.6 10 12 3 12 3Z" fill="${C.water}" fill-opacity="0.26"/>`),
  '🌡': ic(C.red, `<path d="M14 14.2V5a2 2 0 0 0-4 0v9.2a4 4 0 1 0 4 0Z" fill="${C.red}" fill-opacity="0.24"/><circle cx="12" cy="17.2" r="1.5" fill="${C.red}" stroke="none"/>`),
  '🥵': ic(C.coral, `<circle cx="12" cy="12" r="8.5" fill="${C.coral}" fill-opacity="0.22"/><path d="M8.6 9.8l1.8.7M15.4 9.8l-1.8.7M9 15.6c1.9-1.5 4.1-1.5 6 0"/>`),

  // --- Sonne, Mond, Mondphasen ---
  '🌅': ic(C.sun, `<path d="M12 3v3M5.6 6.6l1.5 1.5M18.4 6.6l-1.5 1.5M3 16h18M7 20h10"/><path d="M7.5 16a4.5 4.5 0 0 1 9 0" fill="${C.sun}" fill-opacity="0.28"/>`),
  '🌇': ic(C.amber, `<path d="M3 16h18M7 20h10"/><path d="M7.5 16a4.5 4.5 0 0 1 9 0" fill="${C.amber}" fill-opacity="0.28"/><path d="M12 5v4m-2.5-2L12 9.5 14.5 7"/>`),
  '🌌': ic(C.purple, `<circle cx="12" cy="12" r="8.5" fill="${C.purple}" fill-opacity="0.18"/><path d="M9 8l.4 1.2L10.6 9.6l-1.2.4L9 11.2l-.4-1.2L7.4 9.6l1.2-.4Z" fill="${C.sun}" stroke="none"/><circle cx="15.5" cy="14" r="1.1" fill="${C.iceLight}" stroke="none"/>`),
  '🌙☁': ic(C.iceLight, `<path d="M21.22 6.42A3.31 3.31 0 0 1 16.8 2a3.5 3.5 0 1 0 4.42 4.42Z" fill="${C.sun}" fill-opacity="0.26" stroke="${C.sun}"/><path d="M5.17 18.88h9.39a3.13 3.13 0 0 0 .32-6.23 4.32 4.32 0 0 0-9.16.71 3.22 3.22 0 0 0-.55 5.52Z" fill="${C.iceLight}" fill-opacity="0.24"/>`),
  '🌙': ic(C.iceLight, `<path d="M19 14.6A7.2 7.2 0 0 1 9.4 5a7.6 7.6 0 1 0 9.6 9.6Z" fill="${C.iceLight}" fill-opacity="0.26"/>`),
  '🌑': MOON(),
  '🌒': MOON('M12 4a8 8 0 0 1 0 16 4.5 8 0 0 0 0-16Z'),
  '🌓': MOON('M12 4a8 8 0 0 1 0 16Z'),
  '🌔': MOON('M12 4a8 8 0 0 1 0 16 4.5 8 0 0 1 0-16Z'),
  '🌕': MOON('M12 4a8 8 0 0 1 0 16 8 8 0 0 1 0-16Z'),
  '🌖': MOON('M12 4a8 8 0 0 0 0 16 4.5 8 0 0 0 0-16Z'),
  '🌗': MOON('M12 4a8 8 0 0 0 0 16Z'),
  '🌘': MOON('M12 4a8 8 0 0 0 0 16 4.5 8 0 0 1 0-16Z'),

  // --- Natur, Luft, Pollen ---
  '🌿': ic(C.mint, `<path d="M19.5 4.5C11 4.5 5 8.5 5 17c0 1.2.2 2 .2 2s.8.2 2 .2c8.5 0 12.3-6 12.3-14.7Z" fill="${C.mint}" fill-opacity="0.24"/><path d="M5.5 18.5L14 10"/>`),
  '🌱': ic(C.mint, `<path d="M12 20.5V11M12 13.5c0-3.4-2.4-5.8-7-5.8 0 4 2.6 5.8 7 5.8ZM12 11c0-4 2.6-6.5 7.2-6.5 0 4.4-2.8 6.5-7.2 6.5Z" fill="${C.mint}" fill-opacity="0.24"/>`),
  '🌳': ic(C.green, `<circle cx="12" cy="9.5" r="5.5" fill="${C.green}" fill-opacity="0.24"/><path d="M12 15v5.5M9 20.5h6"/>`),
  '🌾': ic(C.sun, `<path d="M12 20V5M12 11c-2.5 0-4-1.5-4-4 2.5 0 4 1.5 4 4ZM12 15c2.5 0 4-1.5 4-4-2.5 0-4 1.5-4 4Z" fill="${C.sun}" fill-opacity="0.22"/>`),
  '🪴': ic(C.mint, `<path d="M8 14h8l-1 6H9l-1-6Z" fill="${C.muted}" fill-opacity="0.22"/><path d="M12 14V8m0 3c-2.5 0-4-1.5-4-4 2.5 0 4 1.5 4 4Zm0-1c2.5 0 4-1.5 4-4-2.5 0-4 1.5-4 4Z" fill="${C.mint}" fill-opacity="0.24"/>`),
  '🌼': ic(C.sun, `<circle cx="12" cy="12" r="3" fill="${C.amber}" fill-opacity="0.38"/><circle cx="12" cy="6.5" r="2.2" fill="${C.sun}" fill-opacity="0.2"/><circle cx="17.2" cy="10.2" r="2.2" fill="${C.sun}" fill-opacity="0.2"/><circle cx="15.2" cy="16.4" r="2.2" fill="${C.sun}" fill-opacity="0.2"/><circle cx="8.8" cy="16.4" r="2.2" fill="${C.sun}" fill-opacity="0.2"/><circle cx="6.8" cy="10.2" r="2.2" fill="${C.sun}" fill-opacity="0.2"/>`),

  // --- Berge, Stadt, Karte, Ort ---
  '🏔': ic(C.iceLight, `<path d="M2.5 19l6.5-11 4 6.2 2.8-4.2L21.5 19h-19Z" fill="${C.iceLight}" fill-opacity="0.22"/><path d="M7.3 10.9L9 8l1.9 2.9"/>`),
  '⛰': ic(C.slate, `<path d="M3 19l7-12 4.5 7.5 2-3.2L21 19H3Z" fill="${C.slate}" fill-opacity="0.2"/>`),
  '🗻': ic(C.iceLight, `<path d="M3 19l7-12h4l7 12H3Z" fill="${C.iceLight}" fill-opacity="0.22"/>`),
  '🏙': ic(C.muted, `<path d="M4 20V8l6-2v14M10 20V4l6 2v14M16 20v-9l4 1.5V20M2 20h20" fill="${C.muted}" fill-opacity="0.18"/>`),
  '🛣': ic(C.muted, `<path d="M7 20L10 4M17 20L14 4M12 7v2M12 12v2M12 17v2"/>`),
  '🗺': ic(C.ice, `<polygon points="3 6.2 9 4 15 6.4 21 4.2 21 17.8 15 20 9 17.6 3 19.8" fill="${C.ice}" fill-opacity="0.16"/><line x1="9" y1="4" x2="9" y2="17.6"/><line x1="15" y1="6.4" x2="15" y2="20"/>`),
  '🧭': ic(C.ice, `<circle cx="12" cy="12" r="8.5" fill="${C.ice}" fill-opacity="0.18"/><polygon points="15.5 8.5 13.4 13.4 8.5 15.5 10.6 10.6 15.5 8.5" fill="${C.ice}" fill-opacity="0.34"/>`),
  '📍': ic(C.ice, `<path d="M12 21s-6.5-5.6-6.5-10.5a6.5 6.5 0 1 1 13 0C18.5 15.4 12 21 12 21Z" fill="${C.ice}" fill-opacity="0.24"/><circle cx="12" cy="10.5" r="2.1" fill="${C.ice}" stroke="none"/>`),
  '🏁': ic(C.slate, `<path d="M6 21V4m0 0h11v8H6" fill="${C.slate}" fill-opacity="0.2"/><path d="M9.5 4v8M13 4v8M6 8h11" stroke-width="1.2"/>`),
  '🌐': ic(C.ice, `<circle cx="12" cy="12" r="8.5" fill="${C.ice}" fill-opacity="0.16"/><ellipse cx="12" cy="12" rx="4" ry="8.5"/><path d="M3.8 9h16.4M3.8 15h16.4"/>`),

  // --- Sport ---
  '🚴': ic(C.ice, `<circle cx="6.5" cy="16.5" r="3.2" fill="${C.ice}" fill-opacity="0.16"/><circle cx="17.5" cy="16.5" r="3.2" fill="${C.ice}" fill-opacity="0.16"/><path d="M6.5 16.5l4-6.5h4.2l2.8 6.5M10.5 10l2.2 6.5"/>`),
  '🚵': ic(C.ice, `<circle cx="6.5" cy="16.5" r="3.2" fill="${C.ice}" fill-opacity="0.16"/><circle cx="17.5" cy="16.5" r="3.2" fill="${C.ice}" fill-opacity="0.16"/><path d="M6.5 16.5l4-6.5h4.2l2.8 6.5M14.5 6.8l.01 0"/>`),
  '⛷': ic(C.iceLight, `<circle cx="14.5" cy="6.2" r="1.8" fill="${C.iceLight}" fill-opacity="0.35"/><path d="M8 14l4.5-3.5L15 13l-2.5 4M5 19.5l14-4.5"/>`),
  '🥾': ic(C.amber, `<path d="M5 16v-6h5l2 3h4a3 3 0 0 1 3 3v2H5v-2Z" fill="${C.amber}" fill-opacity="0.22"/><path d="M5 18h14"/>`),
  '🏃': ic(C.ice, `<circle cx="14.2" cy="5.8" r="1.8" fill="${C.ice}" fill-opacity="0.36"/><path d="M7.5 11.2l3.8-1.4 3.2 2.2 3-1.2M11.3 9.8L10 14.8l-3.6 4.4M10.3 14.6l4 1.4 2 4.2"/>`),
  '🧗': ic(C.amber, `<circle cx="13" cy="6" r="1.8" fill="${C.amber}" fill-opacity="0.32"/><path d="M5 20V4M9 12l4-2 2.5 3M13 10l-1.5 5-2 4.5M11.5 15l3.5 3.5"/>`),
  '🎒': ic(C.muted, `<rect x="6" y="7" width="12" height="13" rx="3.5" fill="${C.muted}" fill-opacity="0.2"/><path d="M9 7V5.5a3 3 0 0 1 6 0V7M9 14h6"/>`),
  '🧥': ic(C.iceLight, `<path d="M9 4l3 2 3-2 4 3-2 4-1-1v10H8V10l-1 1-2-4 4-3Z" fill="${C.iceLight}" fill-opacity="0.2"/>`),

  // --- Zeit, Auswertung, Bedienung ---
  '⏱': ic(C.ice, `<circle cx="12" cy="13" r="7.5" fill="${C.ice}" fill-opacity="0.2"/><path d="M9.5 3h5M12 3v2.5M12 9.5V13l2.5 1.8M17.5 7.5l1.2-1.2"/>`),
  '⏲': ic(C.ice, `<circle cx="12" cy="12" r="8.5" fill="${C.ice}" fill-opacity="0.18"/><path d="M12 12.5l3.6-4M7 15.5a6 6 0 1 1 10 0"/><circle cx="12" cy="12.5" r="1.3" fill="${C.ice}" stroke="none"/>`),
  '⏸': ic(C.slate, `<path d="M9 5.5v13M15 5.5v13" stroke-width="3"/>`),
  '⏳': ic(C.amber, `<path d="M7 4h10M7 20h10M8 4v3l4 5 4-5V4M8 20v-3l4-5 4 5v3" fill="${C.amber}" fill-opacity="0.2"/>`),
  '📅': ic(C.slate, `<rect x="3.5" y="5" width="17" height="15.5" rx="3" fill="${C.slate}" fill-opacity="0.18"/><path d="M8 3v4M16 3v4M3.5 10h17"/><rect x="8" y="13" width="3" height="3" rx="0.6" fill="${C.ice}" stroke="none"/>`),
  '📊': ic(C.ice, `<rect x="4" y="12" width="3.5" height="8" rx="1" fill="${C.ice}" fill-opacity="0.28"/><rect x="10.2" y="8" width="3.5" height="12" rx="1" fill="${C.mint}" fill-opacity="0.26"/><rect x="16.5" y="4.5" width="3.5" height="15.5" rx="1" fill="${C.sun}" fill-opacity="0.26"/>`),
  '📶': ic(C.ice, `<path d="M4.5 19.5v-3M9.5 19.5v-6.5M14.5 19.5V9M19.5 19.5V4.5" stroke-width="2.4"/>`),
  '🧮': ic(C.ice, `<rect x="4.5" y="3.5" width="15" height="17" rx="2.5" fill="${C.ice}" fill-opacity="0.18"/><path d="M8 7.5h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>`),
  '📂': ic(C.ice, `<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" fill="${C.ice}" fill-opacity="0.2"/>`),
  '📤': ic(C.ice, `<path d="M12 15V4m-4 3.8L12 4l4 3.8M5 13v5.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V13"/>`),
  '📦': ic(C.ice, `<path d="M4 8l8-4.2L20 8v8.2l-8 4.2-8-4.2V8Z" fill="${C.ice}" fill-opacity="0.18"/><path d="M4 8l8 4.2L20 8M12 12.2v8.2M8 5.9l8 4.2"/>`),
  '🔄': ic(C.ice, `<path d="M20 11a8 8 0 0 0-14.2-4.8L4 8m0-4v4h4M4 13a8 8 0 0 0 14.2 4.8L20 16m0 4v-4h-4"/>`),
  '🔍': ic(C.ice, `<circle cx="11" cy="11" r="6.8" fill="${C.ice}" fill-opacity="0.14"/><path d="M20 20l-4.1-4.1"/>`),
  '🔔': ic(C.amber, `<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" fill="${C.amber}" fill-opacity="0.22"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/>`),
  '📡': ic(C.ice, `<circle cx="12" cy="12" r="2" fill="${C.ice}" stroke="none"/><path d="M8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.5 5.5a9.2 9.2 0 0 0 0 13M18.5 5.5a9.2 9.2 0 0 1 0 13"/>`),
  '🔋': ic(C.mint, `<rect x="3" y="7.5" width="16" height="9" rx="2" fill="${C.mint}" fill-opacity="0.2"/><path d="M21 10.5v3"/>`),
  '🎨': ic(C.purple, `<circle cx="12" cy="12" r="8.5" fill="${C.purple}" fill-opacity="0.18"/><circle cx="9" cy="10" r="1.2" fill="${C.ice}" stroke="none"/><circle cx="13" cy="8.5" r="1.2" fill="${C.sun}" stroke="none"/><circle cx="15.5" cy="12" r="1.2" fill="${C.mint}" stroke="none"/>`),
  '💡': ic(C.sun, `<path d="M9 18h6M10 21h4M12 3a6 6 0 0 0-3.6 10.8c.8.6 1.1 1.4 1.1 2.2h5c0-.8.3-1.6 1.1-2.2A6 6 0 0 0 12 3Z" fill="${C.sun}" fill-opacity="0.24"/>`),
  '🔬': ic(C.ice, `<path d="M6 20h12M9 16a5 5 0 0 0 6-7M11 4l4 2-3.5 7-4-2L11 4Z" fill="${C.ice}" fill-opacity="0.2"/>`),
  '🧪': ic(C.mint, `<path d="M9 3h6M10 3v6.5L5.5 18a2 2 0 0 0 1.8 2.9h9.4a2 2 0 0 0 1.8-2.9L14 9.5V3" fill="${C.mint}" fill-opacity="0.22"/>`),
  '🎯': ic(C.coral, `<circle cx="12" cy="12" r="8.5" fill="${C.coral}" fill-opacity="0.14"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1.4" fill="${C.coral}" stroke="none"/>`),
  '⭐': ic(C.sun, `<path d="M12 3.6l2.6 5.3 5.8.85-4.2 4.1 1 5.8L12 16.9l-5.2 2.75 1-5.8-4.2-4.1 5.8-.85L12 3.6Z" fill="${C.sun}" fill-opacity="0.26"/>`),
  '📷': ic(C.slate, `<path d="M4 8.5A2 2 0 0 1 6 6.5h2l1.5-2h5l1.5 2H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z" fill="${C.slate}" fill-opacity="0.18"/><circle cx="12" cy="12.8" r="3.2"/>`),
  '👁': ic(C.iceLight, `<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" fill="${C.iceLight}" fill-opacity="0.16"/><circle cx="12" cy="12" r="2.8" fill="${C.ice}" fill-opacity="0.36"/>`),
  '🛡': ic(C.ice, `<path d="M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6L12 3Z" fill="${C.ice}" fill-opacity="0.2"/>`),

  // --- Zustand ---
  '⚠': ic(C.amber, `<path d="M12 3.5l9.2 16H2.8L12 3.5Z" fill="${C.amber}" fill-opacity="0.24"/><path d="M12 9.5v4.5M12 17h.01"/>`),
  '🚨': ic(C.coral, `<path d="M6 17h12v2.5H6zM7.5 17V11a4.5 4.5 0 0 1 9 0v6" fill="${C.coral}" fill-opacity="0.26"/><path d="M12 2.5v2M5 5.5l1.5 1.5M19 5.5l-1.5 1.5"/>`),
  '🆘': ic(C.coral, `<rect x="3" y="5" width="18" height="14" rx="3.5" fill="${C.coral}" fill-opacity="0.26"/><text x="12" y="14.6" fill="${C.coral}" stroke="none" font-size="7.5" font-weight="800" text-anchor="middle" font-family="-apple-system,sans-serif">SOS</text>`),
  '✅': ic(C.mint, `<circle cx="12" cy="12" r="8.5" fill="${C.mint}" fill-opacity="0.24"/><path d="M8.5 12.5l2.4 2.4 4.8-5.2"/>`),
  '🟢': `<svg class="bw-i2-svg bw-i2-dot" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><circle cx="8" cy="8" r="5" fill="${C.mint}" fill-opacity="0.28" stroke="${C.mint}" stroke-width="1.6"/><circle cx="8" cy="8" r="2.2" fill="${C.mint}"/></svg>`,
};

// Findet jedes hinterlegte Emoji, auch mit angehängtem Darstellungszeichen
const KEYS_ESCAPED = Object.keys(MAP)
  .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const EMOJI_RE = new RegExp(`(?:${KEYS_ESCAPED})\\uFE0F?`, 'g');

const SKIP_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'OPTION', 'SCRIPT', 'STYLE', 'SVG', 'TITLE', 'NOSCRIPT', 'CODE', 'PRE']);

/** Leerzeichen zwischen einer Zahl und ihrer Einheit */
const UNIT_GAP_RE = /(\d) (?=(?:%|mm|cm|km|m|min|h|hPa|Uhr|kg|µg)(?![\wäöüß]))/g;

function shouldSkipNode(node) {
  let el = node.parentElement;
  while (el) {
    if (SKIP_TAGS.has(el.tagName)) return true;
    if (el.classList?.contains('bw-i2-ic')) return true;
    if (el.closest?.('.bw-i2-ic')) return true;
    if (el.isContentEditable) return true;
    el = el.parentElement;
  }
  return false;
}

/**
 * Ersetzt jedes Emoji in sichtbaren Texten unter `root` (Element oder Text) durch das gezeichnete Symbol. Ein zweiter
 * Durchlauf ändert nichts.
 */
function applyI2Icons(root = document.body) {
  if (!root || typeof document === 'undefined') return;
  const targets = [];
  const collect = (node) => {
    const val = node.nodeValue;
    if (!val) return;
    const glued = val.replace(UNIT_GAP_RE, '$1\u00a0');
    if (glued !== val && !shouldSkipNode(node)) node.nodeValue = glued;
    EMOJI_RE.lastIndex = 0;
    if (EMOJI_RE.test(val) && !shouldSkipNode(node)) targets.push(node);
  };
  if (root.nodeType === Node.TEXT_NODE) {
    collect(root);
  } else {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let node;
    while ((node = walker.nextNode())) collect(node);
  }

  for (const textNode of targets) {
    const val = textNode.nodeValue;
    if (!val || !textNode.parentNode) continue;
    EMOJI_RE.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let lastIdx = 0;
    let match;
    while ((match = EMOJI_RE.exec(val)) !== null) {
      if (match.index > lastIdx) {
        frag.appendChild(document.createTextNode(val.slice(lastIdx, match.index)));
      }
      const key = match[0].replace(/\uFE0F/g, '');
      const svg = MAP[key];
      if (svg) {
        const span = document.createElement('span');
        span.className = 'bw-i2-ic';
        span.setAttribute('aria-hidden', 'true');
        span.innerHTML = svg;
        frag.appendChild(span);
      } else {
        frag.appendChild(document.createTextNode(match[0]));
      }
      lastIdx = EMOJI_RE.lastIndex;
    }
    if (lastIdx < val.length) {
      frag.appendChild(document.createTextNode(val.slice(lastIdx)));
    }
    textNode.parentNode.replaceChild(frag, textNode);
  }
}

/** @type {MutationObserver | null} */
let observer = null;

function drawChanged(/** @type {MutationRecord[]} */ records) {
  const roots = new Set();
  for (const rec of records) {
    if (rec.type === 'characterData') roots.add(rec.target);
    else rec.addedNodes.forEach((n) => roots.add(n));
  }
  for (const node of roots) {
    if (node.isConnected && (node.nodeType === Node.TEXT_NODE || node.nodeType === Node.ELEMENT_NODE)) applyI2Icons(node);
  }
  // Die eigenen Ersetzungen müssen nicht noch einmal geprüft werden
  observer?.takeRecords();
}

/**
 * Zeichnet die Symbole der letzten Änderungen sofort statt erst nach dem laufenden Skript. Nötig vor dem Messen: Das Emoji des
 * Systems ist je nach Gerät breiter als das Symbol, eine Zeile kann damit umbrechen und die Höhe stimmt nicht.
 */
export function drawPendingIcons() {
  if (observer) drawChanged(observer.takeRecords());
}

/**
 * Ersetzt einmal alles und danach jede Änderung. Der MutationObserver läuft, bevor der Browser zeichnet, deshalb ist das
 * Emoji des Systems nie zu sehen.
 */
export function startI2IconEngine() {
  if (observer || typeof document === 'undefined') return;

  applyI2Icons(document.body);

  if (typeof MutationObserver === 'undefined') return;
  observer = new MutationObserver(drawChanged);
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });
}

const _lastIconText = new WeakMap();

/** Gezeichnetes Symbol für gefrierenden Regen (Regenwolke mit Tropfen und Eisschicht am Boden). */
export const FREEZING_RAIN_SVG = MAP['🌧❄'];

/**
 * Setzt Text mit Symbolen nur bei echter Änderung. Für Stellen, die pro Bild aktualisiert werden:
 * Dort würde sonst jedes Mal das fertige Symbol verworfen und neu gebaut.
 * @param {HTMLElement | null} el
 * @param {string} text
 */
export function setIconText(el, text) {
  if (!el || _lastIconText.get(el) === text) return;
  _lastIconText.set(el, text);
  el.textContent = text;
}
