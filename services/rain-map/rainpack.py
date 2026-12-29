"""BEST WEATHER — Dateiformat der Regenkarte (Gegenstück: features/map/rainPack.js)

Ein Modelllauf ist ein Ordner. Je halbe Stunde gibt es ein Bild: die Rate der ersten Viertelstunde, denn ein Mittel über die halbe
Stunde würde ziehende Schauer verwischen. Das Raster ist in Felder von 80 x 80 Zellen geteilt, die Zeit in Blöcke von sechs Stunden.

    <Block>-<Zeile>-<Spalte>.bin   zlib, ein Byte je Zelle: Bild für Bild, darin von Süd nach Nord und West nach Ost

Das Verzeichnis latest.json nennt zu jedem Block ein Zeichen je Feld: 0 = überall trocken, 1 = Datei, x = überall ohne Angabe.
Ein Byte steht für mm/h: 0 = trocken, 255 = keine Angabe, sonst 0,1 * 2^((Byte - 1) / 4). Die Rundung ändert eine Rate um höchstens 9 %.
"""

import zlib

import numpy as np

FORMAT = 2
#: Mitte der südwestlichen Zelle, Abstand in Grad, Zahl der Zeilen und Spalten; dasselbe Raster wie D2_RASTER in rainSources.js
GRID = {"lat0": 43.2, "lon0": -3.8, "latStep": 0.02, "lonStep": 0.03, "rows": 740, "cols": 800}
TILE = 80
STEP_MINUTES = 30
RATE_MINUTES = 15
BLOCK_STEPS = 12
DRY_BELOW = 0.1
STEPS_PER_DOUBLING = 4
MISSING = 255
#: Bis zu dieser Rate reichen die Stufen; mehr gibt es im Modell nicht.
MAX_RATE = 1000


def encode_rates(rates):
    """mm/h als Byte je Zelle; NaN heißt keine Angabe."""
    values = np.nan_to_num(rates, nan=0.0)
    codes = np.rint(np.log2(np.clip(values, DRY_BELOW, MAX_RATE) / DRY_BELOW) * STEPS_PER_DOUBLING) + 1
    return np.where(np.isnan(rates), MISSING, np.where(values < DRY_BELOW, 0, codes)).astype(np.uint8)


def decode_rates(codes):
    rates = DRY_BELOW * 2.0 ** ((np.minimum(codes, MISSING - 1).astype(np.float32) - 1) / STEPS_PER_DOUBLING)
    return np.where(codes == 0, 0.0, np.where(codes == MISSING, np.nan, rates)).astype(np.float32)


def tiles():
    """Zeile und Spalte jedes Felds und seine Zellen, in der Reihenfolge des Verzeichnisses."""
    for row in range(0, GRID["rows"], TILE):
        for col in range(0, GRID["cols"], TILE):
            yield row // TILE, col // TILE, (slice(None), slice(row, row + TILE), slice(col, col + TILE))


def pack(cells):
    """Kürzeste von zwei Arten, die Bytes zu packen; entpacken lassen sich beide gleich."""
    packed = []
    for strategy in (zlib.Z_DEFAULT_STRATEGY, zlib.Z_FILTERED):
        packer = zlib.compressobj(9, zlib.DEFLATED, zlib.MAX_WBITS, 9, strategy)
        packed.append(packer.compress(cells.tobytes()) + packer.flush())
    return min(packed, key=len)


def write_run(folder, frames):
    """Schreibt die Bilder eines Laufs (Schritte, Zeilen, Spalten) und nennt je Block die Zeichen für das Verzeichnis."""
    folder.mkdir(parents=True, exist_ok=True)
    blocks = []
    for block, first in enumerate(range(0, len(frames), BLOCK_STEPS)):
        states = ""
        for row, col, area in tiles():
            cells = frames[first:first + BLOCK_STEPS][area]
            state = "0" if not cells.any() else "x" if (cells == MISSING).all() else "1"
            if state == "1":
                (folder / f"{block}-{row}-{col}.bin").write_bytes(pack(cells))
            states += state
        blocks.append(states)
    return blocks


def read_run(folder, blocks, steps):
    """Alle Bilder eines Laufs, für die Tests."""
    frames = np.zeros((steps, GRID["rows"], GRID["cols"]), dtype=np.uint8)
    for block, states in enumerate(blocks):
        part = frames[block * BLOCK_STEPS:(block + 1) * BLOCK_STEPS]
        for state, (row, col, area) in zip(states, tiles()):
            if state == "x":
                part[area] = MISSING
            elif state == "1":
                cells = zlib.decompress((folder / f"{block}-{row}-{col}.bin").read_bytes())
                part[area] = np.frombuffer(cells, dtype=np.uint8).reshape(part[area].shape)
    return frames
