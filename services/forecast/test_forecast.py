"""Prüft Format, Gitter und Ablauf ohne Internet. `python test_forecast.py ORDNER` schreibt die Beispieldateien für tests/ownForecast.test.js."""

import json
import pathlib
import struct
import sys
import tempfile
import unittest
import zlib

import numpy as np

import build
import cellpack
import grids
from models import FIELDS, HOURS_OF_QUARTERS, MODELS, source_scale

RUN = 500000
FIRST = RUN - 3


def sample_series():
    """Zwei Kacheln zu je vier Zellen, zehn Stunden, mit Lücke, großen und negativen Zahlen"""
    cells, hours = np.meshgrid(np.arange(8), np.arange(10), indexing="ij")
    temperature = (100 * cells - 37 * hours).astype(np.int16)
    temperature[2, 4] = cellpack.MISSING
    large = np.where(hours % 2, 32767, -32767).astype(np.int16)
    quarters = (cells * 10 + hours).astype(np.int16)
    return [
        cellpack.Series(FIELDS.index("temperature_2m"), 20, 4, temperature, 0, 3),
        cellpack.Series(FIELDS.index("pressure_msl"), 10, 4, large, 0, 0),
        cellpack.Series(FIELDS.index("uv_index"), 20, 4, np.full((8, 10), cellpack.MISSING, np.int16)),
        cellpack.Series(FIELDS.index("quarter_precipitation"), 10, 1, quarters, 4, 4),
    ]


def write_samples(folder):
    cellpack.write(folder / "cells", np.array([5, 9]), 4, np.array([True, False]), sample_series(), FIRST, RUN)
    lat, lon = np.array([47.5, 47.625]), np.array([10.25, 10.5])
    parts = [(np.array([10 * number, 10 * number + 1]), lat, lon, np.array([number * 100.5, -999])) for number in range(len(grids.GRIDS))]
    (folder / "grid.bin").write_bytes(grids.encode(parts))


def read(data, slot):
    """Liest eine Zelle auf einem anderen Weg als die App"""
    form, count, cells, first, run = struct.unpack_from("<BBHII", data)
    heads = [struct.unpack_from("<BBHHf", data, 12 + 10 * number) for number in range(count)]
    body = np.frombuffer(zlib.decompress(data[12 + 10 * count:]), np.uint8)
    found, start = {}, 0
    for number, quarters, begin, steps, scale in heads:
        size = cells * steps
        folded = (body[start:start + size].astype(np.int32) | body[start + size:start + 2 * size].astype(np.int32) << 8).reshape(cells, steps)
        change = (folded >> 1) ^ -(folded & 1)
        found[FIELDS[number]] = begin, quarters, scale, np.cumsum(np.cumsum(change, axis=0), axis=1).astype(np.int16)[slot].tolist()
        start += 2 * size
    return form, first, run, found


class Format(unittest.TestCase):
    def test_every_number_comes_back(self):
        with tempfile.TemporaryDirectory() as name:
            folder = pathlib.Path(name) / "out"
            folder.mkdir()
            write_samples(folder)
            series = sample_series()
            whole, late = ((folder / f"cells/{tile}.bin").read_bytes() for tile in (5, 9))
        self.assertEqual(read(whole, 2)[:3], (1, FIRST, RUN))
        self.assertEqual(read(whole, 2)[3]["temperature_2m"], (0, 4, 20, series[0].codes[2].tolist()))
        self.assertEqual(read(late, 1)[3]["temperature_2m"], (3, 4, 20, series[0].codes[5, 3:].tolist()))
        self.assertEqual(read(late, 3)[3]["pressure_msl"][3], series[1].codes[7].tolist())
        self.assertEqual(read(whole, 0)[3]["quarter_precipitation"][:2], (1, 1), "Beginn in Stunden, auch bei Viertelstunden")
        self.assertNotIn("uv_index", read(whole, 0)[3])

    def test_tiles_are_filled_up_at_the_end_of_the_grid(self):
        tiles, cells = cellpack.tiles_of(np.array([1, 2, 9]), 4, 10)
        self.assertEqual(tiles.tolist(), [0, 2])
        self.assertEqual(cells.tolist(), [0, 1, 2, 3, 8, 9, 9, 9])

    def test_scales_fit_into_the_files(self):
        self.assertLess(len(FIELDS), 256)
        for model in MODELS:
            for source in model.sources:
                for name in source.fields:
                    self.assertIn(name, FIELDS)
                    self.assertGreater(source_scale(source, name), 0)


class Quarters(unittest.TestCase):
    def test_amounts_are_added_and_states_taken(self):
        codes = np.array([[1, 2, 3, 4, 5, 6, cellpack.MISSING, 8]], np.int16)
        hours, factor = build.sum_quarters(codes, "precipitation")
        self.assertEqual((hours.tolist(), factor), ([[10, cellpack.MISSING]], 1))
        self.assertEqual(build.sum_quarters(codes, "direct_radiation")[1], 4)
        self.assertEqual(build.sum_quarters(codes, "cape")[0].tolist(), [[4, 8]])

    def test_quarters_start_at_a_full_hour(self):
        codes = {name: np.ones((1, 4 * (build.HOURS_BEFORE + build.HOURS_AHEAD + 1)), np.int16) for name in HOURS_OF_QUARTERS}
        ruc = next(model for model in MODELS if model.name == "ruc")
        codes["precipitation"][0, 4] = 9
        entries = {name: values for name, _, _, _, values in build.quarter_series(ruc.quarters, codes, ruc)}
        self.assertEqual(entries["precipitation"][0, 0], 4)
        self.assertEqual(entries["precipitation"][0, 1], 12)
        self.assertEqual(entries["quarter_precipitation"][0, 0], 9, "die erste Viertelstunde endet um 15 nach")


