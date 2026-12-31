"""Prüft Format, Verkleinerung und Ablauf der Kartenwerte ohne Internet: python -m unittest"""

import datetime as dt
import json
import pathlib
import tempfile
import types
import unittest
import zlib
from unittest import mock

import numpy as np

import build
import values
from dwd import UTC
from valuepack import DELTA, GROUPS, MISSING, TILE, encode, from_delta, read_tile, to_delta, write_level

FIXTURE = pathlib.Path(__file__).parents[2] / "tests/fixtures/rain-map/values-d2-2026121209/0.0625"
RUN = dt.datetime(2026, 12, 12, 9, tzinfo=UTC)
HOURS, ROWS, COLS = 14, 30, 26


def fixture_level():
    """Zwei mal zwei Felder ab 47° N und 9,9375° O; die Punkte ganz im Nordosten liegen außerhalb des Modells."""
    known = np.ones((ROWS, COLS), dtype=bool)
    known[25:, 24:] = False
    return types.SimpleNamespace(step=0.0625, row0=752, col0=106, rows=ROWS, cols=COLS, known=known)


def fixture_fields():
    """Jeder Wert hängt an Stunde, Zeile und Spalte. tests/valuePack.test.js rechnet mit denselben Formeln."""
    hour, row, col = np.meshgrid(np.arange(HOURS + 1), np.arange(ROWS), np.arange(COLS), indexing="ij")
    fields = {
        "temperature_2m": -8 + 0.4 * row + 0.2 * hour, "relative_humidity_2m": 60 + col, "precipitation": 0.1 * (hour % 5),
        "snowfall": 0.1 * (row % 3), "weather_code": np.where(col < 10, 3, 61), "cloud_cover_low": 4.0 * (col % 20),
        "wind_speed_10m": 5 + hour, "wind_direction_10m": 4.0 * ((row * col) % 90), "wind_gusts_10m": 20 + hour + row,
        "cloud_cover": 2.0 * row, "pressure_msl": 1000 + 0.2 * (row + hour), "cape": 20.0 * col,
    }
    known = fixture_level().known
    return {name: np.where(known, field, np.nan) for name, field in fields.items()}


def fixture_height():
    row, col = np.meshgrid(np.arange(ROWS), np.arange(COLS), indexing="ij")
    return np.where(fixture_level().known, 3000 - 100 * row + col, np.nan)


def write_fixture(folder):
    return write_level(folder, fixture_level(), fixture_fields(), fixture_height())


class Format(unittest.TestCase):
    def test_every_value_survives_within_half_a_step(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name)
            entry = write_fixture(folder)
            self.assertEqual(entry["tiles"], "111p")
            self.assertEqual(len(list(folder.iterdir())), 4 * 2 * len(GROUPS))
            fields, height = fixture_fields(), fixture_height()
            for group, names in GROUPS.items():
                for block, first, count in ((0, 0, 13), (1, 12, 3)):
                    for row in range(2):
                        for col in range(2):
                            heights, found = read_tile(zlib.decompress((folder / f"{group}-{block}-{row}-{col}.bin").read_bytes()), group)
                            area = (slice(row * TILE, (row + 1) * TILE), slice(col * TILE, (col + 1) * TILE))
                            size = height[area].shape
                            for name, step in names.items():
                                self.assertEqual(found[name].shape, (count, TILE, TILE))
                                np.testing.assert_allclose(found[name][:, :size[0], :size[1]], fields[name][(slice(first, first + count), *area)], atol=step / 2 + 1e-4)
                                self.assertTrue(np.isnan(found[name][:, size[0]:]).all(), "neben dem Gitter gibt es nichts")
                            if group == "surface":
                                np.testing.assert_array_equal(np.where(heights == -32768, np.nan, heights)[:size[0], :size[1]], height[area])

    def test_the_shared_fixture_is_up_to_date(self):
        with tempfile.TemporaryDirectory() as name:
            write_fixture(pathlib.Path(name))
            for file in FIXTURE.iterdir():
                self.assertEqual(zlib.decompress(file.read_bytes()), zlib.decompress((pathlib.Path(name) / file.name).read_bytes()), file.name)

    def test_differences_run_over_and_come_back(self):
        codes = np.random.default_rng(1).integers(0, 256, (5, TILE, TILE), dtype=np.uint8)
        np.testing.assert_array_equal(from_delta(to_delta(codes)), codes)

    def test_a_wide_range_gets_coarser_steps_and_nan_stays_unknown(self):
        first, step, codes = encode(np.array([-30.0, 45.0, np.nan]), 0.2)
        self.assertEqual((round(step, 6), codes[2]), (0.4, MISSING))
        np.testing.assert_allclose(first + codes[:2] * step, [-30, 45], atol=step / 2)
        self.assertEqual(encode(np.full(3, np.nan), 0.2)[2].tolist(), [MISSING] * 3)
        self.assertEqual(encode(np.array([0.0, 254.0]), 1)[1:][0], 1.0)
        self.assertEqual(encode(np.array([0.0, 255.0]), 1)[1:][0], 2.0)

    def test_only_known_names_are_stored_as_differences(self):
        self.assertLessEqual(DELTA, {name for names in GROUPS.values() for name in names})


