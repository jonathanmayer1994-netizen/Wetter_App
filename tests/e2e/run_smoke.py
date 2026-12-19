#!/usr/bin/env python3
"""
Deterministic E2E smoke runner for Best Weather (runs locally & in GitHub Actions CI).
Works directly with Python + Playwright (no pytest dependency required locally).
"""

import os
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
E2E_DIR = Path(__file__).resolve().parent

SMOKE_SUITES = [
    "test_notifications_suite.py",
    "test_daily_report_synthesis.py",
    "test_daily_condition_harmonization.py",
]


def main() -> int:
    env = os.environ.copy()
    existing_pp = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = f"{ROOT}{os.pathsep}{existing_pp}" if existing_pp else str(ROOT)

    failed = []
    for name in SMOKE_SUITES:
        script = E2E_DIR / name
        print(f"\n=== E2E: {name} ===", flush=True)
        proc = subprocess.run([sys.executable, str(script)], cwd=str(ROOT), env=env)
        if proc.returncode != 0:
            failed.append(name)

    if failed:
        print(f"\n❌ E2E Smoke fehlgeschlagen: {', '.join(failed)}")
        return 1

    print(f"\n✅ Alle {len(SMOKE_SUITES)} E2E Smoke Suites bestanden.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
