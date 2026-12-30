"""BEST WEATHER — vergleicht die Regenkarten jeden Tag mit den Messungen und lernt daraus

Aufruf: python check.py ORDNER ZIEL

Im Ordner liegen die Läufe, die build.py unverändert aufgehoben hat. Mit dem Radar werden
sie einmal am Tag verglichen, mit den Regenmessern alle paar Stunden, weil deren Dateien nur den laufenden Tag enthalten und niemand weiß,
welcher Start des Ablaufs der letzte des Tages ist. Ins Ziel kommen:

    verlauf.csv     Aussehen und Lage gegenüber dem Radar, für Menschen
    lernen.jsonl    je Tag und Modell die Häufigkeit jeder Regenstärke, vorhergesagt und an den Regenmessern gemessen, dazu die Probe
    korrektur.json  Stand des Lernens (learn.py); build.py liest daraus, ob eine Tabelle gilt

- detail: Streuung der Unterschiede auf wenigen Kilometern gegenüber dem Radar in Prozent. Unter 70 wirkt die Karte verwaschen.
- treffer: Fractions Skill Score für 0,3 mm/h im Umkreis von rund 24 km; 1 ist perfekt, 0 kein Zusammenhang.
"""

import argparse
import datetime as dt
import json
import pathlib
import urllib.error
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from scipy.ndimage import gaussian_filter, uniform_filter

import learn
from build import MODELS, run_of
from dwd import UTC
from gauges import Gauges
from radar import COLS, ROWS, Radar
from rainpack import MISSING, STEP_MINUTES, decode_rates, encode_rates

HEADER = "datum;modell;vorlauf_h;vergleiche;detail;treffer"
#: So oft wird der Eintrag des laufenden Tages erneuert; jedes Mal werden rund 1300 kleine Dateien geladen.
LEARN_EVERY = dt.timedelta(hours=3)
STEP = dt.timedelta(minutes=STEP_MINUTES)
EVERY_HOURS = 3
BANDS = ((0, 6), (7, 12), (13, 24), (25, 47))
MIN_DETAIL = 0.7
#: Mit weniger nasser Fläche sagt ein Vergleich nichts aus.
MIN_WET_SHARE = 0.01
WET_RATE = 0.1
SKILL_RATE, SKILL_CELLS = 0.3, 11
DETAIL_CELLS = 5
#: Ein Bild zeigt die Viertelstunde ab der vollen Stunde, ein Radarbild die fünf Minuten davor: Beide Mitten liegen bei :07.
RADAR_AFTER = dt.timedelta(minutes=10)
PARALLEL = 3
#: Die Karte zeigt einen Lauf frühestens eine Stunde nach seinem Beginn.
FIRST_LEAD = dt.timedelta(hours=1)
MIN_GAUGE_SHARE = 0.5
KEPT_DAYS = 400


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
    if (measured[covered] >= WET_RATE).mean() < MIN_WET_SHARE:
        return None
    miss, total = skill_parts(forecast, measured, covered)
    return {"detail": detail(forecast, covered) / detail(measured, covered), "miss": miss, "total": total}


def summarize(results, day):
    """Zeilen für den Verlauf und Warnungen aus Einträgen (Modell, Vorlauf in Stunden, Kennzahlen)."""
    rows, warnings = [], []
    for model in MODELS:
        for first, last in BANDS:
            found = [values for name, hour, values in results if name == model and first <= hour <= last]
            total = sum(values["total"] for values in found)
            if not total:
                continue
            share, skill = float(np.mean([values["detail"] for values in found])), 1 - sum(values["miss"] for values in found) / total
            rows.append(f"{day};{model};{first}-{last};{len(found)};{share * 100:.0f};{skill:.2f}")
            if share < MIN_DETAIL:
                warnings.append(f"{model}, {first} bis {last} Stunden voraus: nur {share:.0%} der Einzelheiten des Radars")
    return rows or [f"{day};;;0;;"], warnings


def load_runs(archive):
    """Aufgehobene Läufe als (Modell, Start, Bilder); kopiert wird nur der Ausschnitt, damit alle in den Speicher passen."""
    return [(path.stem.split("-")[0], run_of(path), np.load(path)["frames"][:, ROWS, COLS].copy()) for path in sorted(archive.glob("*.npz"))]


