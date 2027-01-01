"""BEST WEATHER — Luftwerte und Pollen für Europa in kleinen Dateien (Gegenstück: core/airFiles.js)

Aufruf: python air.py FELDER ORDNER/site
        python air.py --known ORDNER/site      nennt den veröffentlichten Lauf
        python air.py --check ORDNER/site      endet mit einem Fehler, wenn er für die App zu alt ist

Die Felder liest om-reader/extract.py einmal am Tag aus den offenen Dateien von Open-Meteo: Copernicus CAMS, rund 10 km, stündlich. Hier
kommt nur der Luftqualitätsindex dazu, gerechnet wie bei Open-Meteo. Veröffentlicht wird:

    air/latest.json                     Lauf
    air/<Stufe>/<Zeile>-<Spalte>.bin    Kopf und zlib, Felder von 10 x 10 Zellen, Zeilen von Nord nach Süd

Stufe 0 hat die Zellen des Modells mit allen Größen. Die Stufen 1 bis 3 sind für die Karte: Mittel aus 2 x 2, 4 x 4 und 8 x 8 Zellen, nur Pollen.
Die Namen bleiben jeden Tag gleich. So findet die App ihre Datei ohne Verzeichnis, den Lauf nennt der Kopf jeder Datei.

Kopf, nicht gepackt: Format, Zahl der Größen, Zahl der Stunden (uint16), erste Stunde und Lauf (uint32, Stunden seit 1970). Danach gepackt je
Größe ganze Zahlen (int16) als Unterschied zur Stunde davor, Zelle für Zelle, zuerst alle niedrigen Bytes, dann alle hohen. -32768 = keine Angabe.
"""

import argparse
import json
import pathlib
import shutil
import struct
import time
import zlib

import numpy as np

FORMAT = 1
TILE = 10
MISSING = -32768
#: So lange benutzt die App einen Lauf (MAX_RUN_AGE_MS in core/airFiles.js).
MAX_AGE_HOURS = 48
#: Zellen des Modells je Zelle einer Stufe
FACTORS = (1, 2, 4, 8)
#: Obergrenzen der Stufen 20, 40, 60, 80 und 100 des Europäischen Luftqualitätsindex in µg/m³ für Stundenwerte (Europäische Umweltagentur)
LIMITS = {
    "pm2_5": (5, 15, 50, 90, 140), "pm10": (15, 45, 120, 195, 270), "nitrogen_dioxide": (10, 25, 60, 100, 150),
    "ozone": (60, 100, 120, 160, 180), "sulphur_dioxide": (20, 40, 125, 190, 275),
}
AIR = ("pm2_5", "pm10", "ozone", "nitrogen_dioxide")
POLLEN = ("alder_pollen", "birch_pollen", "grass_pollen", "mugwort_pollen", "ragweed_pollen")


def half_up(values):
    """Auf ganze Zahlen gerundet wie Math.round in der App."""
    return np.floor(values + 0.5)


def with_gaps(values):
    return np.where(values == MISSING, np.nan, values).astype(np.float32)


def to_codes(values):
    return np.where(np.isnan(values), MISSING, half_up(np.nan_to_num(values))).astype(np.int16)


def air_index(tenths):
    """Höchster Teilindex der fünf Schadstoffe; fehlt einer, gibt es keinen Index. Über der letzten Stufe steigt er gleichmäßig weiter."""
    highest = None
    for name, limits in LIMITS.items():
        amount = with_gaps(tenths[name]) / 10
        part = np.interp(amount, (0, *limits), range(0, 101, 20))
        part = np.where(amount > limits[-1], 100 + (amount - limits[-1]) * 20 / (limits[-1] - limits[-2]), part)
        part = half_up(np.where(np.isnan(amount), np.nan, part))
        highest = part if highest is None else np.maximum(highest, part)
    return highest


def coarsen(values, factor):
    """Mittel aus Quadraten; am Rand aus den Zellen, die es gibt."""
    if factor == 1:
        return values
    rows, cols, hours = values.shape
    known = ~np.isnan(values)
    total, count = (np.add.reduceat(np.add.reduceat(part, range(0, rows, factor), axis=0), range(0, cols, factor), axis=1)
                    for part in (np.where(known, values, 0).astype(np.float64), known.astype(np.int32)))
    return np.where(count > 0, total / np.maximum(count, 1), np.nan)


