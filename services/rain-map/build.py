"""BEST WEATHER — bereitet die Regenvorhersage des DWD für die Karte auf

Aufruf: python build.py ORDNER

    ORDNER/site/     wird veröffentlicht: latest.json und je Modell die beiden jüngsten Läufe (Format: rainpack.py)
    ORDNER/archive/  Läufe von 0 und 12 Uhr UTC aus zwei Tagen für den Vergleich mit dem Radar (check.py)

Der Ordner bleibt zwischen zwei Aufrufen erhalten; was schon da ist, wird nicht neu gerechnet. Der Lauf davor bleibt liegen, weil offene
Apps ihn noch benutzen. Ist der DWD nicht erreichbar, bleibt alles, wie es ist. Erst wenn beide Modelle zu alt für die App sind, meldet
das Skript einen Fehler.
"""

import argparse
import datetime as dt
import json
import pathlib
import shutil

import numpy as np

from dwd import UTC, Regridder, has_step, load_rates, newest_runs
from rainpack import BLOCK_STEPS, FORMAT, GRID, RATE_MINUTES, STEP_MINUTES, TILE, encode_rates, write_run

#: ICON-D2-RUC rechnet stündlich 27 Stunden voraus, ICON-D2 alle drei Stunden 48 Stunden.
MODELS = {"ruc": ("icon-d2-ruc", 27), "d2": ("icon-d2", 48)}
#: So lange benutzt die App einen Lauf (MAX_AGE in features/map/rainPackSource.js).
MAX_AGE = {"ruc": dt.timedelta(hours=6), "d2": dt.timedelta(hours=12)}
#: So viele Läufe werden zurückgegangen, bis einer vollständig ist.
MAX_RUNS_BACK = 4
KEPT_RUNS = 2
ARCHIVE_HOURS = (0, 12)
ARCHIVE_AGE = dt.timedelta(hours=60)
LAYOUT = {"format": FORMAT, "grid": GRID, "tile": TILE, "stepMinutes": STEP_MINUTES, "rateMinutes": RATE_MINUTES, "blockSteps": BLOCK_STEPS}
SOURCE = "Datenbasis: Deutscher Wetterdienst (CC BY 4.0), auf ein anderes Raster gebracht und gerundet"


def stamp_of(run):
    return f"{run:%Y%m%d%H}"


def run_of(path):
    """Startzeit des Laufs aus einem Namen wie „d2-2026122906“."""
    return dt.datetime.strptime(path.stem.split("-")[1], "%Y%m%d%H").replace(tzinfo=UTC)


def find_run(model, hours):
    for run in newest_runs(model)[:MAX_RUNS_BACK]:
        if has_step(model, run, hours * 60):
            return run
    raise RuntimeError(f"{model}: kein vollständiger Lauf")


def read_known(site):
    """Modelle des zuletzt geschriebenen Verzeichnisses; passt es nicht zum Format, wird alles neu gerechnet."""
    try:
        known = json.loads((site / "latest.json").read_text())
        return known["models"] if all(known[key] == value for key, value in LAYOUT.items()) else {}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def prune(root, now):
    for name in MODELS:
        for old in sorted((root / "site").glob(f"{name}-*"))[:-KEPT_RUNS]:
            shutil.rmtree(old)
    for path in (root / "archive").glob("*.npz"):
        if now - run_of(path) > ARCHIVE_AGE:
            path.unlink()


def build(root, now):
    """Bringt den Ordner auf den neuesten Stand. Zurück kommt, ob sich etwas geändert hat."""
    site, archive = root / "site", root / "archive"
    archive.mkdir(parents=True, exist_ok=True)
    models, regrid, has_changed = read_known(site), None, False
    for name, (model, hours) in MODELS.items():
        try:
            run = find_run(model, hours)
            run_text = f"{run:%Y-%m-%dT%H:%M}Z"
            if models.get(name, {}).get("run") == run_text:
                print(f"{model}: Lauf {run_text} ist schon veröffentlicht")
                continue
            regrid = regrid or Regridder()
            frames = load_rates(model, run, hours, regrid, encode_rates)
        except (OSError, RuntimeError, ValueError) as err:
            print(f"::warning title=Regenkarte::{model}: {err}")
            continue
        folder = site / f"{name}-{stamp_of(run)}"
        models[name] = {"run": run_text, "steps": len(frames), "blocks": write_run(folder, frames)}
        if run.hour in ARCHIVE_HOURS:
            np.savez_compressed(archive / f"{folder.name}.npz", frames=frames)
        has_changed = True
        files = list(folder.iterdir())
        print(f"{model}: Lauf {run_text}, {len(files)} Dateien, {sum(file.stat().st_size for file in files) / 1e6:.1f} MB")
    if has_changed:
        (site / "latest.json").write_text(json.dumps({**LAYOUT, "source": SOURCE, "builtAt": f"{now:%Y-%m-%dT%H:%M}Z", "models": models}))
    prune(root, now)
    return has_changed, models


def is_usable(models, now):
    return any(now - dt.datetime.strptime(models[name]["run"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC) < age for name, age in MAX_AGE.items() if name in models)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Regenvorhersage des DWD für die Karte aufbereiten")
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("--output", type=pathlib.Path, help="Datei, in die GitHub Actions das Ergebnis geschrieben haben möchte")
    options = parser.parse_args()
    started = dt.datetime.now(UTC)
    changed, current = build(options.folder, started)
    if options.output:
        with options.output.open("a") as output:
            output.write(f"changed={str(changed).lower()}\n")
    if not is_usable(current, started):
        raise SystemExit("Beide Modelle sind zu alt: Die App zeigt jetzt die stündlichen Raster")
