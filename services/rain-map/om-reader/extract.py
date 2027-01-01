# SPDX-License-Identifier: GPL-2.0-only
"""BEST WEATHER — liest Luftwerte und Pollen aus den offenen Dateien von Open-Meteo (Copernicus CAMS Europa, CC BY 4.0)

Aufruf: python extract.py ORDNER [--known LAUF]

Eigenes Programm unter GPL 2.0, weil `omfiles` darunter steht (README.md). In den Ordner kommen:

    meta.json     Lauf und erste Stunde, beide als Stunden seit 1970 (UTC)
    <Größe>.npy   int16: Zeilen von Nord nach Süd, Spalten von West nach Ost, Stunden; -32768 = keine Angabe. Schadstoffe in Zehntel µg/m³,
                  Pollen in ganzen Pollen je m³, weil starke Tage in Zehnteln nicht mehr hineinpassen

Ist der Lauf schon bekannt, bleibt der Ordner leer.
"""

import argparse
import json
import pathlib
import tempfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from omfiles import OmFileReader

SOURCE = "https://openmeteo.s3.amazonaws.com/data/cams_europe"
NAMES = ("pm2_5", "pm10", "nitrogen_dioxide", "ozone", "sulphur_dioxide", "alder_pollen", "birch_pollen", "grass_pollen", "mugwort_pollen", "ragweed_pollen")
SHAPE = (420, 700)
#: In ganz Europa beginnt der Tag höchstens drei Stunden vor Mitternacht UTC.
HOURS_BEFORE = 3
MISSING = -32768
PARALLEL = 4


def read(url):
    with urllib.request.urlopen(url, timeout=60) as response:
        return response.read()


def to_numbers(values, name):
    tenths = np.rint(np.nan_to_num(values) * 10)
    numbers = np.floor(tenths / 10 + 0.5) if name.endswith("_pollen") else tenths
    return np.where(np.isfinite(values), np.clip(numbers, 0, 32767), MISSING).astype(np.int16)


def extract(name, first, end, per_file, folder):
    """Alle Stunden von `first` bis vor `end`; eine Datei von Open-Meteo umfasst `per_file` Stunden."""
    parts = []
    for number in range(first // per_file, (end - 1) // per_file + 1):
        with tempfile.NamedTemporaryFile(suffix=".om") as file:
            file.write(read(f"{SOURCE}/{name}/chunk_{number}.om"))
            file.flush()
            values = OmFileReader(file.name)
            if tuple(values.shape) != (*SHAPE, per_file):
                raise RuntimeError(f"{name}: unerwartetes Gitter {tuple(values.shape)}")
            start = number * per_file
            parts.append(to_numbers(values[:, :, max(first, start) - start:min(end, start + per_file) - start], name))
    np.save(folder / f"{name}.npy", np.concatenate(parts, axis=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Luftwerte und Pollen für Europa lesen")
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("--known", type=int, default=0, help="schon veröffentlichter Lauf in Stunden seit 1970")
    options = parser.parse_args()
    meta = json.loads(read(f"{SOURCE}/static/meta.json"))
    run = meta["last_run_initialisation_time"] // 3600
    if run <= options.known:
        print("Luft und Pollen: kein neuer Lauf")
    else:
        options.folder.mkdir(parents=True, exist_ok=True)
        first, last = run - HOURS_BEFORE, meta["data_end_time"] // 3600
        with ThreadPoolExecutor(PARALLEL) as pool:
            list(pool.map(lambda name: extract(name, first, last, meta["chunk_time_length"], options.folder), NAMES))
        # Zuletzt, damit ein abgebrochener Aufruf nicht als fertig gilt
        (options.folder / "meta.json").write_text(json.dumps({"run": run, "first": first}))
