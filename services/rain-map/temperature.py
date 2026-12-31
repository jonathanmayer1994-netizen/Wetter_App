"""BEST WEATHER — sammelt Temperaturvorhersagen und Messungen an rund 600 Stationen in Europa

Aufruf: python temperature.py ORDNER ZIEL

Daraus lernt die App später einmal für alle, statt auf jedem Gerät einzeln. Der DWD hebt Läufe nur einen Tag und Messungen nur 25 Stunden
auf, deshalb kommt jeden Tag etwas dazu. Eine Korrektur gibt es hier noch nicht. Ins Ziel kommen je Tag (UTC):

    temperatur/vorhersage-JJJJ-MM-TT.npz  der Lauf von 0 Uhr: je Modell Stunden voraus und Temperatur (Stunden x Stationen)
    temperatur/messung-JJJJ-MM-TT.npz     Messwerte der 24 Stunden (Stunden x Stationen)

Alle Werte sind Zehntelgrad (int16), Reihenfolge wie in `stations`. Was fehlt, steht als MISSING da. Eine Vorhersage wird an der Station
so abgelesen wie später in der App: aus den Punkten des Kartengitters, auf die Höhe der Station umgerechnet.
"""

import argparse
import csv
import datetime as dt
import pathlib
import re
import time
import urllib.error
import zipfile
from concurrent.futures import ThreadPoolExecutor

import numpy as np

from dwd import MODELS as MODEL_URL
from dwd import PARALLEL, UTC, cell_places, download, field_url, has_step, names_in, read_grib
from valuepack import LON_FACTOR
from values import Level

REPORTS = "https://opendata.dwd.de/weather/weather_reports/poi"
STATIONS = pathlib.Path(__file__).with_name("stations.csv")
#: Kennung -> Modell, Modell mit demselben Gitter und dessen Ortsangaben, letzte Stunde, Punktabstand, Ausschnitt (Süd, Nord, West, Ost)
SOURCES = {
    "d2": ("icon-d2", "icon-d2", 48, 0.0625, None),
    "eu": ("icon-eu", "icon-eu", 120, 0.125, (34, 71, -13, 36)),
    # Das KI-Modell des DWD: weltweit rund 13 km fein, ein Wert alle drei Stunden
    "ai": ("aicon", "icon", 120, 0.25, (34, 71, -13, 36)),
}
#: Grad je Meter, wie LAPSE_RATE in core/physics/precipAndComfort.js
LAPSE_RATE = 0.0065
MISSING = -32768
KEPT_DAYS = 75
#: Mit weniger Stationen ist der Dienst gestört.
MIN_STATIONS = 300
#: Die Meldung zur vollen Stunde kommt oft erst später; so lange nach Mitternacht ist ein Tag abgeschlossen.
DAY_CLOSES_AFTER = dt.timedelta(minutes=45)
#: Zuletzt gemeldete Stunden bleiben 25 Stunden abrufbar; öfter als nötig wird nicht gefragt.
REPORTS_EVERY = dt.timedelta(hours=5)
#: Ein Lauf sind rund 270 MB. Meist dauert das eine halbe Minute, bei langsamer Leitung zum DWD waren es 19. Danach geht es beim nächsten Mal
#: weiter, denn der ganze Ablauf samt Regenkarte darf nur 20 Minuten dauern.
FORECAST_LIMIT_S = 6 * 60
LINE = re.compile(r"(\d\d)\.(\d\d)\.(\d\d);(\d\d):00$")
COLUMN = "dry_bulb_temperature_at_2_meter_above_ground"


def read_stations(path=STATIONS):
    with path.open(encoding="utf-8") as file:
        rows = list(csv.DictReader(file, delimiter=";"))
    return [row["id"] for row in rows], *(np.array([float(row[key]) for row in rows]) for key in ("lat", "lon", "height"))


def to_tenths(values):
    return np.where(np.isnan(values), MISSING, np.rint(np.nan_to_num(values) * 10)).astype(np.int16)


def from_tenths(values):
    return np.where(values == MISSING, np.nan, values / 10.0)


# --- Vorhersagen ---------------------------------------------------------------------------------------------------


