"""Der Startlauf selbst: Bleibt ein Test hängen, endet er mit allen seinen Programmen und nennt die Stelle."""

import contextlib
import io
import os
import sys
import tempfile
import time
from pathlib import Path

import run_smoke

# Das zweite Programm steht für den Browser, der sonst nach dem Abbruch weiterliefe
HANGING = """
import subprocess, sys, time
browser = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
open(__file__ + ".pid", "w").write(str(browser.pid))
def waits_forever():
    time.sleep(60)
waits_forever()
"""

with tempfile.TemporaryDirectory() as folder:
    script = Path(folder) / "hanging.py"
    script.write_text(HANGING)
    run_smoke.LIMIT = 2
    start = time.monotonic()
    log = io.StringIO()
    with contextlib.redirect_stdout(log):
        name = run_smoke.run(("Hänger", [str(script)], None, 1))
    took = time.monotonic() - start
    # Linux räumt ein beendetes Programm erst kurz danach ab. Von selbst liefe es noch eine Minute
    is_browser_gone = False
    for _ in range(50):
        try:
            os.kill(int(Path(f"{script}.pid").read_text()), 0)
            time.sleep(0.1)
        except ProcessLookupError:
            is_browser_gone = True
            break

ok = is_browser_gone and name == "Hänger" and took < 15 and "waits_forever" in log.getvalue() and "::error" in log.getvalue()
print("✓ Hängender Lauf endet und nennt die Stelle" if ok else f"✗ Hängender Lauf: {name}, {took:.0f} s\n{log.getvalue()}")
sys.exit(0 if ok else 1)
