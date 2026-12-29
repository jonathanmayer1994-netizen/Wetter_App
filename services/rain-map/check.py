"""BEST WEATHER — vergleicht die Regenkarten der letzten zwei Tage mit dem Radar

Aufruf: python check.py ORDNER VERLAUF.csv

Im Ordner liegen die Läufe, die build.py aufgehoben hat. Zu jedem wird jede dritte Stunde, für die der DWD noch ein Radarbild vorhält
(gut 48 Stunden), mit der Messung verglichen. Das Ergebnis kommt einmal am Tag als Zeilen in die Datei; so entsteht über die
Jahreszeiten ein Bild davon, wie gut die Karte ist.

- detail: Streuung der Unterschiede auf wenigen Kilometern gegenüber dem Radar in Prozent. Unter 70 wirkt die Karte verwaschen.
- flaeche: nasse Fläche gegenüber dem Radar in Prozent.
- treffer: Fractions Skill Score für 0,3 mm/h im Umkreis von rund 24 km; 1 ist perfekt, 0 kein Zusammenhang.
"""

import argparse
import datetime as dt
import pathlib
import urllib.error
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy.ndimage import gaussian_filter, uniform_filter

from build import MODELS, run_of
from dwd import UTC
from radar import COLS, ROWS, Radar
from rainpack import STEP_MINUTES, decode_rates

HEADER = "datum;modell;vorlauf_h;vergleiche;detail;flaeche;treffer"
STEPS_PER_HOUR = 60 // STEP_MINUTES
EVERY_HOURS = 3
BANDS = ((0, 6), (7, 12), (13, 24), (25, 47))
MIN_DETAIL = 0.7
#: Mit weniger nasser Fläche sagt ein Vergleich nichts aus.
MIN_WET_SHARE = 0.01
WET_RATE = 0.1
SKILL_RATE, SKILL_CELLS = 0.3, 11
DETAIL_CELLS = 5
RADAR_KEPT = dt.timedelta(hours=47)
#: Ein Bild zeigt die Viertelstunde ab der vollen Stunde, ein Radarbild die fünf Minuten davor: Beide Mitten liegen bei :07.
RADAR_AFTER = dt.timedelta(minutes=10)
PARALLEL = 3


def detail(rates, covered):
    """Streuung der feinen Unterschiede; die Wurzel dämpft einzelne starke Kerne."""
    root = np.sqrt(rates)
    return (root - gaussian_filter(root, DETAIL_CELLS))[covered].var()


def skill_parts(forecast, measured, covered):
    """Zähler und Nenner der Trefferquote; summiert wird über alle Zeitpunkte."""
    weight = uniform_filter(covered.astype(float), SKILL_CELLS)[covered]
    ours, theirs = (uniform_filter(((rates >= SKILL_RATE) & covered).astype(float), SKILL_CELLS)[covered] / weight for rates in (forecast, measured))
    return ((ours - theirs) ** 2).sum(), (ours ** 2 + theirs ** 2).sum()


def compare(forecast, measured, covered):
    """Kennzahlen eines Zeitpunkts oder None, wenn es fast überall trocken war."""
    wet = (measured[covered] >= WET_RATE).mean()
    if wet < MIN_WET_SHARE:
        return None
    miss, total = skill_parts(forecast, measured, covered)
    return {"detail": detail(forecast, covered) / detail(measured, covered), "area": (forecast[covered] >= WET_RATE).mean() / wet, "miss": miss, "total": total}


def summarize(results, day):
    """Zeilen für den Verlauf und Warnungen aus Einträgen (Modell, Vorlauf in Stunden, Kennzahlen)."""
    rows, warnings = [], []
    for model in MODELS:
        for first, last in BANDS:
            found = [values for name, hour, values in results if name == model and first <= hour <= last]
            if not found:
                continue
            share, area = (float(np.mean([values[key] for values in found])) for key in ("detail", "area"))
            skill = 1 - sum(values["miss"] for values in found) / sum(values["total"] for values in found)
            rows.append(f"{day};{model};{first}-{last};{len(found)};{share * 100:.0f};{area * 100:.0f};{skill:.2f}")
            if share < MIN_DETAIL:
                warnings.append(f"{model}, {first} bis {last} Stunden voraus: nur {share:.0%} der Einzelheiten des Radars")
    return rows or [f"{day};;;0;;;"], warnings


def check(archive, now):
    radar, results = Radar(), []
    runs = [(path.stem.split("-")[0], run_of(path), np.load(path)["frames"][:, ROWS, COLS]) for path in sorted(archive.glob("*.npz"))]
    wanted = [(model, run + dt.timedelta(hours=hour), hour, frames[hour * STEPS_PER_HOUR]) for model, run, frames in runs
              for hour in range(0, len(frames) // STEPS_PER_HOUR, EVERY_HOURS)]
    wanted = [entry for entry in wanted if now - RADAR_KEPT < entry[1] < now - dt.timedelta(minutes=30)]
    times = sorted({at for _, at, _, _ in wanted})

    def load(at):
        try:
            return radar.rates(at + RADAR_AFTER)
        except (urllib.error.HTTPError, StopIteration):
            return None

    with ThreadPoolExecutor(PARALLEL) as pool:
        measured = dict(zip(times, pool.map(load, times)))
    for model, at, hour, codes in wanted:
        values = measured[at] is not None and compare(np.nan_to_num(decode_rates(codes)), measured[at], radar.covered)
        if values:
            results.append((model, hour, values))
    return results


def main():
    parser = argparse.ArgumentParser(description="Regenkarten mit dem Radar vergleichen")
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("history", type=pathlib.Path)
    options, now = parser.parse_args(), dt.datetime.now(UTC)
    known = options.history.read_text().splitlines() if options.history.exists() else [HEADER]
    day = f"{now:%Y-%m-%d}"
    if known[-1].startswith(day):
        return
    rows, warnings = summarize(check(options.folder / "archive", now), day)
    options.history.write_text("\n".join([*known, *rows]) + "\n")
    print("\n".join([HEADER, *rows]))
    for text in warnings:
        print(f"::warning title=Regenkarte::{text}")


if __name__ == "__main__":
    main()
