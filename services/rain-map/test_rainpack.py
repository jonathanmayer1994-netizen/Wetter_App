"""Prüft Format, Umrechnung und Ablauf ohne Internet: python -m unittest"""

import datetime as dt
import json
import pathlib
import tempfile
import unittest
from unittest import mock

import numpy as np

import build
import learn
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

    def run_build(self, root, run, now=None, tables=None):
        frames = fixture_frames()
        with mock.patch.multiple(build, find_run=mock.Mock(side_effect=run if isinstance(run, Exception) else [run] * 2),
                                 Regridder=mock.Mock(), load_rates=mock.Mock(return_value=frames)):
            return build.build(root, now or FIXTURE_RUN, tables)

    def test_a_run_is_built_once_and_the_one_before_stays(self):
        with tempfile.TemporaryDirectory() as name:
            root, hour = pathlib.Path(name), dt.timedelta(hours=1)
            for back, expected in ((3, True), (2, True), (1, True), (1, False)):
                self.assertEqual(self.run_build(root, FIXTURE_RUN - back * hour)[0], expected)
            self.assertEqual(sorted(path.name for path in (root / "site").glob("d2-*")), ["d2-2026121207", "d2-2026121208"])
            self.assertEqual(json.loads((root / "site/latest.json").read_text())["models"]["ruc"]["run"], "2026-12-12T08:00Z")

    def test_the_archive_keeps_a_run_every_ten_hours_whenever_they_come(self):
        with tempfile.TemporaryDirectory() as name:
            root, first = pathlib.Path(name), FIXTURE_RUN.replace(hour=3)
            kept = lambda: sorted(path.stem for path in (root / "archive").glob("d2*"))
            for hours in (0, 5, 9, 11, 18, 21):
                self.run_build(root, first + dt.timedelta(hours=hours), first + dt.timedelta(hours=hours + 1))
            self.assertEqual(kept(), ["d2-2026121203", "d2-2026121214", "d2-2026121300"])
            self.run_build(root, first + dt.timedelta(hours=73), first + dt.timedelta(hours=74))
            self.assertEqual(kept(), ["d2-2026121214", "d2-2026121300", "d2-2026121504"])

    def test_an_outage_keeps_the_old_runs_until_the_app_would_not_use_them(self):
        with tempfile.TemporaryDirectory() as name:
            root = pathlib.Path(name)
            self.run_build(root, FIXTURE_RUN)
            has_changed, models = self.run_build(root, OSError("weg"))
            self.assertFalse(has_changed)
            self.assertTrue(build.is_usable(models, FIXTURE_RUN + dt.timedelta(hours=11)))
            self.assertFalse(build.is_usable(models, FIXTURE_RUN + dt.timedelta(hours=12)))
        self.assertFalse(build.is_usable({}, FIXTURE_RUN))

    def test_an_approved_correction_changes_the_site_but_never_the_archive(self):
        table = np.minimum(np.arange(learn.CODES) + 2, learn.CODES - 1)
        table[0] = 0
        with tempfile.TemporaryDirectory() as name:
            root, run = pathlib.Path(name), FIXTURE_RUN.replace(hour=12)
            state = {"active": True, "table": table.tolist()}
            path = root / "korrektur.json"
            path.write_text(json.dumps({"models": {"d2": state, "ruc": {**state, "active": False}}}))
            _, models = self.run_build(root, run, tables=build.read_tables(path))
            raw = fixture_frames()
            shown = {model: read_run(root / f"site/{model}-2026121212", models[model]["blocks"], len(raw)) for model in models}
            np.testing.assert_array_equal(shown["ruc"], raw)
            # Der Schauer liegt in den Alpen, noch nahe genug an Deutschland
            np.testing.assert_array_equal(shown["d2"][3], np.where((raw[3] > 0) & (raw[3] < MISSING), raw[3] + 2, raw[3]))
            np.testing.assert_array_equal(np.load(root / "archive/d2-2026121212.npz")["frames"], raw)
            self.assertEqual((models["d2"]["corrected"], models["ruc"]["corrected"]), (True, False))
            self.assertIn("Regenmesser", json.loads((root / "site/latest.json").read_text())["source"])

    def test_a_damaged_correction_is_ignored(self):
        with tempfile.TemporaryDirectory() as name:
            path = pathlib.Path(name) / "korrektur.json"
            self.assertEqual(build.read_tables(path), {})
            for table in (None, [0, 1], [0] * learn.CODES, [5] + list(range(1, learn.CODES)), "x"):
                path.write_text(json.dumps({"models": {"d2": {"active": True, "table": table}}}))
                self.assertEqual(build.read_tables(path), {})
            path.write_text("kaputt")
            self.assertEqual(build.read_tables(path), {})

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