def cells(south=46.0, north=48.0, west=9.0, east=12.0, gap=0.02):
    lat, lon = np.meshgrid(np.arange(south, north, gap), np.arange(west, east, gap), indexing="ij")
    return lat.ravel(), lon.ravel()


class Levels(unittest.TestCase):
    def test_a_point_gets_the_mean_of_the_cells_around_it(self):
        lat, lon = cells()
        level = values.Level(0.25, lat, lon)
        # Ein lineares Feld bleibt im Inneren, wie es ist
        found = level.mean(lat * 10 + lon)
        rows, cols = np.arange(level.rows) + level.row0, np.arange(level.cols) + level.col0
        expected = rows[:, None] * 0.25 * 10 + cols * 0.375
        np.testing.assert_allclose(found[1:-1, 1:-1], expected[1:-1, 1:-1], atol=0.12)

    def test_codes_are_never_averaged(self):
        lat, lon = cells()
        codes = np.where(lon < 10.5, 3, 95)
        self.assertLessEqual(set(np.unique(values.Level(0.125, lat, lon).nearest(codes)[1:-1, 1:-1])), {3.0, 95.0})

    def test_beside_the_model_there_is_no_value(self):
        lat, lon = cells()
        is_model = (lat < 47) | (lon < 10)
        level = values.Level(0.125, lat[is_model], lon[is_model])
        found = level.mean(np.ones(is_model.sum()))
        self.assertEqual((found[2, 2], np.isnan(found[-1, -1])), (1, True))

    def test_a_box_cuts_the_grid(self):
        level = values.Level(0.5, *cells(), (46.6, 47.6, 9.8, 11.3))
        self.assertEqual((level.row0, level.rows, level.col0, level.cols), (94, 2, 14, 2))
        self.assertTrue(level.known.all())


class Fields(unittest.TestCase):
    def test_units_hours_and_wind(self):
        lat, lon = cells(gap=0.05)
        level = values.Level(0.5, lat, lon, (46.6, 47.4, 9.8, 11.3))
        flat = {"T_2M": 273.15, "RELHUM_2M": 80, "CLCL": 40, "CLCT": 90, "PMSL": 101300, "CAPE_ML": 100, "U_10M": -10, "V_10M": 0, "VMAX_10M": 20, "WW": 61}

        def field(url):
            _, name, hour = url.split("|")
            if int(hour) == 0:
                self.assertNotIn(name, values.NOT_AT_START, "zum Beginn gibt es diese Felder nicht")
            sums = {"TOT_PREC": 2.0, "SNOW_GSP": 1.0, "SNOW_CON": 0.5}
            return np.full(len(lat), sums[name] * int(hour) if name in sums else flat[name], dtype=float)

        with mock.patch.multiple(values, download=lambda url: url, read_grib=field, field_url=lambda model, name, run, minutes: f"{model}|{name}|{minutes // 60}"):
            [found] = values.load_fields("icon-d2", RUN, 3, [level])
        at = lambda name: found[name][:, 0, 0].astype(float).round(3).tolist()  # noqa: E731
        self.assertEqual((at("temperature_2m")[1], at("pressure_msl")[1], at("wind_speed_10m")[1], at("wind_gusts_10m")[1]), (0, 1013, 36, 72))
        self.assertEqual(at("wind_direction_10m")[1], 90, "Wind nach Westen kommt aus Osten")
        self.assertEqual((at("precipitation")[1:], at("snowfall")[1:]), ([2, 2, 2], [1.05] * 3), "Mengen gelten für die Stunde, die endet")
        self.assertTrue(all(np.isnan(at(name)[0]) for name in ("precipitation", "snowfall", "wind_gusts_10m", "weather_code")))


