# SPDX-License-Identifier: GPL-2.0-only
"""BEST WEATHER — liest Zeitreihen einzelner Modellzellen aus den offenen Dateien von Open-Meteo (CC BY 4.0)

Aufruf: python cells.py AUFTRAG.json ORDNER

Eigenes Programm unter GPL 2.0, weil `omfiles` darunter steht (README.md). Den Auftrag schreibt services/forecast/build.py:

    model     Ordner des Modells bei Open-Meteo
    shape     Zeilen und Spalten des Gitters; eine Zeile bei Gittern, die ihre Zellen nur durchzählen
    cells     NumPy-Datei mit den Nummern der Zellen, aufsteigend
    per_file  Zeitschritte je Datei von Open-Meteo
    first     erster Zeitschritt, gezählt seit 1970
    count     Zahl der Zeitschritte
    fields    Name → Faktor, mit dem aus dem Wert eine ganze Zahl wird
    wait_for  Namen, die zum neuen Lauf gehören müssen
    fresh     Sekunden seit 1970: Ihre Datei mit dem Anfang des Laufs darf nicht älter sein
    run       Zeitschritt, mit dem der Lauf beginnt

In den Ordner kommt je Größe `<Name>.npy` (int16, Zellen mal Zeitschritte, -32768 = keine Angabe). Gelesen werden nur die nötigen Abschnitte der
großen Dateien. Wird eine Datei währenddessen ersetzt, beginnt sie von vorn. Ist ein Lauf noch nicht ganz da, endet das Programm mit 75.
"""

import argparse
import json
import pathlib
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from email.utils import parsedate_to_datetime

import numpy as np
import requests
from omfiles import OmFileReader

SOURCE = "https://openmeteo.s3.amazonaws.com/data"
MISSING = -32768
#: So viel wird auf einmal geholt; kleinere Stücke brauchen mehr Anfragen, größere mehr Daten
BLOCK = 256 * 1024
ATTEMPTS = 5
CONNECT_SECONDS, ANSWER_SECONDS = 5, 15
FIELDS_AT_ONCE = 6
PARTS_AT_ONCE = 48
#: Lücken bis zu so vielen Blöcken werden mitgelesen, statt neu anzusetzen
GAP_BLOCKS = 3
#: Längere Abschnitte werden geteilt, damit mehrere Anfragen gleichzeitig laufen
LONGEST_SECTION = 4000
#: Ende des Programms, wenn der Lauf noch hochgeladen wird (EX_TEMPFAIL)
NOT_READY = 75

local = threading.local()
traffic = {"bytes": 0, "requests": 0}
traffic_lock = threading.Lock()


class Replaced(Exception):
    """Die Datei wurde ersetzt, während sie gelesen wurde."""


class NotReady(Exception):
    """Der Lauf ist angekündigt, aber noch nicht ganz hochgeladen."""


def session():
    if not hasattr(local, "session"):
        local.session = requests.Session()
    return local.session


def fetch(method, url, headers):
    """Eine Anfrage mit Frist für die ganze Antwort; sonst hielte eine Verbindung, die nur noch tröpfelt, alles auf."""
    began = time.monotonic()
    with session().request(method, url, headers=headers, timeout=(CONNECT_SECONDS, ANSWER_SECONDS), stream=True) as response:
        parts = []
        for part in response.iter_content(65536):
            parts.append(part)
            if time.monotonic() - began > ANSWER_SECONDS:
                raise requests.Timeout(f"Antwort zu langsam: {url}")
        return response.status_code, response.headers, b"".join(parts)


def ask(method, url, **headers):
    """Anfrage mit Wiederholung; 404 und 412 sind Antworten, keine Störung."""
    for attempt in range(ATTEMPTS):
        try:
            status, answer, content = fetch(method, url, headers)
            if status < 500 and status != 429:
                return status, answer, content
            failure = RuntimeError(f"HTTP {status}: {url}")
        except requests.RequestException as error:
            failure = error
        time.sleep(attempt + 1)
    raise failure


