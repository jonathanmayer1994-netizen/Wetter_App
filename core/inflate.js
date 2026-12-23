/**
 * BEST WEATHER — Minimal zlib/DEFLATE decoder (RFC 1950/1951)
 * Used for the Bright Sky radar grid. `DecompressionStream` is only available from
 * iOS 16.4, while the app supports iOS 15.
 */

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CODE_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
const MAX_BITS = 15;

/** Lookup table indexed by the next 15 bits: (symbol << 4) | codeLength */
function buildTable(lengths) {
  const count = new Uint16Array(MAX_BITS + 1);
  for (const len of lengths) if (len) count[len]++;
  const next = new Uint16Array(MAX_BITS + 2);
  for (let bits = 1; bits <= MAX_BITS; bits++) next[bits + 1] = (next[bits] + count[bits]) << 1;
  const maxLen = Math.max(1, ...lengths);
  const table = new Uint16Array(1 << maxLen);
  for (let sym = 0; sym < lengths.length; sym++) {
    const len = lengths[sym];
    if (!len) continue;
    let code = next[len]++;
    let reversed = 0;
    for (let i = 0; i < len; i++) { reversed = (reversed << 1) | (code & 1); code >>= 1; }
    for (let i = reversed; i < table.length; i += 1 << len) table[i] = (sym << 4) | len;
  }
  return { table, mask: table.length - 1 };
}

let fixedTables = null;
function getFixedTables() {
  if (!fixedTables) {
    const lit = Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
    fixedTables = { lit: buildTable(lit), dist: buildTable(new Array(30).fill(5)) };
  }
  return fixedTables;
}

/**
 * @param {Uint8Array} src zlib stream
 * @param {number} expectedLength exact number of output bytes
 * @returns {Uint8Array}
 */
export function inflateZlib(src, expectedLength) {
  if (src.length < 6 || (src[0] & 15) !== 8 || ((src[0] << 8) | src[1]) % 31 !== 0) throw new Error('Kein zlib-Datenstrom');
  const out = new Uint8Array(expectedLength);
  let inPos = 2;
  let outPos = 0;
  let bitBuf = 0;
  let bitCount = 0;

  const need = (n) => {
    while (bitCount < n) {
      if (inPos >= src.length + 4) throw new Error('zlib-Datenstrom unvollständig');
      bitBuf |= (src[inPos++] || 0) << bitCount;
      bitCount += 8;
    }
  };
  const bits = (n) => {
    if (!n) return 0;
    need(n);
    const v = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return v;
  };
  const symbol = ({ table, mask }) => {
    need(MAX_BITS);
    const entry = table[bitBuf & mask];
    const len = entry & 15;
    if (!len) throw new Error('Ungültiger Huffman-Code');
    bitBuf >>>= len;
    bitCount -= len;
    return entry >> 4;
  };

  let last = false;
  while (!last) {
    last = bits(1) === 1;
    const type = bits(2);
    if (type === 0) {
      bits(bitCount & 7);
      const len = bits(16);
      bits(16);
      while (bitCount >= 8) { inPos--; bitCount -= 8; }
      bitBuf = 0;
      bitCount = 0;
      if (outPos + len > expectedLength || inPos + len > src.length) throw new Error('zlib-Block zu lang');
      out.set(src.subarray(inPos, inPos + len), outPos);
      inPos += len;
      outPos += len;
      continue;
    }
    if (type === 3) throw new Error('Ungültiger zlib-Block');

    let tables = type === 1 ? getFixedTables() : null;
    if (!tables) {
      const nLit = bits(5) + 257;
      const nDist = bits(5) + 1;
      const nCode = bits(4) + 4;
      const codeLengths = new Array(19).fill(0);
      for (let i = 0; i < nCode; i++) codeLengths[CODE_ORDER[i]] = bits(3);
      const codeTable = buildTable(codeLengths);
      const lengths = [];
      while (lengths.length < nLit + nDist) {
        const sym = symbol(codeTable);
        if (sym < 16) { lengths.push(sym); continue; }
        const value = sym === 16 ? lengths[lengths.length - 1] : 0;
        const repeat = sym === 16 ? 3 + bits(2) : (sym === 17 ? 3 + bits(3) : 11 + bits(7));
        for (let i = 0; i < repeat; i++) lengths.push(value || 0);
      }
      tables = { lit: buildTable(lengths.slice(0, nLit)), dist: buildTable(lengths.slice(nLit, nLit + nDist)) };
    }

    for (;;) {
      const sym = symbol(tables.lit);
      if (sym === 256) break;
      if (sym < 256) {
        if (outPos >= expectedLength) throw new Error('zlib-Ausgabe zu lang');
        out[outPos++] = sym;
        continue;
      }
      const len = LEN_BASE[sym - 257] + bits(LEN_EXTRA[sym - 257]);
      const dSym = symbol(tables.dist);
      const dist = DIST_BASE[dSym] + bits(DIST_EXTRA[dSym]);
      if (!(dist <= outPos) || outPos + len > expectedLength) throw new Error('Ungültiger zlib-Verweis');
      if (dist === 1) out.fill(out[outPos - 1], outPos, outPos + len);
      else for (let i = 0; i < len; i++) out[outPos + i] = out[outPos + i - dist];
      outPos += len;
    }
  }
  if (outPos !== expectedLength) throw new Error(`zlib-Ausgabe ${outPos} statt ${expectedLength} Bytes`);
  return out;
}