class Reader:
    """Liest ein Temperaturfeld an den Stationen ab."""

    def __init__(self, places, step, box, lat, lon, height):
        cell_lat, cell_lon, cell_height = places
        self.level = Level(step, cell_lat, cell_lon, box)
        self.cell_height, self.height = cell_height, height
        row, col = lat / step - self.level.row0, lon / (step * LON_FACTOR) - self.level.col0
        self.row, self.col = np.floor(row).astype(int), np.floor(col).astype(int)
        self.north, self.east = row - self.row, col - self.col
        self.is_inside = (self.row >= 0) & (self.col >= 0) & (self.row < self.level.rows - 1) & (self.col < self.level.cols - 1)

    def __call__(self, kelvin):
        """°C je Station; neben dem Modellgebiet NaN. Zwischen den Punkten wird auf Meereshöhe gemittelt."""
        sea = self.level.mean(kelvin - 273.15 + LAPSE_RATE * self.cell_height)
        row, col = np.where(self.is_inside, self.row, 0), np.where(self.is_inside, self.col, 0)
        south = sea[row, col] * (1 - self.east) + sea[row, col + 1] * self.east
        north = sea[row + 1, col] * (1 - self.east) + sea[row + 1, col + 1] * self.east
        return np.where(self.is_inside, south * (1 - self.north) + north * self.north - LAPSE_RATE * self.height, np.nan)


def lead_hours(model, run, last):
    """Vorhandene volle Stunden eines Laufs; weit voraus liefern die Modelle nur jede dritte."""
    names = names_in(f"{MODEL_URL}/{model}/p/T_2M/r/{run:%Y-%m-%dT%H}%3A00/s/")
    found = sorted({int(match[1]) for match in (re.fullmatch(r"PT(\d{3})H00M\.grib2", name) for name in names) if match})
    return [hour for hour in found if hour <= last]


def read_part(path, count):
    """Stunde → Zeile aus einem angefangenen Lauf; fehlt er oder passt er nicht zu den Stationen, beginnt er neu."""
    try:
        with np.load(path) as saved:
            return dict(zip(saved["hours"].tolist(), saved["rows"])) if saved["rows"].shape[1:] == (count,) else {}
    except (OSError, ValueError, KeyError, EOFError, zipfile.BadZipFile):
        return {}


def load_model(name, run, places, part, deadline):
    """Vorhandene Stunden eines Modells. Was bis zur Frist oder bis zu einem Fehler da ist, bleibt in `part` für das nächste Mal."""
    model, grid, last, step, box = SOURCES[name]
    hours = lead_hours(model, run, last)
    rows = read_part(part, len(places[0]))
    missing = [hour for hour in hours if hour not in rows]
    if missing:
        read = Reader(cell_places(grid), step, box, *places)

        def load(hour):
            if time.monotonic() < deadline:
                rows[hour] = to_tenths(read(read_grib(download(field_url(model, "T_2M", run, hour * 60)))))

        try:
            with ThreadPoolExecutor(PARALLEL) as pool:
                list(pool.map(load, missing))
        finally:
            if rows:
                np.savez_compressed(part, hours=np.array(list(rows)), rows=np.stack(list(rows.values())))
    if any(hour not in rows for hour in hours):
        raise TimeoutError(f"{model} vom {run:%d.%m.}: {len(rows)} von {len(hours)} Stunden, der Rest folgt beim nächsten Lauf")
    return np.array(hours, dtype=np.int16), np.stack([rows[hour] for hour in hours])


def load_run(run, places, work, deadline):
    """Alle Modelle eines Laufs. Fehlt eines, kommt der Lauf später noch einmal dran."""
    found = {}
    for name in SOURCES:
        found[f"{name}_hours"], found[name] = load_model(name, run, places, work / f"{run:%Y-%m-%d}-{name}.npz", deadline)
    return found


def is_complete(run):
    try:
        return all(has_step(model, run, last * 60, "T_2M") for model, _, last, _, _ in SOURCES.values())
    except urllib.error.HTTPError:
        return False


def collect_forecast(work, folder, now, stations):
    """Der Lauf von 0 Uhr, einmal am Tag. Bis zum nächsten Morgen hält ihn der DWD bereit."""
    ids, *places = stations
    work.mkdir(parents=True, exist_ok=True)
    deadline = time.monotonic() + FORECAST_LIMIT_S
    midnight = now.replace(hour=0, minute=0, second=0, microsecond=0)
    for run in (midnight - dt.timedelta(days=1), midnight):
        path = folder / f"vorhersage-{run:%Y-%m-%d}.npz"
        if path.exists() or not is_complete(run):
            continue
        np.savez_compressed(path, stations=np.array(ids), **load_run(run, places, work, deadline))
        print(f"Temperatur: Vorhersage vom {run:%d.%m.%Y}, {path.stat().st_size / 1000:.0f} kB")


# --- Messungen -----------------------------------------------------------------------------------------------------