class RemoteFile:
    """Liest eine Datei blockweise; passt zu OmFileReader.from_fsspec. Jeder Block wird nur einmal geholt."""

    def __init__(self, url):
        self.url = url
        status, head, _ = ask("HEAD", url)
        self.exists = status != 404
        if not self.exists:
            return
        if status != 200:
            raise RuntimeError(f"HTTP {status}: {url}")
        self.length = int(head["Content-Length"])
        self.version = head["ETag"]
        self.changed = parsedate_to_datetime(head["Last-Modified"]).timestamp()
        self.blocks = {}
        self.locks = {}
        self.lock = threading.Lock()

    def block(self, number):
        with self.lock:
            lock = self.locks.setdefault(number, threading.Lock())
        with lock:
            if number not in self.blocks:
                start, end = number * BLOCK, min(self.length, (number + 1) * BLOCK)
                status, _, content = ask("GET", self.url, **{"Range": f"bytes={start}-{end - 1}", "If-Match": self.version})
                if status == 412:
                    raise Replaced(self.url)
                if status != 206 or len(content) != end - start:
                    raise RuntimeError(f"Unerwartete Antwort {status}: {self.url}")
                with traffic_lock:
                    traffic["bytes"] += end - start
                    traffic["requests"] += 1
                self.blocks[number] = content
        return self.blocks[number]

    def load_all(self):
        with ThreadPoolExecutor(PARTS_AT_ONCE) as pool:
            list(pool.map(self.block, range((self.length - 1) // BLOCK + 1)))
        return self

    def size(self, path):
        return self.length

    def info(self, path):
        return {"name": path, "size": self.length, "type": "file"}

    def cat_file(self, path, start=None, end=None, **_options):
        start = (start or 0) + (self.length if (start or 0) < 0 else 0)
        end = self.length if end is None else end
        first = start // BLOCK
        data = b"".join(self.block(number) for number in range(first, (end - 1) // BLOCK + 1))
        return data[start - first * BLOCK:end - first * BLOCK]

    _cat_file = cat_file


def sections(cells, per_block):
    """Fasst aufsteigende Nummern zu Abschnitten ganzer Blöcke zusammen."""
    blocks = np.unique(cells // per_block)
    parts = np.split(blocks, np.where(np.diff(blocks) > GAP_BLOCKS)[0] + 1)
    longest = max(1, LONGEST_SECTION // per_block) * per_block
    return [(low, min(low + longest, (int(part[-1]) + 1) * per_block))
            for part in parts for low in range(int(part[0]) * per_block, (int(part[-1]) + 1) * per_block, longest)]


def read_file(url, job, cells, scale, steps, pool):
    """Zellen mal Zeitschritte einer Datei als ganze Zahlen; None, wenn es sie nicht gibt."""
    remote = RemoteFile(url)
    if not remote.exists:
        return None, 0
    values = OmFileReader.from_fsspec(remote, url)
    rows, cols = job["shape"]
    if tuple(values.shape) != (rows, cols, job["per_file"]):
        raise RuntimeError(f"Unerwartetes Gitter {tuple(values.shape)}: {url}")
    result = np.full((len(cells), steps.stop - steps.start), MISSING, np.int16)
    per_block = values.chunks[1]
    tasks = []
    for row in np.unique(cells // cols):
        start, end = np.searchsorted(cells, (row * cols, (row + 1) * cols))
        inside = cells[start:end] - row * cols
        tasks += [(int(row), low, min(high, cols), start, inside) for low, high in sections(inside, per_block)]

    def load(task):
        row, low, high, offset, inside = task
        part = np.asarray(values[row:row + 1, low:high, steps]).reshape(high - low, -1)
        start, end = np.searchsorted(inside, (low, high))
        found = part[inside[start:end] - low]
        codes = np.rint(np.nan_to_num(found).astype(np.float64) * scale)
        if np.abs(codes).max(initial=0) > 32767:
            raise RuntimeError(f"Zu große Werte: {url}")
        result[offset + start:offset + end] = np.where(np.isfinite(found), codes, MISSING)

    list(pool.map(load, tasks))
    return result, remote.changed


def read_field(name, job, cells, folder, pool):
    scale, per_file, first, end = job["fields"][name], job["per_file"], job["first"], job["first"] + job["count"]
    parts = []
    for number in range(first // per_file, (end - 1) // per_file + 1):
        start = number * per_file
        steps = slice(max(first, start) - start, min(end, start + per_file) - start)
        url = f"{SOURCE}/{job['model']}/{name}/chunk_{number}.om"
        for attempt in range(ATTEMPTS):
            try:
                part, changed = read_file(url, job, cells, scale, steps, pool)
                break
            except Replaced:
                if attempt == ATTEMPTS - 1:
                    raise NotReady(f"{name} wird gerade ersetzt") from None
                time.sleep(5)
        if name in job["wait_for"] and start <= job["run"] < start + per_file and changed < job["fresh"]:
            raise NotReady(f"{name} ist noch vom vorigen Lauf")
        parts.append(np.full((len(cells), steps.stop - steps.start), MISSING, np.int16) if part is None else part)
    np.save(folder / f"{name}.npy", np.concatenate(parts, axis=1))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Zeitreihen einzelner Modellzellen lesen")
    parser.add_argument("job", type=pathlib.Path)
    parser.add_argument("folder", type=pathlib.Path)
    options = parser.parse_args()
    task = json.loads(options.job.read_text())
    numbers = np.load(task["cells"])
    options.folder.mkdir(parents=True, exist_ok=True)
    began = time.time()
    try:
        with ThreadPoolExecutor(PARTS_AT_ONCE) as parts_pool, ThreadPoolExecutor(FIELDS_AT_ONCE) as fields_pool:
            list(fields_pool.map(lambda name: read_field(name, task, numbers, options.folder, parts_pool), task["fields"]))
    except NotReady as reason:
        print(f"{task['model']}: {reason}")
        sys.exit(NOT_READY)
    print(f"{task['model']}: {len(task['fields'])} Größen, {len(numbers)} Zellen, "
          f"{traffic['bytes'] / 1e6:.0f} MB in {traffic['requests']} Anfragen, {time.time() - began:.0f} s")
