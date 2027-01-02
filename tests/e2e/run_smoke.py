#!/usr/bin/env python3
"""
Startet die Browser-Tests, mehrere zugleich: jede Suite in der Technik von Safari und in der von Chrome, dazu jedes Zielgerät in
seiner eigenen. Zeigt von bestandenen Läufen eine Zeile, von roten das ganze Protokoll. Kein Lauf fragt einen Dienst im Internet.

python3 tests/e2e/run_smoke.py                  alles
python3 tests/e2e/run_smoke.py map sport        nur diese Suiten
python3 tests/e2e/run_smoke.py --shard 2/4      ein Viertel von allem, so teilt GitHub die Arbeit auf
BW_ENGINE=webkit beschränkt auf eine Technik, BW_ROOT=dist-web prüft den fertigen Bau (siehe app.py). test_offline.py braucht den
Bau in jedem Fall, test_ios.py den der iOS-App (dist-ios).
"""

import argparse
import contextlib
import os
import signal
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from visual_matrix import DEVICES

HERE = Path(__file__).resolve().parent
ENGINES = {"webkit": "Safari", "chromium": "Chrome"}
# Ungefähre Sekunden; das Längste zuerst, damit am Ende nicht ein Lauf allein übrig bleibt
SECONDS = {"map_data": 60, "map": 45, "map_bar": 45, "notifications": 50, "sport": 45, "runner": 5}
USUAL = 20
# Danach gilt ein Lauf als hängen geblieben
LIMIT = 300
# Schreibt bei SIGUSR1 alle Aufrufe, ohne macOS mit SIGABRT einen Absturzbericht melden zu lassen
TRACE_RUNNER = (
    "import faulthandler, os, runpy, signal, sys; "
    "faulthandler.register(signal.SIGUSR1, all_threads=True); "
    "sys.argv = sys.argv[1:]; "
    "sys.path.insert(0, os.path.dirname(os.path.abspath(sys.argv[0]))); "
    "runpy.run_path(sys.argv[0], run_name='__main__')"
)


def all_jobs(names):
    """(Name, Befehl, Technik oder None, geschätzte Sekunden)"""
    engines = [os.environ["BW_ENGINE"]] if os.environ.get("BW_ENGINE") else ENGINES
    suites = names or sorted(path.stem[len("test_"):] for path in HERE.glob("test_*.py"))
    jobs = [(f"{name} ({ENGINES[engine]})", [f"{HERE}/test_{name}.py"], engine, SECONDS.get(name, USUAL)) for name in suites for engine in engines]
    if not names:
        jobs += [(device, [f"{HERE}/visual_matrix.py", device], None, USUAL) for device in DEVICES]
    return sorted(jobs, key=lambda job: -job[3])


def share(jobs, part, parts):
    """Verteilt die Läufe so, dass jeder Teil etwa gleich lang dauert."""
    loads = [[0, []] for _ in range(parts)]
    for job in jobs:
        least = min(loads, key=lambda load: load[0])
        least[0] += job[3]
        least[1].append(job)
    return loads[part - 1][1]


def run(job):
    name, command, engine, _ = job
    start = time.monotonic()
    # Mit PYTHONFAULTHANDLER schreibt das Skript beim Abbruch, in welcher Zeile es hing
    env = {**os.environ, "PYTHONFAULTHANDLER": "1", **({"BW_ENGINE": engine} if engine else {})}
    # Eigene Gruppe: Sonst überlebt der Browser den Abbruch und bremst die folgenden Läufe
    process = subprocess.Popen(
        [sys.executable, "-c", TRACE_RUNNER, *command],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, env=env, start_new_session=True
    )
    try:
        log = process.communicate(timeout=LIMIT)[0]
        is_red = bool(process.returncode)
        if is_red and os.environ.get("GITHUB_ACTIONS"):
            # Steht als Anmerkung am Lauf, auch ohne das ganze Protokoll
            log += f"\n::error title={name}::" + "%0A".join(line.strip()[:300] for line in log.splitlines() if "✗" in line)
    except subprocess.TimeoutExpired:
        # SIGUSR1 statt SIGABRT: voller Traceback ohne „Python wurde unerwartet beendet“-Dialog auf macOS
        process.send_signal(signal.SIGUSR1)
        time.sleep(0.5)
        with contextlib.suppress(ProcessLookupError, PermissionError):  # schon alles beendet
            os.killpg(process.pid, signal.SIGKILL)
        log = process.communicate()[0]
        is_red = True
        place = "%0A".join(log.splitlines()[-25:])
        log += f"\n::error title={name} nach {LIMIT} s abgebrochen::{place}"
    print(f"{'✗' if is_red else '✓'} {name}: {time.monotonic() - start:.0f} s" + (f"\n{log}" if is_red else ""), flush=True)
    return name if is_red else None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("names", nargs="*")
    parser.add_argument("--shard", default="1/1")
    options = parser.parse_args()
    part, parts = map(int, options.shard.split("/"))
    jobs = share(all_jobs(options.names), part, parts)
    start = time.monotonic()
    # Ein Lauf wartet oft auf die Anzeige; zwei Kerne bleiben frei, damit Zeitprüfungen nicht an der Last scheitern
    cores = os.cpu_count() or 4
    with ThreadPoolExecutor(max(3, min(8, cores - 2))) as pool:
        failed = [name for name in pool.map(run, jobs) if name]
    took = f"{time.monotonic() - start:.0f} s"
    print(f"\nNicht bestanden ({took}): {', '.join(failed)}" if failed else f"\nAlle {len(jobs)} Läufe bestanden ({took})")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
