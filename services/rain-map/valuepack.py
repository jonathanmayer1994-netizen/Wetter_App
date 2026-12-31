"""BEST WEATHER — Dateiformat der Kartenwerte (Gegenstück: features/map/valuePack.js)

Ein Modelllauf ist ein Ordner mit einem Unterordner je Punktabstand. Die Punkte liegen auf dem Gitter der App: Breite = Zeile * Abstand,
Länge = Spalte * Abstand * 1,5. Darin Felder von 24 x 24 Punkten, Blöcke von zwölf Stunden und drei Gruppen, damit eine Ebene der Karte
nur lädt, was sie zeigt:

    <Abstand>/<Gruppe>-<Block>-<Zeile>-<Spalte>.bin   zlib

Entpackt: in der Gruppe surface zuerst die Geländehöhe des Modells (int16 je Punkt, Unterschied zum Punkt davor). Dann je Größe Anfang
und Schrittweite (zwei float32) und ein Byte je Punkt: Stunde für Stunde, darin von Süd nach Nord und West nach Ost. Wert = Anfang +
Byte * Schrittweite, 255 = keine Angabe. Größen in DELTA speichern erst den Unterschied zum Punkt davor, dann den zur Stunde davor, jeweils
modulo 256. Ein Block enthält auch die erste Stunde des nächsten, damit zwischen zwei Stunden immer eine Datei genügt.

Das Verzeichnis nennt je Feld ein Zeichen: 1 = überall Werte, p = teilweise, x = kein Wert und keine Datei.
"""

import numpy as np

from rainpack import pack

FORMAT = 1
TILE = 24
BLOCK_HOURS = 12
LON_FACTOR = 1.5
MISSING = 255
NO_HEIGHT = -32768
#: Größe -> kleinste Schrittweite. Reichen 255 Stufen nicht, verdoppelt sie sich.
GROUPS = {
    "surface": {"temperature_2m": 0.2, "relative_humidity_2m": 1, "precipitation": 0.1, "snowfall": 0.1, "weather_code": 1, "cloud_cover_low": 4},
    "wind": {"wind_speed_10m": 1, "wind_direction_10m": 4, "wind_gusts_10m": 1},
    "sky": {"cloud_cover": 2, "pressure_msl": 0.2, "cape": 20},
}
DELTA = {"temperature_2m", "relative_humidity_2m", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "pressure_msl"}


def encode(values, step):
    """Anfang, Schrittweite und ein Byte je Wert; NaN heißt keine Angabe."""
    known = values[~np.isnan(values)]
    if not known.size:
        return 0.0, float(step), np.full(values.shape, MISSING, dtype=np.uint8)
    while np.rint(known.max() / step) - np.rint(known.min() / step) >= MISSING:
        step *= 2
    first = np.rint(known.min() / step)
    codes = np.where(np.isnan(values), MISSING, np.rint(np.nan_to_num(values) / step) - first)
    return float(first * step), float(step), codes.astype(np.uint8)


def to_delta(codes):
    """Unterschied zum Punkt davor, dann zur Stunde davor. Bytes laufen dabei über und beim Zurückrechnen wieder zurück."""
    flat = codes.reshape(len(codes), -1)
    along = np.diff(flat, axis=1, prepend=np.uint8(0))
    return np.concatenate([along[:1], np.diff(along, axis=0)]).reshape(codes.shape)


def from_delta(codes):
    flat = np.cumsum(codes.reshape(len(codes), -1), axis=0, dtype=np.uint8)
    return np.cumsum(flat, axis=1, dtype=np.uint8).reshape(codes.shape)


def pad(values, missing):
    """Felder am Rand des Gitters auf volle Größe."""
    rows, cols = values.shape[-2:]
    return np.pad(values, [(0, 0)] * (values.ndim - 2) + [(0, TILE - rows), (0, TILE - cols)], constant_values=missing)


def write_tile(path, group, fields, height):
    """`fields`: je Größe (Stunden, Zeilen, Spalten) eines Felds."""
    parts = []
    if group == "surface":
        whole = np.where(np.isnan(height), NO_HEIGHT, np.rint(np.nan_to_num(height))).astype(np.int16)
        parts.append(np.diff(pad(whole, NO_HEIGHT).ravel(), prepend=np.int16(0)).astype("<i2").tobytes())
    for name, step in GROUPS[group].items():
        first, step, codes = encode(pad(fields[name], np.nan), step)
        parts += [np.array([first, step], dtype="<f4").tobytes(), (to_delta(codes) if name in DELTA else codes).tobytes()]
    path.write_bytes(pack(np.frombuffer(b"".join(parts), dtype=np.uint8)))


def read_tile(data, group):
    """Höhe und Werte eines entpackten Felds, für die Tests."""
    cells, at, height = TILE * TILE, 0, None
    if group == "surface":
        height = np.cumsum(np.frombuffer(data, "<i2", cells), dtype=np.int16).reshape(TILE, TILE)
        at = 2 * cells
    size = (len(data) - at) // len(GROUPS[group]) - 8
    fields = {}
    for name in GROUPS[group]:
        first, step = np.frombuffer(data, "<f4", 2, at)
        codes = np.frombuffer(data, np.uint8, size, at + 8).reshape(-1, TILE, TILE)
        codes = from_delta(codes) if name in DELTA else codes
        fields[name] = np.where(codes == MISSING, np.nan, first + codes * float(step))
        at += 8 + size
    return height, fields


def write_level(folder, level, fields, height):
    """Schreibt alle Felder eines Punktabstands und nennt den Eintrag für das Verzeichnis."""
    folder.mkdir(parents=True, exist_ok=True)
    hours = len(next(iter(fields.values()))) - 1
    states = ""
    for top in range(0, level.rows, TILE):
        for left in range(0, level.cols, TILE):
            area = (slice(top, top + TILE), slice(left, left + TILE))
            known = level.known[area]
            states += "1" if known.all() else "p" if known.any() else "x"
            if not known.any():
                continue
            for block in range((hours + BLOCK_HOURS - 1) // BLOCK_HOURS):
                times = slice(block * BLOCK_HOURS, (block + 1) * BLOCK_HOURS + 1)
                for group, names in GROUPS.items():
                    write_tile(folder / f"{group}-{block}-{top // TILE}-{left // TILE}.bin", group,
                               {name: fields[name][(times, *area)] for name in names}, height[area])
    return {"step": level.step, "row0": level.row0, "col0": level.col0, "rows": level.rows, "cols": level.cols, "tiles": states}