def parse_report(text):
    """Volle Stunde (UTC) → °C aus der Datei einer Station. Fehlendes steht dort als „---“."""
    lines = text.splitlines()
    column = lines[0].split(";").index(COLUMN)
    values = {}
    for line in lines[3:]:
        fields = line.split(";")
        when = LINE.match(";".join(fields[:2]))
        if when and len(fields) > column and re.fullmatch(r"-?\d+(,\d+)?", fields[column]):
            day, month, year, hour = map(int, when.groups())
            values[dt.datetime(2000 + year, month, day, hour, tzinfo=UTC)] = float(fields[column].replace(",", "."))
    return values


def load_report(station):
    try:
        return parse_report(download(f"{REPORTS}/{station.ljust(5, '_')}-BEOB.csv").decode("latin1"))
    except (urllib.error.HTTPError, ValueError, IndexError):
        return {}


def read_day(path, ids):
    """Messwerte eines Tages; eine fehlende oder beschädigte Datei beginnt leer. Neue Stationen haben noch keine Werte."""
    values = np.full((24, len(ids)), MISSING, dtype=np.int16)
    try:
        with np.load(path) as saved:
            place = {station: i for i, station in enumerate(saved["stations"])}
            for i, station in enumerate(ids):
                if station in place:
                    values[:, i] = saved["values"][:, place[station]]
    except (OSError, ValueError, KeyError, EOFError, zipfile.BadZipFile):
        pass
    return values


def collect_reports(work, folder, now, stations):
    """Sammelt im Arbeitsordner und legt einen Tag erst ab, wenn er vorbei ist, damit jede Datei nur einmal entsteht."""
    ids = stations[0]
    work.mkdir(parents=True, exist_ok=True)
    stamp = work / "zuletzt.txt"
    today = now.replace(hour=0, minute=0, second=0, microsecond=0)
    yesterday = today - dt.timedelta(days=1)
    has_open_day = now - today >= DAY_CLOSES_AFTER and not (folder / f"messung-{yesterday:%Y-%m-%d}.npz").exists()
    last = dt.datetime.fromisoformat(stamp.read_text()) if stamp.exists() else None
    if last and now - last < REPORTS_EVERY and not (has_open_day and last < today + DAY_CLOSES_AFTER):
        return
    with ThreadPoolExecutor(PARALLEL) as pool:
        reports = list(pool.map(load_report, ids))
    if sum(map(bool, reports)) < MIN_STATIONS:
        raise RuntimeError(f"nur {sum(map(bool, reports))} Stationen haben gemeldet")
    for day in (yesterday, today):
        part = work / f"{day:%Y-%m-%d}.npz"
        values = read_day(part, ids)
        for i, report in enumerate(reports):
            for hour in range(24):
                if day + dt.timedelta(hours=hour) in report:
                    values[hour, i] = to_tenths(np.array(report[day + dt.timedelta(hours=hour)]))
        np.savez_compressed(part, stations=np.array(ids), values=values)
    if has_open_day:
        path = folder / f"messung-{yesterday:%Y-%m-%d}.npz"
        path.write_bytes((work / f"{yesterday:%Y-%m-%d}.npz").read_bytes())
        print(f"Temperatur: Messungen vom {yesterday:%d.%m.%Y}, {np.mean(read_day(path, ids) != MISSING):.0%} der Stunden")
    for part in work.glob("*.npz"):
        if part.stem < f"{yesterday:%Y-%m-%d}":
            part.unlink()
    stamp.write_text(now.isoformat())


def collect(root, target, now):
    folder = target / "temperatur"
    folder.mkdir(parents=True, exist_ok=True)
    stations = read_stations()
    work = root / "messungen"
    # Fällt eines aus, läuft das andere trotzdem
    for step in (lambda: collect_reports(work, folder, now, stations), lambda: collect_forecast(work, folder, now, stations)):
        try:
            step()
        except (OSError, RuntimeError, ValueError) as err:
            print(f"::warning title=Temperatur::{err}")
    oldest = f"{now - dt.timedelta(days=KEPT_DAYS):%Y-%m-%d}"
    for path in folder.glob("*.npz"):
        if path.stem.split("-", 1)[1] < oldest:
            path.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Temperaturen für das gemeinsame Lernen sammeln")
    parser.add_argument("folder", type=pathlib.Path, help="Ordner, der zwischen zwei Läufen erhalten bleibt")
    parser.add_argument("target", type=pathlib.Path, help="Ordner für die fertigen Tage")
    options = parser.parse_args()
    collect(options.folder, options.target, dt.datetime.now(UTC))