class Build(unittest.TestCase):
    """Der Ablauf mit einem erfundenen Wetterdienst."""

    def run_build(self, root, run):
        lat, lon = cells(gap=0.05)
        models = {"d2": ("icon-d2", HOURS, (0.5,), None), "eu": ("icon-eu", HOURS, (0.25, 1), (46.6, 47.6, 9.5, 11))}
        fields = lambda model, start, hours, levels: [{name: np.zeros((hours + 1, level.rows, level.cols)) for names in GROUPS.values() for name in names} for level in levels]  # noqa: E731
        with mock.patch.multiple(values, MODELS=models, find_run=mock.Mock(side_effect=run if isinstance(run, Exception) else [run] * 2),
                                 cell_places=lambda model: (lat, lon, lat * 0), load_fields=fields):
            return values.build(root)

    def test_a_run_is_built_once_and_the_one_before_stays(self):
        with tempfile.TemporaryDirectory() as name:
            root, site = pathlib.Path(name), pathlib.Path(name) / "site"
            site.mkdir()
            (site / "latest.json").write_text(json.dumps({**build.LAYOUT, "models": {"d2": 1}}))
            for back, expected in ((9, True), (6, True), (3, True), (3, False)):
                self.assertEqual(self.run_build(root, RUN - dt.timedelta(hours=back))[0], expected)
            self.assertEqual(sorted(path.name for path in site.glob("values-d2-*")), ["values-d2-2026121203", "values-d2-2026121206"])
            manifest = json.loads((site / "latest.json").read_text())
            self.assertEqual((manifest["models"], manifest["format"]), ({"d2": 1}, build.FORMAT), "der Eintrag des Regens bleibt")
            entry = manifest["values"]["models"]["d2"]
            self.assertEqual((entry["run"], entry["hours"], entry["levels"][0]["step"]), ("2026-12-12T06:00Z", HOURS, 0.5))
            self.assertTrue((site / "values-d2-2026121206/0.5/surface-0-0-0.bin").exists())
            self.assertTrue((site / "values-eu-2026121206/1/sky-1-0-0.bin").exists())
            fine, coarse = manifest["values"]["models"]["eu"]["levels"]
            self.assertEqual((fine["row0"] * 0.25, (fine["row0"] + fine["rows"] - 1) * 0.25), (46.75, 47.5), "feine Punkte nur im Ausschnitt")
            self.assertEqual((coarse["row0"], coarse["row0"] + coarse["rows"] - 1), (46, 48), "grobe im ganzen Modellgebiet")
            # Schreibt danach der Regen das Verzeichnis neu, bleiben die Kartenwerte darin
            self.assertEqual(build.read_values(site)["values"], manifest["values"])

    def test_an_outage_keeps_the_old_values_until_the_app_would_not_use_them(self):
        with tempfile.TemporaryDirectory() as name:
            root = pathlib.Path(name)
            (root / "site").mkdir()
            self.assertEqual(self.run_build(root, OSError("weg")), (False, {}))
            self.run_build(root, RUN)
            changed, models = self.run_build(root, OSError("weg"))
            self.assertFalse(changed)
            self.assertTrue(values.is_usable(models, RUN + dt.timedelta(hours=11)))
            self.assertFalse(values.is_usable(models, RUN + dt.timedelta(hours=12)))
        self.assertFalse(values.is_usable({}, RUN))

    def test_another_format_is_built_again(self):
        with tempfile.TemporaryDirectory() as name:
            site = pathlib.Path(name)
            for content, expected in (({"values": {**values.LAYOUT, "models": {"d2": 1}}}, {"d2": 1}),
                                      ({"values": {**values.LAYOUT, "tile": 32, "models": {"d2": 1}}}, {}), ({"values": []}, {}), ([], {})):
                (site / "latest.json").write_text(json.dumps(content))
                self.assertEqual(values.read_known(site), expected)


if __name__ == "__main__":
    unittest.main()
