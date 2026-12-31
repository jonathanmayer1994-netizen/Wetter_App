"""Prüft das Sammeln der Temperaturen ohne Internet: python -m unittest"""

import datetime as dt
import pathlib
import tempfile
import unittest
import urllib.error
from unittest import mock

import numpy as np

import temperature as t
from dwd import UTC

NOW = dt.datetime(2026, 12, 31, 6, 10, tzinfo=UTC)
HEADER = "surface observations;Parameter description;cloud_cover_total;dry_bulb_temperature_at_2_meter_above_ground;x"
REPORT = f"{HEADER}\n01008;Unit;%;Grad C;x\nDatum;Uhrzeit (UTC);Wolken;Temperatur;x\n31.12.26;07:00;---;-11,1;1\n31.12.26;06:00;50;---;1\n30.12.26;23:00;50;3;1\n"
IDS = ["10001", "10002"]
STATIONS = (IDS, np.array([47.03, 47.4]), np.array([10.05, 11.1]), np.array([500.0, 1500.0]))


def places():
    lat, lon = np.meshgrid(np.arange(46, 48.5, 0.02), np.arange(9, 12.5, 0.02), indexing="ij")
    lat, lon = lat.ravel(), lon.ravel()
    return lat, lon, 1000 * (lat - 46)


class Reading(unittest.TestCase):
    def test_a_station_gets_the_value_at_its_place_and_height(self):
        lat, lon, height = places()
        read = t.Reader((lat, lon, height), 0.125, None, *STATIONS[1:])
        # Auf Meereshöhe 10 °C im Westen und nach Osten wärmer, mit der Höhe kälter
        sea = lambda east: 10 + 2 * (east - 9)  # noqa: E731
        found = read(sea(lon) + 273.15 - t.LAPSE_RATE * height)
        np.testing.assert_allclose(found, sea(STATIONS[2]) - t.LAPSE_RATE * STATIONS[3], atol=0.03)

    def test_beside_the_model_there_is_no_value(self):
        read = t.Reader(places(), 0.125, None, np.array([45.0, 47.0, 47.0]), np.array([10.0, 20.0, 10.0]), np.zeros(3))
        self.assertEqual(np.isnan(read(np.full(len(places()[0]), 280.0))).tolist(), [True, True, False])

    def test_a_slow_run_continues_where_it_stopped(self):
        with tempfile.TemporaryDirectory() as folder:
            part = pathlib.Path(folder) / "2026-12-31-d2.npz"
            loaded = []

            def field(url):
                loaded.append(int(url[-13:-10]))
                return url

            def load(clock, stations=STATIONS[1:]):
                loaded.clear()
                with mock.patch.multiple(t, PARALLEL=1, lead_hours=lambda *_: [0, 1, 2, 3], cell_places=lambda _: places(),
                                         download=field, read_grib=lambda url: np.full(len(places()[0]), 270.0 + int(url[-13:-10]))):
                    with mock.patch.object(t.time, "monotonic", side_effect=clock):
                        return t.load_model("d2", NOW, stations, part, 100)

            with self.assertRaisesRegex(TimeoutError, "2 von 4"):
                load([0, 99, 100, 101])
            hours, rows = load([0, 1])
            self.assertEqual((loaded, hours.tolist()), ([2, 3], [0, 1, 2, 3]), "nur der Rest wird geladen")
            self.assertEqual(np.diff(rows[:, 0]).tolist(), [10, 10, 10], "jede Stunde behält ihre eigenen Werte")
            load([])
            self.assertEqual(loaded, [], "was fertig ist, wird nicht neu geladen")
            load([0] * 4, [np.append(values, values[0]) for values in STATIONS[1:]])
            self.assertEqual(loaded, [0, 1, 2, 3], "mit einer neuen Station beginnt der Lauf neu")

    def test_an_error_keeps_what_was_loaded(self):
        with tempfile.TemporaryDirectory() as folder:
            part = pathlib.Path(folder) / "2026-12-31-d2.npz"
            fields = [np.full(len(places()[0]), 270.0), OSError("Leitung")]
            with mock.patch.multiple(t, PARALLEL=1, lead_hours=lambda *_: [0, 1], cell_places=lambda _: places(), download=lambda _: None):
                with mock.patch.object(t, "read_grib", side_effect=fields), self.assertRaises(OSError):
                    t.load_model("d2", NOW, STATIONS[1:], part, float("inf"))
            self.assertEqual(list(t.read_part(part, 2)), [0])

    def test_tenths_keep_gaps(self):
        np.testing.assert_array_equal(t.from_tenths(t.to_tenths(np.array([-12.34, np.nan, 0]))), [-12.3, np.nan, 0])

    def test_reports(self):
        self.assertEqual(t.parse_report(REPORT), {dt.datetime(2026, 12, 31, 7, tzinfo=UTC): -11.1, dt.datetime(2026, 12, 30, 23, tzinfo=UTC): 3.0})

    def test_the_station_list_is_usable(self):
        ids, lat, lon, height = t.read_stations()
        self.assertEqual(len(ids), len(set(ids)))
        self.assertGreater(len(ids), 500)
        zugspitze = ids.index("10961")
        np.testing.assert_allclose([lat[zugspitze], lon[zugspitze], height[zugspitze]], [47.421, 10.985, 2956], atol=0.01)


