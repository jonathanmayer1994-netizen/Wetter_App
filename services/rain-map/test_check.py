"""Prüft die Kennzahlen der Dauerprüfung ohne Internet: python -m unittest"""

import contextlib
import datetime as dt
import json
import pathlib
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import numpy as np
from scipy.ndimage import gaussian_filter

import check
import learn
from check import compare, learn_day, summarize
from dwd import UTC
from gauges import STATION, Gauges, parse_values
from radar import COLS, ROWS, Radar, learned_share, radar_place
from rainpack import GRID, encode_rates


def showers(shift=0):
    rates = np.zeros((200, 200))
    for row in range(10, 200, 30):
        for col in range(10, 170, 30):
            rates[row:row + 6, col + shift:col + shift + 6] = 5
    return rates


class Numbers(unittest.TestCase):
    covered = np.ones((200, 200), dtype=bool)

    def test_a_perfect_forecast_gets_full_marks(self):
        values = compare(showers(), showers(), self.covered)
        self.assertEqual((values["detail"], values["miss"]), (1, 0))

    def test_a_blurred_forecast_lacks_detail_and_is_reported(self):
        blurred = compare(gaussian_filter(showers(), 6), showers(), self.covered)
        self.assertLess(blurred["detail"], 0.3)
        rows, warnings = summarize([("d2", 30, blurred)], "2026-12-29")
        self.assertTrue(rows[0].startswith("2026-12-29;d2;25-47;1;"), rows[0])
        self.assertEqual(len(warnings), 1)

    def test_a_shifted_shower_scores_better_when_it_is_closer(self):
        near, far = (compare(showers(shift), showers(), self.covered) for shift in (4, 14))
        self.assertLess(near["miss"] / near["total"], far["miss"] / far["total"])

    def test_dry_weather_is_not_judged(self):
        self.assertIsNone(compare(showers(), np.zeros((200, 200)), self.covered))
        self.assertEqual(summarize([], "2026-12-29"), (["2026-12-29;;;0;;"], []))


class Day(unittest.TestCase):
    """Ein ganzer Tag mit erfundenen Läufen und Regenmessern."""
    start = dt.datetime(2026, 12, 29, tzinfo=UTC)

    def gauges(self, rate, missing=0):
        row, col = (cells.ravel() for cells in np.meshgrid(np.arange(20, 100, 10), np.arange(20, 100, 10)))
        rates = np.where(np.arange(len(row)) < missing * len(row), np.nan, rate)
        return SimpleNamespace(row=row, col=col, rates=lambda at: rates)

    def frames(self, rate):
        return np.full((54, 120, 120), encode_rates(np.array([rate]))[0], dtype=np.uint8)

    def test_only_hours_the_map_shows_are_counted(self):
        entry = learn_day([(self.start, self.frames(1))], self.gauges(2.0), self.start, None)
        # Ab einer Stunde nach dem Start bis zum Ende des Tages: 46 halbe Stunden mal 64 Stationen
        self.assertEqual((sum(entry["forecast"]), sum(entry["measured"]), entry["trial"]), (46 * 64, 46 * 64, None))
        self.assertEqual(entry["measured"][encode_rates(np.array([2.0]))[0]], 46 * 64)

    def test_the_trial_compares_with_and_without_the_table(self):
        table = np.minimum(np.arange(learn.CODES) + 4, learn.CODES - 1)
        table[0] = 0
        trial = learn_day([(self.start, self.frames(0.6))], self.gauges(1.2), self.start, table.tolist())["trial"]
        self.assertEqual((trial["raw"], trial["corrected"]), ([0, 0, 1], [0, 0, 0]))

    def test_hours_with_too_few_gauges_do_not_count(self):
        self.assertIsNone(learn_day([(self.start, self.frames(1))], self.gauges(1.0, missing=0.6), self.start, None))
        some = learn_day([(self.start, self.frames(1))], self.gauges(1.0, missing=0.25), self.start, None)
        self.assertEqual(sum(some["measured"]), 46 * 48)

    def test_a_day_is_renewed_every_few_hours_but_stays_one_entry(self):
        with (tempfile.TemporaryDirectory() as name, contextlib.redirect_stdout(None),
              mock.patch.object(check, "Gauges", return_value=self.gauges(1.0)) as service):
            target = pathlib.Path(name)
            runs = [("d2", self.start, self.frames(1))]
            for hour, calls in ((6, 1), (8, 1), (9, 2), (23, 3)):
                check.update_learning(target, runs, self.start + dt.timedelta(hours=hour), "2026-12-29")
                self.assertEqual(service.call_count, calls, f"{hour} Uhr")
            self.assertEqual([json.loads(line)["day"] for line in (target / "lernen.jsonl").read_text().splitlines()], ["2026-12-29"])
            check.update_learning(target, runs, self.start + dt.timedelta(hours=24.5), "2026-12-30")
            self.assertEqual([json.loads(line)["day"] for line in (target / "lernen.jsonl").read_text().splitlines()], ["2026-12-29", "2026-12-30"])
            states = json.loads((target / "korrektur.json").read_text())["models"]
            self.assertEqual((states["d2"]["active"], states["d2"]["reason"]), (False, "sammelt: 2 von 12 Regentagen"))


