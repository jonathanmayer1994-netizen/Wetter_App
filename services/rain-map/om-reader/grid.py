# SPDX-License-Identifier: GPL-2.0-only
"""BEST WEATHER — liest Höhe und Lage aller Zellen eines Modells aus den offenen Dateien von Open-Meteo (CC BY 4.0)

Aufruf: python grid.py MODELL ORDNER

Schreibt `height.npy` in Metern und, wo Open-Meteo sie nennt, `lat.npy` und `lon.npy`. Meer steht als -999 darin. Gilt unter GPL 2.0 (README.md).
"""

import argparse
import pathlib

import numpy as np
from omfiles import OmFileReader

from cells import SOURCE, RemoteFile

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Höhe und Lage der Modellzellen lesen")
    parser.add_argument("model")
    parser.add_argument("folder", type=pathlib.Path)
    options = parser.parse_args()
    options.folder.mkdir(parents=True, exist_ok=True)
    base = f"{SOURCE}/{options.model}/static"
    np.save(options.folder / "height.npy", OmFileReader.from_fsspec(RemoteFile(f"{base}/HSURF.om").load_all(), "HSURF.om")[:, :].astype(np.float32))
    places = RemoteFile(f"{base}/coordinates.om")
    if places.exists:
        both = OmFileReader.from_fsspec(places.load_all(), "coordinates.om")
        for number, name in enumerate(("lat", "lon")):
            np.save(options.folder / f"{name}.npy", both.get_child_by_index(number)[:, :].ravel().astype(np.float32))
