"""BEST WEATHER — Dateiformat der Vorhersage (Gegenstück: core/ownForecast/files.js)

    <Modell>/<Kachel>.bin         Werte für jeden Ort
    <Modell>-high/<Kachel>.bin    Luftschichten und Höhenwind für Berge

Eine Kachel umfasst aufeinanderfolgende Nummern von Zellen: Kachel = Nummer // Größe. Kopf, nicht gepackt: Format, Zahl der Größen, Zahl der
Zellen (uint16), erste Stunde und Lauf (uint32, Stunden seit 1970). Je Größe folgen ihre Nummer in FIELDS, die Länge eines Zeitschritts
in Viertelstunden, der Beginn in Stunden nach der ersten Stunde (uint16), die Zahl der Zeitschritte (uint16) und der Faktor (float32):
Wert = Zahl / Faktor.

Danach gepackt je Größe ganze Zahlen (int16): zuerst der Unterschied zum Zeitschritt davor, davon der Unterschied zur Nachbarzelle
davor, abwechselnd positiv und negativ gezählt (0, -1, 1, -2, …), Zelle für Zelle, zuerst alle niedrigen Bytes, dann alle hohen.
-32768 = keine Angabe. Größen ohne jede Angabe fehlen.
"""

import struct
import zlib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass

import numpy as np

FORMAT = 1
MISSING = -32768
THREADS = 4


@dataclass
class Series:
    """Zahlen einer Größe, Zellen mal Zeitschritte. `early` und `late`: Beginn in Zeitschritten für Kacheln mit und ohne ganzen Zeitraum."""
    number: int
    scale: float
    quarters: int
    codes: np.ndarray
    early: int = 0
    late: int = 0


def tiles_of(ids, size, cells):
    """Nummern der Kacheln und alle Zellen darin; am Ende des Gitters fehlende Zellen bekommen die Nummer der letzten."""
    tiles = np.unique(ids // size)
    return tiles, np.minimum((tiles[:, None] * size + np.arange(size)).ravel(), cells - 1)


def split_bytes(codes, size):
    """Unterschiede in der Zeit und zur Nachbarzelle als niedrige und hohe Bytes. Sie laufen über und beim Zurückrechnen wieder zurück."""
    steps = np.diff(codes.astype(np.uint16), axis=1, prepend=np.uint16(0)).reshape(-1, size, codes.shape[1])
    change = np.diff(steps, axis=1, prepend=np.uint16(0)).reshape(codes.shape).astype(np.int16)
    folded = ((change << 1) ^ (change >> 15)).astype(np.uint16)
    return (folded & 255).astype(np.uint8), (folded >> 8).astype(np.uint8)


def write(folder, tiles, size, whole, series, first, run):
    """`whole`: je Kachel, ob sie den ganzen Zeitraum braucht. Liefert die Zahl der Bytes."""
    folder.mkdir(parents=True)
    variants = {}
    for full in (True, False):
        parts = []
        for entry in series:
            known = np.where((entry.codes != MISSING).any(axis=0))[0]
            start = entry.early if full else entry.late
            if len(known) and known[-1] >= start:
                codes = entry.codes[:, start:known[-1] + 1]
                head = struct.pack("<BBHHf", entry.number, entry.quarters, start * entry.quarters // 4, codes.shape[1], entry.scale)
                parts.append((head, *split_bytes(codes, size)))
        variants[full] = parts

    def write_tile(place):
        parts = variants[bool(whole[place])]
        rows = slice(place * size, (place + 1) * size)
        packer = zlib.compressobj(6, zlib.DEFLATED, zlib.MAX_WBITS, 9, zlib.Z_FILTERED)
        body = packer.compress(b"".join(half[rows].tobytes() for _, low, high in parts for half in (low, high))) + packer.flush()
        data = struct.pack("<BBHII", FORMAT, len(parts), size, first, run) + b"".join(head for head, _, _ in parts) + body
        (folder / f"{tiles[place]}.bin").write_bytes(data)
        return len(data)

    with ThreadPoolExecutor(THREADS) as pool:
        return sum(pool.map(write_tile, range(len(tiles))))