def check_radar(runs, now):
    """Vergleicht jede dritte Stunde der letzten 24."""
    radar, results = Radar(), []
    newest = now.replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=1)
    times = [newest - dt.timedelta(hours=back) for back in range(0, 24, EVERY_HOURS)]

    def load(at):
        try:
            return radar.rates(at + RADAR_AFTER)
        except (urllib.error.HTTPError, StopIteration):
            return None

    with ThreadPoolExecutor(PARALLEL) as pool:
        measured = dict(zip(times, pool.map(load, times)))
    for model, run, frames in runs:
        for at in times:
            step = (at - run) // STEP
            if not 0 <= step < len(frames) or measured[at] is None:
                continue
            values = compare(np.nan_to_num(decode_rates(frames[step])), measured[at], radar.covered)
            if values:
                results.append((model, step * STEP_MINUTES // 60, values))
    return results


def misses(rates, measured, row, col):
    """Quadrat des Abstands zwischen dem nassen Anteil der Umgebung und der Messung, summiert je Schwelle."""
    known = ~np.isnan(measured)
    nearby = [uniform_filter((rates >= rate).astype(np.float32), SKILL_CELLS)[row, col] for rate in learn.RATES]
    return np.array([((share - (measured >= rate)) ** 2)[known].sum() for share, rate in zip(nearby, learn.RATES)])


def learn_day(runs, gauges, start, table):
    """Eintrag eines Modells für den Tag ab `start` oder None. `table` stammt nur aus den Tagen davor."""
    forecast, measured = np.zeros(learn.CODES, dtype=int), np.zeros(learn.CODES, dtype=int)
    raw, corrected, count = np.zeros(len(learn.RATES)), np.zeros(len(learn.RATES)), 0
    for at in (start + step * STEP for step in range(dt.timedelta(days=1) // STEP)):
        rates = gauges.rates(at)
        if (~np.isnan(rates)).mean() < MIN_GAUGE_SHARE:
            continue
        for run, frames in runs:
            step = (at - run) // STEP
            if at - run < FIRST_LEAD or step >= len(frames):
                continue
            codes = frames[step][gauges.row, gauges.col]
            known = ~np.isnan(rates) & (codes != MISSING)
            seen = np.where(known, rates, np.nan)
            forecast += learn.histogram(codes[known])
            measured += learn.histogram(encode_rates(rates[known]))
            if table:
                raw += misses(np.nan_to_num(decode_rates(frames[step])), seen, gauges.row, gauges.col)
                corrected += misses(np.nan_to_num(decode_rates(learn.correct(frames[step], table))), seen, gauges.row, gauges.col)
                count += int(known.sum())
    if not measured.sum():
        return None
    trial = {"raw": np.round(raw / count, 6).tolist(), "corrected": np.round(corrected / count, 6).tolist()} if count else None
    return {"forecast": forecast.tolist(), "measured": measured.tolist(), "trial": trial}


def learn_from(runs, gauges, records, day):
    """Neue Einträge des Tages für alle Modelle."""
    start, found = dt.datetime.fromisoformat(day).replace(tzinfo=UTC), []
    for model in MODELS:
        known = [record for record in records if record["model"] == model]
        entry = learn_day([(run, frames) for name, run, frames in runs if name == model], gauges, start, learn.learn_table(known, day))
        if entry:
            found.append({"day": day, "model": model, **entry})
    return found


def decide(records, day, before, now):
    """Stand für korrektur.json. Beurteilt wird mit dem heutigen Tag, die Tabelle gilt ab dem nächsten Lauf."""
    tomorrow = f"{dt.date.fromisoformat(day) + dt.timedelta(days=1)}"
    models = {}
    for model in MODELS:
        known = [record for record in records if record["model"] == model]
        table = learn.learn_table(known, tomorrow)
        state = learn.judge(known, tomorrow, before.get(model, {}).get("active", False))
        models[model] = {**state, "active": state["active"] and table is not None, "modelToGauges": learn.ratios(known, tomorrow), "table": table}
    return {"updated": f"{now:%Y-%m-%dT%H:%M}Z", "models": models}


def read_json(path, fallback):
    try:
        return json.loads(path.read_text())
    except (OSError, ValueError):
        return fallback


def update_history(path, runs, now, day):
    known = path.read_text().splitlines() if path.exists() else [HEADER]
    # Eine Datei mit anderen Spalten beginnt neu
    known = known if known[0] == HEADER else [HEADER]
    if known[-1].startswith(day):
        return
    rows, warnings = summarize(check_radar(runs, now), day)
    path.write_text("\n".join([*known, *rows]) + "\n")
    print("\n".join([HEADER, *rows]))
    for text in warnings:
        print(f"::warning title=Regenkarte::{text}")


def is_due(state, now):
    """Neuer Tag oder lange genug her? Ohne lesbaren Stand immer."""
    try:
        updated = dt.datetime.strptime(state["updated"], "%Y-%m-%dT%H:%MZ").replace(tzinfo=UTC)
    except (KeyError, TypeError, ValueError):
        return True
    return updated.date() != now.date() or now - updated >= LEARN_EVERY


def update_learning(target, runs, now, day):
    """Erneuert den Eintrag des Tages mit allen Stunden, die schon gemessen sind."""
    path, state_path = target / "lernen.jsonl", target / "korrektur.json"
    state = read_json(state_path, {})
    if not is_due(state, now):
        return
    records = [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []
    oldest = f"{dt.date.fromisoformat(day) - dt.timedelta(days=KEPT_DAYS)}"
    found = learn_from(runs, Gauges(), records, day)
    renewed = {(record["day"], record["model"]) for record in found}
    records = [record for record in records if record["day"] > oldest and (record["day"], record["model"]) not in renewed] + found
    state = decide(records, day, state.get("models", {}), now)
    path.write_text("".join(json.dumps(record, separators=(",", ":")) + "\n" for record in records))
    state_path.write_text(json.dumps(state, ensure_ascii=False, indent=2) + "\n")
    for model, entry in state["models"].items():
        print(f"{model}: {entry['reason']}; Modell zu Regenmesser {entry['modelToGauges']}")


def main():
    parser = argparse.ArgumentParser(description="Regenkarten mit den Messungen vergleichen und daraus lernen")
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("target", type=pathlib.Path)
    options, now = parser.parse_args(), dt.datetime.now(UTC)
    day, runs, failed = f"{now:%Y-%m-%d}", load_runs(options.folder / "archive"), False
    # Fällt eine der beiden Messungen aus, zählt die andere trotzdem
    for update in (lambda: update_history(options.target / "verlauf.csv", runs, now, day), lambda: update_learning(options.target, runs, now, day)):
        try:
            update()
        except (OSError, RuntimeError, ValueError) as err:
            print(f"::warning title=Regenkarte::Vergleich mit den Messungen: {err}")
            failed = True
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
