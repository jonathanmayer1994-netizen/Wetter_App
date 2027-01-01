"""Prüft Luft und Pollen ohne Internet: python -m unittest

`python test_air.py ../../tests/fixtures/rain-map/air` schreibt die Dateien für tests/airFiles.test.js neu.
"""

import json
import pathlib
import sys
import tempfile
import unittest
import zlib

import numpy as np

import air

FIXTURE = pathlib.Path(__file__).parents[2] / "tests/fixtures/rain-map/air"
RUN, FIRST, HOURS, ROWS, COLS = 499632, 499629, 30, 24, 33


def fixture_fields():
    """Unten rechts fehlen Werte; Birke übersteigt, was in ein Byte passt."""
    row, col, hour = np.meshgrid(np.arange(ROWS), np.arange(COLS), np.arange(HOURS), indexing="ij")
    fields = {name: np.full(row.shape, 10, dtype=np.int16) for name in air.LIMITS}
    fields["pm2_5"] = (4 + 10 * col).astype(np.int16)
    fields["ozone"] = (600 + 20 * hour).astype(np.int16)
    fields.update({name: (i * 100 + row + hour).astype(np.int16) for i, name in enumerate(air.POLLEN)})
    fields["birch_pollen"] = (5000 - 40 * hour + 10 * row + col).astype(np.int16)
    for values in fields.values():
        values[20:, 30:] = air.MISSING
    return fields


def write_source(folder, fields=None, run=RUN):
    for name, values in (fields or fixture_fields()).items():
        np.save(folder / f"{name}.npy", values)
    (folder / "meta.json").write_text(json.dumps({"run": run, "first": FIRST}))


def unpack(data):
    return data[:12] + zlib.decompress(data[12:])


def decode(data):
    hours = int.from_bytes(data[2:4], "little")
    low, high = np.frombuffer(zlib.decompress(data[12:]), np.uint8).reshape(data[1], 2, air.TILE, air.TILE, hours).astype(np.uint16).transpose(1, 0, 2, 3, 4)
    return np.cumsum(low + (high << 8), axis=3, dtype=np.uint16).astype(np.int16)


class Air(unittest.TestCase):
    def setUp(self):
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.root = pathlib.Path(holder.name)
        (self.root / "site").mkdir()
        write_source(self.root)

    def test_the_shared_fixture_is_up_to_date(self):
        air.publish(self.root, self.root / "site")
        files = list(FIXTURE.rglob("*.bin"))
        self.assertEqual(len(files), 3)
        for file in files:
            self.assertEqual(unpack(file.read_bytes()), unpack((self.root / "site/air" / file.relative_to(FIXTURE)).read_bytes()), file.name)

    def test_every_number_survives(self):
        fields = fixture_fields()
        air.publish(self.root, self.root / "site")
        tile = decode((self.root / "site/air/0/1-2.bin").read_bytes())
        np.testing.assert_array_equal(tile[6], fields["birch_pollen"][10:20, 20:30])
        edge = decode((self.root / "site/air/0/2-3.bin").read_bytes()) if (self.root / "site/air/0/2-3.bin").exists() else None
        self.assertIsNone(edge, "ganz ohne Werte gibt es keine Datei")

    def test_index_like_the_service(self):
        one = {name: np.full(1, 0, dtype=np.int16) for name in air.LIMITS}
        # Werte und Teilindex aus Antworten von Open-Meteo vom 1. Januar 2027; der letzte liegt über der höchsten Stufe
        for name, tenths, index in (("pm2_5", 119, 34), ("pm2_5", 662, 68), ("pm10", 750, 48), ("nitrogen_dioxide", 320, 44), ("ozone", 530, 18), ("sulphur_dioxide", 211, 21), ("pm2_5", 1650, 110)):
            self.assertEqual(air.air_index({**one, name: np.array([tenths])})[0], index, name)
        self.assertTrue(np.isnan(air.air_index({**one, "ozone": np.array([air.MISSING])})[0]), "ohne Ozon kein Index")

    def test_coarse_levels_are_means_of_known_cells(self):
        values = np.arange(30, dtype=float).reshape(5, 6, 1)
        values[0, 0] = np.nan
        coarse = air.coarsen(values, 4)[:, :, 0]
        self.assertEqual(coarse.shape, (2, 2))
        self.assertAlmostEqual(coarse[0, 0], np.nanmean(values[:4, :4]))
        self.assertAlmostEqual(coarse[1, 1], np.mean(values[4:, 4:]))
        self.assertTrue(np.isnan(air.coarsen(np.full((4, 4, 1), np.nan), 4)[0, 0, 0]))

    def test_a_failed_run_keeps_the_old_files(self):
        site = self.root / "site"
        self.assertEqual(air.known_run(site), 0)
        air.publish(self.root, site)
        self.assertEqual(air.known_run(site), RUN)
        before = (site / "air/0/0-0.bin").read_bytes()
        (self.root / "ozone.npy").write_bytes(b"kaputt")
        with self.assertRaises(ValueError):
            air.publish(self.root, site)
        self.assertEqual((site / "air/0/0-0.bin").read_bytes(), before)
        (site / "air/latest.json").write_text("{")
        self.assertEqual(air.known_run(site), 0, "ein beschädigtes Verzeichnis heißt neu rechnen")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        target = pathlib.Path(sys.argv[1])
        with tempfile.TemporaryDirectory() as name:
            root = pathlib.Path(name)
            write_source(root)
            (root / "site").mkdir()
            air.publish(root, root / "site")
            for path in ("0/0-0.bin", "0/2-2.bin", "1/0-0.bin"):
                (target / path).parent.mkdir(parents=True, exist_ok=True)
                (target / path).write_bytes((root / "site/air" / path).read_bytes())
    else:
        unittest.main()
