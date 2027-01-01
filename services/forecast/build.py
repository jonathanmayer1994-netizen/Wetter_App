"""BEST WEATHER — Vorhersage für Deutschland, Österreich und die Schweiz in kleinen Dateien

Aufruf: python build.py ARBEITSORDNER [--only MODELL ...] [--output DATEI]

Holt aus den offenen Dateien von Open-Meteo die Läufe, die seit dem letzten Mal dazugekommen sind, und schreibt `site/`:

    latest.json                     Stand: ob die App die Dateien benutzen soll, und die Läufe
    grid/                           Zellen je Kachel (grids.py)
    <Modell>/, <Modell>-high/       Werte (cellpack.py)

Gerechnet wird hier nichts außer Stunden aus Viertelstunden. Alles Weitere macht die App (core/ownForecast/), denn es hängt von der Höhe des Ortes ab.
"""

import argparse
import json
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request

import numpy as np

import cellpack
import grids
from models import FIELDS, HOUR, HOURS_OF_QUARTERS, MODELS, NOT_IN_EVERY_RUN, QUARTER, file_scale, source_scale

FORMAT = 1
SOURCE = "https://openmeteo.s3.amazonaws.com/data"
READER = pathlib.Path(__file__).parent.parent / "rain-map/om-reader"
NOT_READY = 75

#: Zeitraum der Dateien in Stunden um den Schreibzeitpunkt. Die App braucht 24 Stunden zurück und 241 voraus, auch wenn eine Datei schon Stunden alt ist
HOURS_BEFORE, HOURS_AHEAD = 27, 258
QUARTER_HOURS_AHEAD = 12
#: Die App braucht Viertelstunden ab einer Stunde vor jetzt
QUARTER_START = 4 * (HOURS_BEFORE - 3)
#: Ein Modell beginnt so viele Stunden, bevor das genauere endet: Die App blendet drei Stunden über und braucht für Höchst- und Tiefstwerte zwei Nachbarn
OVERLAP = 6
#: Modell → das genauere, das davor gilt
AFTER = {"d2": "ruc", "eu": "d2", "global": "eu", "ifs": "global", "gfs": "global", "globaleps": "eueps", "ifseps": "globaleps"}
#: Diese Größe liefert nur IFS, deshalb gibt es sie immer für den ganzen Zeitraum
ALWAYS_WHOLE = {("ifs", "visibility")}
#: Im Westen gilt zuerst das niederländische Modell, danach gleich IFS (`inWest` in core/ownForecast/models.js). Mit Rand, damit keine Kachel fehlt
WEST = {"south": 49.35, "north": 53.79, "east": 7.66, "margin": 0.5}
ONLY_WEST = {"knmi", "ifs025"}
WHOLE_IN_WEST = {"ifs", "ifseps"}
#: Ab dieser Höhe der Zelle gibt es Dateien für Berge; die groben Gitter glätten Berge und brauchen deshalb alle Zellen
HIGH_FROM = {"d2": 400, "eu": 250}
#: Gegenüber der Ankündigung dürfen Dateien etwas älter sein: Die ersten eines Laufs sind vorher da
FRESH_SLACK = 15 * 60
#: So lange lädt Open-Meteo einen angekündigten Lauf höchstens hoch. Danach gilt, was da ist
UPLOAD_SECONDS = 2 * HOUR
GRID_DAYS = 30
#: Auch ohne neuen Lauf wird der Stand so oft erneuert; nach vier Stunden ohne Erneuerung fragt die App wieder Open-Meteo
RENEW_HOURS = 2


def read_json(path, fallback):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return fallback


