/**
 * BEST WEATHER — Kleiner Leser für NetCDF-4 (HDF5)
 *
 * Für die Rasterdaten von GeoSphere Austria. Liest nur, was diese Dateien benutzen: Reihen aus ganzen oder
 * Kommazahlen, am Stück oder in Blöcken, mit „shuffle“ und zlib gepackt. Alles andere löst einen Fehler aus.
 * Format: https://support.hdfgroup.org/documentation/hdf5/latest/_f_m_t3.html
 */

import { inflateZlib } from './inflate.js';

const SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a];
const MESSAGE = Object.freeze({ SPACE: 1, TYPE: 3, LINK: 6, LAYOUT: 8, FILTERS: 11, CONTINUED: 16 });
const FILTER = Object.freeze({ DEFLATE: 1, SHUFFLE: 2 });
const NO_ADDRESS = 0xffffffffffffffffn;

/** @typedef {{ shape: number[], data: Int16Array | Int32Array | Float32Array | Float64Array | BigInt64Array }} NetcdfArray */

/** @param {ArrayBuffer} buffer */
export function openNetcdf(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  if (bytes.length < 48 || SIGNATURE.some((b, i) => bytes[i] !== b)) throw new Error('Keine NetCDF-4-Datei');
  if (bytes[8] < 2 || bytes[8] > 3 || bytes[9] !== 8 || bytes[10] !== 8) throw new Error('HDF5-Fassung nicht unterstützt');

  const uint = (at, size) => {
    let value = 0;
    for (let i = size - 1; i >= 0; i--) value = value * 256 + bytes[at + i];
    return value;
  };
  const address = (at) => (view.getBigUint64(at, true) === NO_ADDRESS ? -1 : uint(at, 8));
  const magic = (at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
  const text = (at, length) => new TextDecoder().decode(bytes.subarray(at, at + length)).replace(/\0+$/, '');

  /** Angaben eines Objekts als Paare aus Art und Stelle. */
  function messagesOf(start) {
    if (magic(start) !== 'OHDR') throw new Error('HDF5-Kopf nicht lesbar');
    const flags = bytes[start + 5];
    const sizeBytes = 1 << (flags & 3);
    const head = start + 6 + (flags & 32 ? 16 : 0) + (flags & 16 ? 4 : 0);
    const found = [];
    const blocks = [[head + sizeBytes, uint(head, sizeBytes)]];
    for (const [from, length] of blocks) {
      if (blocks.length > 64) throw new Error('HDF5-Kopf zu lang');
      let at = from;
      while (at + 4 <= from + length) {
        const [type, size] = [bytes[at], uint(at + 1, 2)];
        at += flags & 4 ? 6 : 4;
        // Fortsetzung: 4 Zeichen Kennung vorn, 4 Bytes Prüfsumme hinten
        if (type === MESSAGE.CONTINUED) blocks.push([address(at) + 4, uint(at + 8, 8) - 8]);
        else found.push([type, at]);
        at += size;
      }
    }
    return found;
  }

  /** Name und Adresse eines Eintrags der Wurzelgruppe. */
  function readLink(at) {
    const flags = bytes[at + 1];
    let p = at + 2;
    if (flags & 8 && bytes[p++] !== 0) return null;
    if (flags & 4) p += 8;
    if (flags & 16) p += 1;
    const lengthBytes = 1 << (flags & 3);
    const length = uint(p, lengthBytes);
    p += lengthBytes;
    return { name: text(p, length), at: address(p + length) };
  }

  const variables = new Map();
  for (const [type, at] of messagesOf(address(36))) {
    const link = type === MESSAGE.LINK ? readLink(at) : null;
    if (link) variables.set(link.name, link.at);
  }

  function readShape(at) {
    if (bytes[at] !== 2) throw new Error('HDF5-Form nicht unterstützt');
    return Array.from({ length: bytes[at + 1] }, (_, i) => uint(at + 4 + i * 8, 8));
  }

  /** Zahlenart; nur mit der niedrigsten Stelle zuerst. */
  function arrayTypeOf(at) {
    const kind = bytes[at] & 15;
    const size = uint(at + 4, 4);
    if (bytes[at + 1] & 1) throw new Error('HDF5-Bytefolge nicht unterstützt');
    if (kind === 0 && size === 2) return Int16Array;
    if (kind === 0 && size === 4) return Int32Array;
    if (kind === 0 && size === 8) return BigInt64Array;
    if (kind === 1 && size === 4) return Float32Array;
    if (kind === 1 && size === 8) return Float64Array;
    throw new Error('HDF5-Zahlenart nicht unterstützt');
  }

  function readFilters(at) {
    if (bytes[at] !== 2) throw new Error('HDF5-Packart nicht unterstützt');
    const filters = [];
    let p = at + 2;
    for (let i = 0; i < bytes[at + 1]; i++) {
      const id = uint(p, 2);
      const values = uint(p + 4, 2);
      if (id !== FILTER.DEFLATE && id !== FILTER.SHUFFLE) throw new Error(`HDF5-Filter ${id} nicht unterstützt`);
      filters.push(id);
      p += 6 + values * 4;
    }
    return filters;
  }

  /** @returns {Uint8Array} */
  function unpack(at, length, filters, mask, wantedBytes, size) {
    /** @type {Uint8Array} */
    let data = bytes.subarray(at, at + length);
    for (let i = filters.length - 1; i >= 0; i--) {
      if (mask & (1 << i)) continue;
      if (filters[i] === FILTER.DEFLATE) data = inflateZlib(data, wantedBytes);
      else {
        const count = wantedBytes / size;
        const sorted = new Uint8Array(wantedBytes);
        for (let b = 0; b < size; b++) for (let k = 0; k < count; k++) sorted[k * size + b] = data[b * count + k];
        data = sorted;
      }
    }
    return data;
  }

  /** Alle Blöcke einer Reihe: Verzeichnisbaum der Fassung 1. */
  function chunksOf(at, rank) {
    if (magic(at) !== 'TREE' || bytes[at + 4] !== 1) throw new Error('HDF5-Verzeichnis nicht lesbar');
    const level = bytes[at + 5];
    const keyBytes = 8 + (rank + 1) * 8;
    const chunks = [];
    for (let i = 0; i < uint(at + 6, 2); i++) {
      const key = at + 24 + i * (keyBytes + 8);
      const child = address(key + keyBytes);
      if (level > 0) chunks.push(...chunksOf(child, rank));
      else chunks.push({ at: child, length: uint(key, 4), mask: uint(key + 4, 4), offset: Array.from({ length: rank }, (_, d) => uint(key + 8 + d * 8, 8)) });
    }
    return chunks;
  }

  /** @returns {NetcdfArray} */
  function read(name) {
    const start = variables.get(name);
    if (start === undefined) throw new Error(`„${name}“ fehlt in der NetCDF-Datei`);
    const messages = new Map(messagesOf(start));
    const shape = readShape(messages.get(MESSAGE.SPACE));
    const ArrayType = arrayTypeOf(messages.get(MESSAGE.TYPE));
    const size = ArrayType.BYTES_PER_ELEMENT;
    const total = shape.reduce((a, b) => a * b, 1);
    const data = new ArrayType(total);
    const layout = messages.get(MESSAGE.LAYOUT);
    if (bytes[layout] !== 3) throw new Error('HDF5-Anordnung nicht unterstützt');

    if (bytes[layout + 1] === 1) {
      const at = address(layout + 2);
      if (at >= 0) new Uint8Array(data.buffer).set(bytes.subarray(at, at + total * size));
      return { shape, data };
    }
    if (bytes[layout + 1] !== 2) throw new Error('HDF5-Anordnung nicht unterstützt');

    const rank = bytes[layout + 2] - 1;
    const chunk = Array.from({ length: rank }, (_, d) => uint(layout + 11 + d * 4, 4));
    const filters = messages.has(MESSAGE.FILTERS) ? readFilters(messages.get(MESSAGE.FILTERS)) : [];
    const chunkBytes = chunk.reduce((a, b) => a * b, 1) * size;
    // Zeit × Zeilen × Spalten; kürzere Reihen bekommen vorn Einsen
    const [T, R, C] = [...Array(3 - rank).fill(1), ...shape];
    const [t, r, c] = [...Array(3 - rank).fill(1), ...chunk];
    for (const part of chunksOf(address(layout + 3), rank)) {
      const values = new ArrayType(unpack(part.at, part.length, filters, part.mask, chunkBytes, size).slice().buffer);
      const [t0, r0, c0] = [...Array(3 - rank).fill(0), ...part.offset];
      const width = Math.min(c, C - c0);
      for (let k = 0; k < Math.min(t, T - t0); k++) {
        for (let y = 0; y < Math.min(r, R - r0); y++) {
          const from = (k * r + y) * c;
          data.set(/** @type {any} */ (values.subarray(from, from + width)), ((t0 + k) * R + r0 + y) * C + c0);
        }
      }
    }
    return { shape, data };
  }

  /**
   * Angaben mit diesem Namen aus der ganzen Datei, etwa „units“. Je nach Anzahl liegen sie im Kopf oder in einem
   * eigenen Speicher, sind aber immer gleich aufgebaut; deshalb wird nach dem Namen gesucht.
   * @returns {Array<string | number>}
   */
  function attributes(name) {
    const wanted = new TextEncoder().encode(`${name}\0`);
    const found = [];
    for (let at = bytes.indexOf(wanted[0]); at >= 0; at = bytes.indexOf(wanted[0], at + 1)) {
      const head = at - 9;
      if (head < 0 || bytes[head] !== 3 || uint(head + 2, 2) !== wanted.length || wanted.some((b, i) => bytes[at + i] !== b)) continue;
      const type = at + wanted.length;
      const value = type + uint(head + 4, 2) + uint(head + 6, 2);
      const [kind, size] = [bytes[type] & 15, uint(type + 4, 4)];
      if (kind === 3) found.push(text(value, size));
      else if (kind === 1 && size === 8) found.push(view.getFloat64(value, true));
      else if (kind === 1 && size === 4) found.push(view.getFloat32(value, true));
    }
    return found;
  }

  return { names: [...variables.keys()], read, attributes };
}
