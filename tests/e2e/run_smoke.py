#!/usr/bin/env python3
"""
Startet alle Browser-Tests, mehrere zugleich, und zeigt am Ende, was nicht bestanden hat.

python3 tests/e2e/run_smoke.py                 alle Suiten
python3 tests/e2e/run_smoke.py map sport       nur diese
BW_ROOT=dist-web und BW_ENGINE=webkit wirken wie in app.py beschrieben. test_offline.py braucht den fertigen Bau,
test_ios.py den der iOS-App (dist-ios).
"""

import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent


def run(script):
    done = subprocess.run([sys.executable, str(script)], capture_output=True, text=True)
    print(f"\n=== {script.name} ===\n{done.stdout}{done.stderr}", flush=True)
    return script.name if done.returncode else None


def main():
    wanted = sys.argv[1:]
    scripts = [HERE / f"test_{name}.py" for name in wanted] or sorted(HERE.glob("test_*.py"))
    with ThreadPoolExecutor(max(2, min(4, (os.cpu_count() or 4) // 2))) as pool:
        failed = [name for name in pool.map(run, scripts) if name]
    print(f"\nNicht bestanden: {', '.join(failed)}" if failed else f"\nAlle {len(scripts)} Suiten bestanden")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