class Collecting(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.root = pathlib.Path(holder.name)
        self.folder = self.root / "ziel/temperatur"

    def collect(self, now, hours=25, is_complete=True, report=None):
        """`hours`: so weit zurück reichen die Meldungen."""
        def reported(station):
            first = now.replace(minute=0) - dt.timedelta(hours=hours - 1)
            return {first + dt.timedelta(hours=i): float((first + dt.timedelta(hours=i)).hour) for i in range(hours)}

        self.loads = mock.Mock(return_value={"d2_hours": np.array([0]), "d2": np.zeros((1, 2), dtype=np.int16)})
        self.reports = mock.Mock(side_effect=report or reported)
        with mock.patch.multiple(t, read_stations=lambda: STATIONS, MIN_STATIONS=2, load_report=self.reports, load_run=self.loads,
                                 is_complete=is_complete if callable(is_complete) else lambda run: is_complete):
            t.collect(self.root / "work", self.root / "ziel", now)

    def names(self):
        return sorted(path.name for path in self.folder.iterdir())

    def test_a_day_is_stored_once_and_only_when_it_is_over(self):
        self.collect(NOW, hours=6)
        self.collect(NOW + dt.timedelta(hours=6), hours=6)
        self.assertEqual(self.names(), ["messung-2026-12-30.npz", "vorhersage-2026-12-30.npz", "vorhersage-2026-12-31.npz"])
        self.collect(NOW + dt.timedelta(hours=7))
        self.assertEqual((self.reports.call_count, self.loads.call_count), (0, 0), "was da ist, wird nicht neu geladen")
        self.collect(NOW + dt.timedelta(hours=17.5))
        self.collect(NOW + dt.timedelta(hours=18.2))
        self.assertNotIn("messung-2026-12-31.npz", self.names(), "kurz nach Mitternacht fehlen noch Meldungen")
        self.collect(NOW + dt.timedelta(hours=18.7))
        values = t.read_day(self.folder / "messung-2026-12-31.npz", IDS)
        np.testing.assert_array_equal(values[:, 0], 10 * np.arange(24))

    def test_an_outage_stops_neither_the_other_part_nor_the_next_try(self):
        self.collect(NOW, report=lambda station: {})
        self.assertEqual(self.names(), ["vorhersage-2026-12-30.npz", "vorhersage-2026-12-31.npz"])
        self.collect(NOW, is_complete=False)
        self.assertIn("messung-2026-12-30.npz", self.names())

    def test_an_unfinished_run_waits_and_a_missing_one_is_skipped(self):
        self.collect(NOW, is_complete=False)
        self.assertEqual(self.names(), ["messung-2026-12-30.npz"])
        gone = urllib.error.HTTPError("", 404, "", None, None)
        with mock.patch.object(t, "has_step", side_effect=gone):
            self.assertFalse(t.is_complete(NOW))

    def test_old_days_go_and_damaged_parts_begin_empty(self):
        self.collect(NOW - dt.timedelta(days=80))
        self.collect(NOW)
        self.assertEqual({name.split("-", 1)[1][:7] for name in self.names()}, {"2026-12"})
        (self.root / "work/messungen/2026-12-31.npz").write_bytes(b"kaputt")
        self.collect(NOW + dt.timedelta(hours=6))
        self.assertEqual(t.read_day(self.root / "work/messungen/2026-12-31.npz", IDS)[3, 0], 30)

    def test_a_new_station_starts_without_values(self):
        self.collect(NOW)
        path = self.folder / "messung-2026-12-30.npz"
        values = t.read_day(path, ["99999", "10002"])
        self.assertTrue((values[:, 0] == t.MISSING).all())
        self.assertTrue((values[8:, 1] != t.MISSING).all())


if __name__ == "__main__":
    unittest.main()
