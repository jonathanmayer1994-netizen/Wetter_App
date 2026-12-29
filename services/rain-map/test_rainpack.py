"""Prüft Format, Umrechnung und Ablauf ohne Internet: python -m unittest"""

import datetime as dt
import json
import pathlib
import tempfile
import unittest
from unittest import mock

import numpy as np

import build
from dwd import UTC, rates_between
from rainpack import BLOCK_STEPS, GRID, MISSING, TILE, decode_rates, encode_rates, read_run, write_run

FIXTURE = pathlib.Path(__file__).parents[2] / "tests/fixtures/rain-map"
FIXTURE_RUN = dt.datetime(2026, 12, 12, 9, tzinfo=UTC)


def fixture_frames():
    """Ein Schauer, der je Schritt sechs Zellen nach Osten zieht, und ein Feld ohne Angabe. tests/rainPack.test.js liest dieselben Dateien."""
    frames = np.zeros((BLOCK_STEPS + 2, GRID["rows"], GRID["cols"]), dtype=np.uint8)
    for step, frame in enumerate(frames):
        frame[205:215, 480 + 6 * step:500 + 6 * step] = 20 + step
        frame[:TILE, :TILE] = MISSING
    return frames


class Rates(unittest.TestCase):
    def test_a_byte_keeps_every_rate_within_nine_percent(self):
        rates = np.array([0.1, 0.13, 0.99, 2.5, 25, 180])
        np.testing.assert_allclose(decode_rates(encode_rates(rates)), rates, rtol=0.091)

    def test_dry_and_missing_stay_different(self):
        codes = encode_rates(np.array([0, 0.099, np.nan, 5000]))
        self.assertEqual(codes[:3].tolist(), [0, 0, MISSING])
        self.assertLess(codes[3], MISSING)
        self.assertTrue(np.isnan(decode_rates(codes)[2]))

    def test_amounts_become_rates_and_never_negative(self):
        rates = rates_between(np.array([1.0, 1.0, np.nan]), np.array([1.5, 0.999, 2.0]))
        np.testing.assert_array_equal(rates, [2.0, 0.0, np.nan])


class Files(unittest.TestCase):
    def test_the_shared_fixture_has_the_known_content(self):
        model = json.loads((FIXTURE / "latest.json").read_text())["models"]["d2"]
        np.testing.assert_array_equal(read_run(FIXTURE / "d2-2026121209", model["blocks"], model["steps"]), fixture_frames())

    def test_all_frames_survive_and_dry_tiles_need_no_file(self):
        frames = fixture_frames()
        frames[3, 700:, 730:] = np.arange(70, dtype=np.uint8) + 1
        frames[BLOCK_STEPS, 150, 250] = MISSING
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            blocks = write_run(folder, frames)
            np.testing.assert_array_equal(read_run(folder, blocks, len(frames)), frames)
            self.assertEqual(len(list(folder.iterdir())), sum(states.count("1") for states in blocks))
            self.assertEqual((blocks[0][0], blocks[0][5]), ("x", "0"))


class Build(unittest.TestCase):
    """Der Ablauf mit einem erfundenen Wetterdienst."""

    def run_build(self, root, run, now=None):
        frames = fixture_frames()
        with mock.patch.multiple(build, find_run=mock.Mock(side_effect=run if isinstance(run, Exception) else [run] * 2),
                                 Regridder=mock.Mock(), load_rates=mock.Mock(return_value=frames)):
            return build.build(root, now or FIXTURE_RUN)

    def test_a_run_is_built_once_and_the_one_before_stays(self):
        with tempfile.TemporaryDirectory() as name:
            root, hour = pathlib.Path(name), dt.timedelta(hours=1)
            for back, expected in ((3, True), (2, True), (1, True), (1, False)):
                self.assertEqual(self.run_build(root, FIXTURE_RUN - back * hour)[0], expected)
            self.assertEqual(sorted(path.name for path in (root / "site").glob("d2-*")), ["d2-2026121207", "d2-2026121208"])
            self.assertEqual(json.loads((root / "site/latest.json").read_text())["models"]["ruc"]["run"], "2026-12-12T08:00Z")

    def test_only_midnight_and_noon_are_archived_and_not_forever(self):
        with tempfile.TemporaryDirectory() as name:
            root = pathlib.Path(name)
            for hour in (0, 3, 12):
                self.run_build(root, FIXTURE_RUN.replace(hour=hour))
            self.assertEqual(sorted(path.name for path in (root / "archive").glob("d2*")), ["d2-2026121200.npz", "d2-2026121212.npz"])
            self.run_build(root, FIXTURE_RUN.replace(day=14, hour=15), FIXTURE_RUN.replace(day=14, hour=16))
            self.assertEqual([path.name for path in (root / "archive").glob("d2*")], ["d2-2026121212.npz"])

    def test_an_outage_keeps_the_old_runs_until_the_app_would_not_use_them(self):
        with tempfile.TemporaryDirectory() as name:
            root = pathlib.Path(name)
            self.run_build(root, FIXTURE_RUN)
            has_changed, models = self.run_build(root, OSError("weg"))
            self.assertFalse(has_changed)
            self.assertTrue(build.is_usable(models, FIXTURE_RUN + dt.timedelta(hours=11)))
            self.assertFalse(build.is_usable(models, FIXTURE_RUN + dt.timedelta(hours=12)))
        self.assertFalse(build.is_usable({}, FIXTURE_RUN))

    def test_an_old_format_is_built_again(self):
        with tempfile.TemporaryDirectory() as name:
            site = pathlib.Path(name)
            for content, expected in ((json.dumps({**build.LAYOUT, "models": {"d2": 1}}), {"d2": 1}),
                                      (json.dumps({**build.LAYOUT, "format": 1, "models": {"d2": 1}}), {}), ("<html>", {}), ("[]", {})):
                (site / "latest.json").write_text(content)
                self.assertEqual(build.read_known(site), expected)
        self.assertEqual(build.read_known(pathlib.Path("gibt-es-nicht")), {})


if __name__ == "__main__":
    unittest.main()