class Grid(unittest.TestCase):
    def test_regular_cells_around_a_tile(self):
        lat, lon = grids.regular_places((721, 1440), -90, -180, 0.25, 0.25)
        ids = grids.candidates("quarterdegree", lat, lon, 47.5, 10.25)
        self.assertEqual(sorted({float(value) for value in lat[ids]}), [47.25, 47.5, 47.75, 48.0])
        self.assertEqual(len(ids), 16)

    def test_gaussian_rows(self):
        lat, lon = grids.ifs_places()
        self.assertEqual(len(lat), 6599680)
        self.assertEqual(int((lat == lat[0]).sum()), 20)
        self.assertTrue(lat[0] > 89.9 and lon.min() >= -180 and lon.max() < 180)

    def test_area(self):
        def inside(lat, lon):
            return grids.AREA[int((lat - grids.SOUTH) / grids.BIN)][int((lon - grids.WEST) / grids.BIN)] == "#"
        self.assertEqual({len(row) for row in grids.AREA}, {round((grids.EAST - grids.WEST) / grids.BIN)})
        self.assertEqual(len(grids.AREA), round((grids.NORTH - grids.SOUTH) / grids.BIN))
        self.assertTrue(all(inside(*place) for place in ((52.5, 13.4), (48.2, 16.4), (46.2, 6.1), (47.1, 9.5), (54.8, 9.4), (51.0, 15.0))))
        self.assertFalse(any(inside(*place) for place in ((50.1, 14.4), (45.9, 12.5), (48.6, 7.0 - 1), (53.4, 14.9))))


class Flow(unittest.TestCase):
    METAS = {"dwd_icon_d2_ruc_native": {"run": RUN, "available": 50}, "dwd_icon_d2_ruc_native_15min": {"run": RUN, "available": 40}}

    def test_a_run_counts_when_all_its_sources_have_it(self):
        ruc = MODELS[0]
        half = {**self.METAS, "dwd_icon_d2_ruc_native_15min": {"run": RUN - 1, "available": 40}}
        known = {"models": {"ruc": {"run": RUN, "available": 50}}}
        self.assertEqual((build.is_complete(ruc, self.METAS), build.is_complete(ruc, half)), (True, False))
        self.assertEqual((build.is_current(ruc, self.METAS, known), build.is_current(ruc, self.METAS, {"models": {}})), (True, False))
        self.assertFalse(build.is_current(ruc, self.METAS, {"models": {"ruc": {"run": RUN, "available": 49}}}), "derselbe Lauf, neu ausgegeben")

    def test_coarse_models_start_shortly_before_the_finer_one_ends(self):
        d2, ifs = (next(model for model in MODELS if model.name == name) for name in ("d2", "ifs"))
        state = {"models": {"ruc": {"end": FIRST + 40}, "global": {"end": FIRST + 200}}}
        self.assertEqual(build.start_of(d2, "temperature_2m", state, FIRST), 40 - build.OVERLAP)
        self.assertEqual(build.start_of(d2, "temperature_2m", {"models": {}}, FIRST), 0)
        self.assertEqual((build.start_of(ifs, "visibility", state, FIRST), build.start_of(ifs, "cape", state, FIRST)), (0, 200 - build.OVERLAP))

    def test_the_files_are_switched_off_and_on_again(self):
        hour = build.HOUR
        with tempfile.TemporaryDirectory() as name:
            work = pathlib.Path(name)
            (work / "site").mkdir()
            state = {"grid": {"built": 1}, "behind": {}, "models": {model.name: {"run": RUN} for model in MODELS}}

            def publish(hours, has_changed=False):
                has_news = build.publish(work, state, hours * hour, has_changed)
                return has_news, json.loads((work / "site/latest.json").read_text())["reason"]
            self.assertEqual(publish(10), (True, None))
            self.assertEqual(publish(11), (False, None), "nichts Neues")
            self.assertEqual(publish(11, has_changed=True), (True, None))
            self.assertEqual(publish(13), (True, None), "der Stand muss erneuert werden")
            state["behind"] = {"ruc": 11 * hour, "ifs": 11 * hour}
            self.assertEqual(publish(14), (False, None))
            self.assertEqual(publish(14.5), (True, "zu alt: ruc"))
            state["behind"] = {}
            (work / "vergleich.json").write_text('{"off": true}')
            self.assertEqual(publish(14.6), (True, "weicht von Open-Meteo ab"))
            (work / "vergleich.json").write_text('{"off": false}')
            self.assertEqual(publish(14.7), (True, None))
            del state["models"]["uv"]
            self.assertEqual(publish(14.8), (True, "zu alt: uv"))


if __name__ == "__main__":
    if len(sys.argv) == 2 and not sys.argv[1].startswith("-"):
        target = pathlib.Path(sys.argv[1])
        target.mkdir(parents=True, exist_ok=True)
        write_samples(target)
    else:
        unittest.main()
