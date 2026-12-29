"""Prüft die Kennzahlen der Dauerprüfung ohne Internet: python -m unittest"""

import unittest

import numpy as np
from scipy.ndimage import gaussian_filter

from check import compare, summarize
from radar import COLS, ROWS, Radar, radar_place
from rainpack import GRID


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
        self.assertEqual((values["detail"], values["area"], values["miss"]), (1, 1, 0))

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
        self.assertEqual(summarize([], "2026-12-29"), (["2026-12-29;;;0;;;"], []))


class Place(unittest.TestCase):
    def test_the_corners_of_the_composite_are_where_the_dwd_puts_them(self):
        # Mitte der nordwestlichen Zelle laut Beschreibung des Verbunds DE1200
        col, row = radar_place(55.86208711, 1.463301510)
        self.assertLess(abs(col) + abs(row), 1.5)

    def test_germany_is_covered_and_the_open_sea_is_not(self):
        covered = Radar().covered
        row, col = round((50.11 - GRID["lat0"]) / GRID["latStep"]) - ROWS.start, round((8.68 - GRID["lon0"]) / GRID["lonStep"]) - COLS.start
        self.assertTrue(covered[row, col], "Frankfurt")
        self.assertFalse(covered[-1, 0], "Nordsee")


if __name__ == "__main__":
    unittest.main()