def run_of(source):
    with urllib.request.urlopen(f"{SOURCE}/{source.model}/static/meta.json", timeout=30) as response:
        meta = json.loads(response.read())
    return {"run": meta["last_run_initialisation_time"] // HOUR, "available": meta["last_run_availability_time"]}


# --- Gitter ------------------------------------------------------------------------------------------------------


def read_grid(model, folder):
    subprocess.run([sys.executable, READER / "grid.py", model, folder], check=True)
    return np.load(folder / "height.npy")


def all_places(folder):
    """Gitter → Breiten, Längen und Höhen aller Zellen"""
    places = {"eueps": grids.eu_eps_places()}
    for name, (model, _) in grids.NATIVE.items():
        if name != "eueps":
            height = read_grid(model, folder / name).ravel()
            places[name] = np.load(folder / name / "lat.npy"), np.load(folder / name / "lon.npy"), height
    places["ifs"] = (*grids.ifs_places(), read_grid(grids.IFS_MODEL, folder / "ifs").ravel())
    for name, (model, *geometry) in grids.REGULAR.items():
        height = read_grid(model, folder / name)
        places[name] = (*grids.regular_places(height.shape, *geometry), height.ravel())
        for same, other in grids.SAME_CELLS.items():
            if name == "quarterdegree":
                places[same] = (*places[name][:2], read_grid(other, folder / same).ravel())
    return places


def update_grid(work, state, now):
    """Die Gitter ändern sich nur, wenn ein Wetterdienst sein Modell umbaut; einmal im Monat wird nachgesehen."""
    if state.get("grid", {}).get("format") == grids.FORMAT and now - state["grid"]["built"] < GRID_DAYS * 86400:
        return False
    fresh, cells = work / "site/grid-new", work / "cells"
    shutil.rmtree(fresh, ignore_errors=True)
    shutil.rmtree(cells, ignore_errors=True)
    cells.mkdir(parents=True)
    with tempfile.TemporaryDirectory() as folder:
        places = all_places(pathlib.Path(folder))
        for name, ids in grids.write(fresh, places).items():
            lat, lon, height = places[name]
            np.savez(cells / f"{name}.npz", ids=ids, total=len(lat), lat=lat[ids], lon=lon[ids], height=height[ids])
    swap(fresh, work / "site/grid")
    state["grid"] = {"format": grids.FORMAT, "built": now}
    return True


def swap(fresh, folder):
    shutil.rmtree(folder, ignore_errors=True)
    fresh.rename(folder)


# --- Werte --------------------------------------------------------------------------------------------------------


def read_cells(source, names, shape, cells, first, count, meta):
    """Startet das Leseprogramm; None, wenn der Lauf noch hochgeladen wird. Zeitschritte zählen in Einheiten der Quelle."""
    is_uploading = time.time() - meta["available"] < UPLOAD_SECONDS
    with tempfile.TemporaryDirectory() as name:
        folder = pathlib.Path(name)
        np.save(folder / "cells.npy", cells)
        job = {
            "model": source.model, "shape": shape, "cells": str(folder / "cells.npy"), "per_file": source.per_file, "first": first, "count": count,
            "fields": {name: source_scale(source, name) for name in names},
            "wait_for": [name for name in names if is_uploading and (source.model, name) not in NOT_IN_EVERY_RUN],
            "fresh": meta["available"] - FRESH_SLACK, "run": meta["run"] * HOUR // source.step,
        }
        (folder / "job.json").write_text(json.dumps(job))
        done = subprocess.run([sys.executable, READER / "cells.py", folder / "job.json", folder / "out"], check=False)
        if done.returncode == NOT_READY:
            return None
        done.check_returncode()
        return {name: np.load(folder / "out" / f"{name}.npy") for name in names}


def sum_quarters(codes, name):
    """Stundenwerte aus den vier Viertelstunden davor. `codes` beginnt mit der ersten Viertelstunde nach einer vollen Stunde. Liefert Zahlen und Faktor:
    Mengen werden addiert, Strahlung gemittelt (vierfacher Faktor statt Teilen), übrige Werte gelten zur vollen Stunde."""
    parts = codes.reshape(len(codes), -1, 4)
    if name in ("freezing_level_height", "cape"):
        return parts[:, :, 3], 1
    missing = (parts == cellpack.MISSING).any(axis=2)
    return np.where(missing, cellpack.MISSING, parts.sum(axis=2, dtype=np.int32)).astype(np.int16), 4 if name.endswith("_radiation") else 1


def quarter_series(source, codes, model):
    """Stunden aus Viertelstunden und, beim stündlichen Modell, die nächsten Viertelstunden selbst: Name, Faktor, Zeitschritt, Beginn, Zahlen"""
    entries = []
    for name in HOURS_OF_QUARTERS:
        hourly, factor = sum_quarters(codes[name], name)
        target = name if model.name == "ruc" else f"hourly_{name}"
        entries.append((target, source_scale(source, name) * factor, 4, 0, hourly))
    if model.name == "ruc":
        # Ohne die erste Stunde: So endet der erste Wert 15 Minuten nach `first`
        part = slice(4, 4 * (HOURS_BEFORE + QUARTER_HOURS_AHEAD + 1))
        direct, diffuse = codes["direct_radiation"][:, part], codes["diffuse_radiation"][:, part]
        missing = (direct == cellpack.MISSING) | (diffuse == cellpack.MISSING)
        for name in ("precipitation", "snowfall_water_equivalent"):
            entries.append((f"quarter_{name}", source_scale(source, name), 1, QUARTER_START, codes[name][:, part]))
        entries.append(("quarter_shortwave_radiation", 1, 1, QUARTER_START, np.where(missing, cellpack.MISSING, direct + diffuse).astype(np.int16)))
    return entries


def end_of(codes_by_name):
    """Erster Zeitschritt, zu dem irgendeiner Zelle irgendeine Größe fehlt"""
    ends = []
    for codes in codes_by_name.values():
        gaps = np.where((codes == cellpack.MISSING).any(axis=0))[0]
        ends.append(int(gaps[0]) if len(gaps) else codes.shape[1])
    return min(ends)


def in_west(cells):
    margin = WEST["margin"]
    return (cells["lat"] >= WEST["south"] - margin) & (cells["lat"] < WEST["north"] + margin) & (cells["lon"] < WEST["east"] + margin)


def start_of(model, name, state, first):
    """Beginn außerhalb des Westens, in Stunden nach `first`"""
    before = state["models"].get(AFTER.get(model.name), {}).get("end")
    if before is None or (model.name, name) in ALWAYS_WHOLE:
        return 0
    return max(0, before - OVERLAP - first)


def write_part(folder, model, source, names, ids, size, grid, state, metas, first):
    """Liest Zellen und schreibt ihre Kacheln. Liefert Bytes und Ende der Werte; None, wenn der Lauf noch nicht ganz da ist."""
    total = int(grid["total"])
    tiles, cells = cellpack.tiles_of(ids, size, total)
    unique, back = np.unique(cells, return_inverse=True)
    shape = [1, total] if "shape" not in grid else grid["shape"]
    per_step = source.step // HOUR
    begin = first // per_step
    codes = read_cells(source, names, shape, unique, begin, (first + HOURS_BEFORE + HOURS_AHEAD) // per_step + 1 - begin, metas[source.model])
    if codes is None:
        return None
    entries = [(name, file_scale(source, name), 4 * per_step, 0, codes[name]) for name in names]
    if model.quarters and size == model.tile:
        count = 4 * (HOURS_BEFORE + HOURS_AHEAD + 1)
        extra = read_cells(model.quarters, HOURS_OF_QUARTERS, shape, unique, (first - 1) * 4 + 1, count, metas[model.quarters.model])
        if extra is None:
            return None
        entries += quarter_series(model.quarters, extra, model)
    series = []
    for name, scale, quarters, start, values in entries:
        late = start_of(model, name, state, first) // per_step if quarters >= 4 else start
        series.append(cellpack.Series(FIELDS.index(name), scale, quarters, values[back], start, late))
    west = np.isin(tiles, np.unique(grid["ids"][in_west(grid)] // size)) if model.name in WHOLE_IN_WEST else np.zeros(len(tiles), bool)
    size_written = cellpack.write(folder, tiles, size, west, series, begin * per_step, metas[source.model]["run"])
    # Viertelstunden enden früher als die Stunden desselben Laufs; die Lücke danach füllt das nächste Modell
    hourly = {name: values for name, _, quarters, _, values in entries if quarters >= 4}
    return size_written, begin * per_step + end_of(hourly) * per_step


def update_model(work, model, state, metas, now):
    """Schreibt die Dateien eines Modells neu; False, wenn sein Lauf noch hochgeladen wird."""
    cells = np.load(work / f"cells/{model.grid}.npz") if model.name not in grids.SAME_CELLS else np.load(work / f"cells/{model.name}.npz")
    grid = dict(cells)
    grid_name = model.grid
    if grid_name in grids.REGULAR:
        grid["shape"] = [int(side) for side in {"quarterdegree": (721, 1440), "gfs013": (1536, 3072), "knmi": (390, 390)}[grid_name]]
    chosen = in_west(grid) if model.name in ONLY_WEST else np.ones(len(grid["ids"]), bool)
    first = now // HOUR - HOURS_BEFORE
    source = model.base[0]
    folder, high = work / f"site/{model.name}-new", work / f"site/{model.name}-high-new"
    for old in (folder, high):
        shutil.rmtree(old, ignore_errors=True)
    result = write_part(folder, model, source, source.fields, grid["ids"][chosen], model.tile, grid, state, metas, first)
    if result is None:
        return False
    written, end = result
    if model.high:
        tall = chosen & (grid["height"] > HIGH_FROM.get(model.grid, grids.SEA - 1))
        part = write_part(high, model, source, model.high, grid["ids"][tall], model.high_tile, grid, state, metas, first)
        if part is None:
            return False
        written, end = written + part[0], min(end, part[1])
        swap(high, work / f"site/{model.name}-high")
    swap(folder, work / f"site/{model.name}")
    state["models"][model.name] = {"run": metas[source.model]["run"], "available": metas[source.model]["available"], "end": end}
    ahead = end - now // HOUR
    reach = f"Werte bis {ahead} Stunden voraus" if ahead > 0 else "eine Größe fehlt an einzelnen Zellen"
    print(f"{model.name}: {written / 1e6:.1f} MB, {reach}", flush=True)
    return True


def is_current(model, metas, state):
    known = state["models"].get(model.name, {})
    return all(metas[source.model]["run"] == known.get("run") for source in model.sources) and metas[model.base[0].model]["available"] == known.get("available")


def is_complete(model, metas):
    """Alle Quellen nennen denselben Lauf."""
    return len({metas[source.model]["run"] for source in model.sources}) == 1


def bring_up_to_date(work, model, state, now):
    """Liefert, ob das Modell jetzt den jüngsten Lauf zeigt und ob sich Dateien geändert haben."""
    try:
        metas = {source.model: run_of(source) for source in model.sources}
        if is_current(model, metas, state):
            return True, False
        written = is_complete(model, metas) and update_model(work, model, state, metas, now)
        return written, written
    except (OSError, subprocess.CalledProcessError, KeyError, ValueError) as error:
        # Die übrigen Modelle kommen trotzdem
        print(f"::warning title=Vorhersage::{model.name}: {error}", flush=True)
        return False, False


def update(work, only=None, now=None):
    """Ein Durchgang; liefert, ob es etwas zu veröffentlichen gibt."""
    now = int(time.time()) if now is None else now
    (work / "site").mkdir(parents=True, exist_ok=True)
    state = read_json(work / "state.json", {"models": {}, "behind": {}})
    has_changed = update_grid(work, state, now)
    for model in MODELS:
        if only and model.name not in only:
            continue
        is_up_to_date, has_written = bring_up_to_date(work, model, state, now)
        has_changed = has_changed or has_written
        if is_up_to_date:
            state["behind"].pop(model.name, None)
        else:
            state["behind"].setdefault(model.name, now)
        (work / "state.json").write_text(json.dumps(state))
    has_news = publish(work, state, now, has_changed)
    (work / "state.json").write_text(json.dumps(state))
    return has_news


def reason_to_stop(work, state, now):
    """Warum die App gerade besser Open-Meteo fragt; sonst None"""
    late = [model.name for model in MODELS
            if model.name not in state["models"] or now - state["behind"].get(model.name, now) > model.max_lag * HOUR]
    if late:
        return f"zu alt: {', '.join(late)}"
    return "weicht von Open-Meteo ab" if read_json(work / "vergleich.json", {}).get("off") else None


def publish(work, state, now, has_changed):
    """Schreibt latest.json; liefert, ob die Ablage neu veröffentlicht werden muss."""
    path = work / "site/latest.json"
    reason = reason_to_stop(work, state, now)
    has_switched = read_json(path, {}).get("reason") != reason
    path.write_text(json.dumps({
        "format": FORMAT, "checked": now, "usable": reason is None, "reason": reason, "gridBuilt": state["grid"]["built"], "area": grids.AREA,
        "runs": {name: entry["run"] for name, entry in state["models"].items()},
    }))
    if not has_changed and not has_switched and now - state.get("published", 0) < RENEW_HOURS * HOUR:
        return False
    state["published"] = now
    return True


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Vorhersage in kleinen Dateien bereitstellen")
    parser.add_argument("work", type=pathlib.Path)
    parser.add_argument("--only", nargs="*", help="nur diese Modelle, zum Ausprobieren")
    parser.add_argument("--output", type=pathlib.Path, help="Datei für die Ergebnisse, im Ablauf $GITHUB_OUTPUT")
    options = parser.parse_args()
    has_news = update(options.work, options.only)
    if options.output:
        with options.output.open("a") as file:
            file.write(f"changed={'true' if has_news else 'false'}\n")