class Station(unittest.TestCase):
    TEXT = """STATIONS_ID;MESS_DATUM;  QN;RWS_DAU_10;RWS_10;RWS_IND_10;eor
         20;202612291210;    3;-999;   0.10;-999;eor
         20;202612291220;    3;-999;   0.06;-999;eor
         20;202612291230;    3;-999;-999.00;-999;eor
"""

    def test_a_quarter_hour_comes_from_the_ten_minutes_that_end_in_it(self):
        gauges, noon = Gauges.__new__(Gauges), dt.datetime(2026, 12, 29, 12, tzinfo=UTC)
        gauges.values = [parse_values(self.TEXT)]
        self.assertAlmostEqual(gauges.rates(noon)[0], (0.10 + 0.03) * 4)
        self.assertTrue(np.isnan(gauges.rates(noon + dt.timedelta(minutes=10))[0]), "ein fehlender Wert ist keine Null")

    def test_the_station_list_is_understood(self):
        line = "00020 20040812 20261228            432     48.9219    9.9129 Abtsgmünd-Untergröningen                 Baden-Württemberg"
        self.assertEqual(STATION.findall(line), [("00020", "48.9219", "9.9129")])


class Place(unittest.TestCase):
    def test_the_corners_of_the_composite_are_where_the_dwd_puts_them(self):
        # Mitte der nordwestlichen Zelle laut Beschreibung des Verbunds DE1200
        col, row = radar_place(55.86208711, 1.463301510)
        self.assertLess(abs(col) + abs(row), 1.5)

    def test_what_was_learned_in_germany_fades_out_abroad(self):
        share = learned_share()
        at = lambda lat, lon: share[round((lat - GRID["lat0"]) / GRID["latStep"]), round((lon - GRID["lon0"]) / GRID["lonStep"])]
        self.assertEqual([at(50.1, 8.7), at(47.4, 11.0), at(54.8, 8.3), at(43.6, 3.9)], [1, 1, 1, 0])
        self.assertTrue(0 < at(46.0, 8.9) < 1, "Tessin")

    def test_germany_is_covered_and_the_open_sea_is_not(self):
        covered = Radar().covered
        row, col = round((50.11 - GRID["lat0"]) / GRID["latStep"]) - ROWS.start, round((8.68 - GRID["lon0"]) / GRID["lonStep"]) - COLS.start
        self.assertTrue(covered[row, col], "Frankfurt")
        self.assertFalse(covered[-1, 0], "Nordsee")


if __name__ == "__main__":
    unittest.main()
