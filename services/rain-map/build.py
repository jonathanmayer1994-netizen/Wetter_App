"""BEST WEATHER — bereitet die Vorhersagen des DWD für die Karte auf: hier den Regen, in values.py alle übrigen Werte

Aufruf: python build.py ORDNER [--correction korrektur.json]

    ORDNER/site/     wird veröffentlicht: latest.json und je Modell die beiden jüngsten Läufe (Format: rainpack.py)
    ORDNER/archive/  Läufe aus drei Tagen, mindestens zehn Stunden auseinander, für den Vergleich mit den Messungen (check.py), immer unverändert

Hat check.py eine Korrektur freigegeben, wird sie auf die veröffentlichten Läufe angewendet (learn.py).

Der Ordner bleibt zwischen zwei Aufrufen erhalten; was schon da ist, wird nicht neu gerechnet. Der Lauf davor bleibt liegen, weil offene
Apps ihn noch benutzen. Ist der DWD nicht erreichbar, bleibt alles, wie es ist. Was für die App zu alt ist, steht unter `stale` im Ergebnis;
der Ablauf meldet es erst nach dem Veröffentlichen als Fehler, damit alles Übrige trotzdem erscheint.
"""

import argparse
import datetime as dt
import json
import pathlib
import shutil

import numpy as np

import learn
import values
from dwd import UTC, Regridder, has_step, load_rates, newest_runs
from radar import learned_share
from rainpack import BLOCK_STEPS, FORMAT, GRID, RATE_MINUTES, STEP_MINUTES, TILE, encode_rates, write_run

#: ICON-D2-RUC rechnet stündlich 27 Stunden voraus, ICON-D2 alle drei Stunden 48 Stunden.
MODELS = {"ruc": ("icon-d2-ruc", 27), "d2": ("icon-d2", 48)}
#: So lange benutzt die App einen Lauf (MAX_AGE in features/map/rainPackSource.js).
MAX_AGE = {"ruc": dt.timedelta(hours=6), "d2": dt.timedelta(hours=12)}
#: So viele Läufe werden zurückgegangen, bis einer vollständig ist.
MAX_RUNS_BACK = 4
KEPT_RUNS = 2
#: Keine festen Uhrzeiten: GitHub lässt geplante Starts oft aus, ein bestimmter Lauf würde meist verpasst.
ARCHIVE_EVERY = dt.timedelta(hours=10)
ARCHIVE_AGE = dt.timedelta(hours=73)
LAYOUT = {"format": FORMAT, "grid": GRID, "tile": TILE, "stepMinutes": STEP_MINUTES, "rateMinutes": RATE_MINUTES, "blockSteps": BLOCK_STEPS}
SOURCE = "Datenbasis: Deutscher Wetterdienst (CC BY 4.0), auf ein anderes Raster gebracht und gerundet"
CORRECTED = ", Regenstärke an Regenmesser des DWD angepasst"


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


def read_values(site):
    """Eintrag der Kartenwerte, den values.py ins Verzeichnis geschrieben hat; er bleibt unverändert stehen."""
    try:
        return {"values": json.loads((site / "latest.json").read_text())["values"]}
    except (OSError, ValueError, KeyError, TypeError):
        return {}


def read_tables(path):
    """Freigegebene Tabellen je Modell. Fehlt die Datei oder ist sie beschädigt, gilt keine."""
    try:
        states = json.loads(path.read_text())["models"]
        tables = {name: states[name]["table"] for name in MODELS if states.get(name, {}).get("active")}
        return {name: table for name, table in tables.items() if learn.is_table(table)}
    except (AttributeError, OSError, ValueError, KeyError, TypeError):
        return {}


def prune(root, now):
    for name in MODELS:
        for old in sorted((root / "site").glob(f"{name}-*"))[:-KEPT_RUNS]:
            shutil.rmtree(old)
    for path in (root / "archive").glob("*.npz"):
        if now - run_of(path) > ARCHIVE_AGE:
            path.unlink()


def build(root, now, tables=None):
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
        table = (tables or {}).get(name)
        shown = frames
        if table:
            share = learned_share()
            shown = np.stack([learn.correct(frame, table, share) for frame in frames])
        folder = site / f"{name}-{stamp_of(run)}"
        models[name] = {"run": run_text, "steps": len(frames), "blocks": write_run(folder, shown), "corrected": bool(table)}
        if all(abs(run - run_of(path)) >= ARCHIVE_EVERY for path in archive.glob(f"{name}-*.npz")):
            np.savez_compressed(archive / f"{folder.name}.npz", frames=frames)
        has_changed = True
        files = list(folder.iterdir())
        size = sum(file.stat().st_size for file in files) / 1e6
        print(f"{model}: Lauf {run_text}, {len(files)} Dateien, {size:.1f} MB{', angepasst' if table else ''}")
    if has_changed:
        source = SOURCE + (CORRECTED if any(entry.get("corrected") for entry in models.values()) else "")
        manifest = {**LAYOUT, "source": source, "builtAt": f"{now:%Y-%m-%dT%H:%M}Z", "models": models, **read_values(site)}
        (site / "latest.json").write_text(json.dumps(manifest))
    prune(root, now)
    return has_changed, models


def is_usable(models, now):
    starts = {name: dt.datetime.strptime(entry["run"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC) for name, entry in models.items()}
    return any(now - starts[name] < age for name, age in MAX_AGE.items() if name in starts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Regenvorhersage des DWD für die Karte aufbereiten")
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("--output", type=pathlib.Path, help="Datei, in die GitHub Actions das Ergebnis geschrieben haben möchte")
    parser.add_argument("--correction", type=pathlib.Path, default=pathlib.Path("korrektur.json"), help="Ergebnis von check.py")
    options = parser.parse_args()
    started = dt.datetime.now(UTC)
    changed, current = build(options.folder, started, read_tables(options.correction))
    values_changed, values_current = values.build(options.folder)
    stale = " und ".join(name for name, usable in (("Regen", is_usable(current, started)), ("Kartenwerte", values.is_usable(values_current, started))) if not usable)
    if stale:
        print(f"Zu alt für die App: {stale}")
    if options.output:
        with options.output.open("a") as output:
            output.write(f"changed={str(changed or values_changed).lower()}\nstale={stale}\n")