def encode(fields, first, run):
    """`fields`: je Größe (Zeilen, Spalten, Stunden) eines Felds als int16; kleinere Felder am Rand werden aufgefüllt."""
    hours = fields[0].shape[2]
    parts = []
    for codes in fields:
        rows, cols, _ = codes.shape
        whole = np.pad(codes, ((0, TILE - rows), (0, TILE - cols), (0, 0)), constant_values=MISSING).reshape(-1, hours)
        # Die Unterschiede laufen über und beim Zurückrechnen wieder zurück
        steps = np.diff(whole.astype(np.uint16), axis=1, prepend=np.uint16(0)).ravel()
        parts += [(steps & 255).astype(np.uint8).tobytes(), (steps >> 8).astype(np.uint8).tobytes()]
    # Stufe 9 spart nur 3 % und dauert bei 3000 Dateien mehrere Minuten
    packer = zlib.compressobj(6, zlib.DEFLATED, zlib.MAX_WBITS, 9, zlib.Z_FILTERED)
    return struct.pack("<BBHII", FORMAT, len(fields), hours, first, run) + packer.compress(b"".join(parts)) + packer.flush()


def write_level(folder, fields, first, run):
    """Felder ganz ohne Angabe bekommen keine Datei."""
    folder.mkdir(parents=True)
    rows, cols, _ = fields[0].shape
    for top in range(0, rows, TILE):
        for left in range(0, cols, TILE):
            tile = [codes[top:top + TILE, left:left + TILE] for codes in fields]
            if any((codes != MISSING).any() for codes in tile):
                (folder / f"{top // TILE}-{left // TILE}.bin").write_bytes(encode(tile, first, run))


def known_run(site):
    try:
        known = json.loads((site / "air/latest.json").read_text())
        return int(known["run"]) if known["format"] == FORMAT else 0
    except (OSError, ValueError, KeyError, TypeError):
        return 0


def publish(source, site):
    """Schreibt alle Stufen neben die alten und tauscht sie erst am Ende aus."""
    meta = json.loads((source / "meta.json").read_text())
    first, run = meta["first"], meta["run"]
    fields = {name: np.load(source / f"{name}.npy") for name in (*LIMITS, *POLLEN)}
    fresh = site / "air-new"
    shutil.rmtree(fresh, ignore_errors=True)
    air = [to_codes(air_index(fields)), *(to_codes(with_gaps(fields[name]) / 10) for name in AIR)]
    write_level(fresh / "0", [*air, *(fields[name] for name in POLLEN)], first, run)
    for level, factor in enumerate(FACTORS[1:], start=1):
        write_level(fresh / str(level), [to_codes(coarsen(with_gaps(fields[name]), factor)) for name in POLLEN], first, run)
    (fresh / "latest.json").write_text(json.dumps({"format": FORMAT, "run": run}))
    shutil.rmtree(site / "air", ignore_errors=True)
    fresh.rename(site / "air")
    files = list((site / "air").rglob("*.bin"))
    print(f"Luft und Pollen: {len(files)} Dateien, {sum(file.stat().st_size for file in files) / 1e6:.1f} MB")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Luftwerte und Pollen für die App aufbereiten")
    parser.add_argument("source", type=pathlib.Path, nargs="?", help="Ordner von om-reader/extract.py")
    parser.add_argument("site", type=pathlib.Path)
    parser.add_argument("--known", action="store_true", help="nur den veröffentlichten Lauf nennen")
    parser.add_argument("--check", action="store_true", help="nur prüfen, ob der veröffentlichte Lauf noch gilt")
    options = parser.parse_args()
    if options.known:
        print(known_run(options.site))
    elif options.check:
        if time.time() / 3600 - known_run(options.site) >= MAX_AGE_HOURS:
            raise SystemExit("::error title=Regenkarte::Zu alt für die App: Luft und Pollen")
    elif (options.source / "meta.json").exists():
        publish(options.source, options.site)
