"""BEST WEATHER — welche Modelle und Größen in die Vorhersagedateien kommen

Die Faktoren sind die, mit denen Open-Meteo seine Werte speichert. So geht beim Umpacken nichts verloren.
"""

from __future__ import annotations

from dataclasses import dataclass

QUARTER, HOUR, THREE_HOURS = 900, 3600, 10800

LAYER_VALUES = ("temperature", "relative_humidity", "wind_u_component", "wind_v_component")
#: Druckflächen in hPa. ICON-D2 rechnet 950 statt 925, die übrigen umgekehrt
LEVELS = (1000, 950, 925, 850, 700, 600, 500)
D2_LEVELS = tuple(level for level in LEVELS if level != 925)
COARSE_LEVELS = tuple(level for level in LEVELS if level != 950)


def layer_scale(value, level):
    """Nach oben hin speichert Open-Meteo gröber."""
    if value == "temperature":
        return 2 + 8 * (level - 300) / 700
    if value == "relative_humidity":
        return min(1, 0.2 + 0.8 * level / 800)
    return 3 + 7 * (level - 500) / 500


SCALES = {
    "temperature_2m": 20, "relative_humidity_2m": 1, "dew_point_2m": 20, "pressure_msl": 10, "cloud_cover": 1, "wind_u_component_10m": 10,
    "wind_v_component_10m": 10, "wind_gusts_10m": 10, "weather_code": 1, "snow_depth": 100, "precipitation": 10, "snowfall_water_equivalent": 10,
    "freezing_level_height": 0.1, "cape": 0.1, "direct_radiation": 1, "diffuse_radiation": 1, "shortwave_radiation": 1, "visibility": 0.05,
    "showers": 10, "convective_inhibition": 1, "boundary_layer_height": 0.2, "temperature_2m_min": 20, "temperature_2m_max": 20,
    "precipitation_probability": 1, "uv_index": 20, "wind_speed_10m": 10, "wind_direction_10m": 1, "geopotential_height_850hPa": 1,
    **{f"{value}_{level}hPa": layer_scale(value, level) for value in LAYER_VALUES for level in LEVELS},
}

#: Aus Viertelstunden zusammengezählte Stunden (QUARTER_SUMS in build.py) und die Viertelstunden selbst
HOURS_OF_QUARTERS = ("precipitation", "snowfall_water_equivalent", "freezing_level_height", "cape", "direct_radiation", "diffuse_radiation")
QUARTERS = ("quarter_precipitation", "quarter_snowfall_water_equivalent", "quarter_shortwave_radiation")
#: Die Nummer einer Größe in den Dateien ist ihr Platz hier. Gegenstück: FIELDS in core/ownForecast/files.js
FIELDS = (*SCALES, *(f"hourly_{name}" for name in HOURS_OF_QUARTERS), *QUARTERS)

SURFACE = ("temperature_2m", "relative_humidity_2m", "pressure_msl", "cloud_cover", "wind_u_component_10m", "wind_v_component_10m",
           "wind_gusts_10m", "weather_code", "snow_depth")
ANCHOR = "geopotential_height_850hPa"


def base_layers(levels):
    """Für Nullgrad- und Schneefallgrenze an jedem Ort: Temperatur und Feuchte der drei Schichten, dazu eine Höhe."""
    return (*(f"{value}_{level}hPa" for value in LAYER_VALUES[:2] for level in levels if level in (950, 925, 850, 700)), ANCHOR)


def high_layers(levels):
    """Nur für Berge: alles Übrige."""
    return tuple(f"{value}_{level}hPa" for value in LAYER_VALUES for level in levels if f"{value}_{level}hPa" not in base_layers(levels))


@dataclass(frozen=True)
class Source:
    """Ein Ordner bei Open-Meteo. `per_file`: Zeitschritte je Datei."""
    model: str
    per_file: int
    fields: tuple
    step: int = HOUR


@dataclass(frozen=True)
class Model:
    """Dateien der App: `tile` aufeinanderfolgende Zellen je Datei. `grid` nennt das Gitter in grids.py."""
    name: str
    grid: str
    base: tuple
    high: tuple = ()
    tile: int = 16
    high_tile: int = 4
    quarters: Source | None = None
    #: So viele Stunden darf der Stand hinter Open-Meteo zurückliegen, bevor die App wieder dort fragt
    max_lag: int = 12

    @property
    def sources(self):
        return (*self.base, *((self.quarters,) if self.quarters else ()))


ICON = (*SURFACE, *HOURS_OF_QUARTERS)
MODELS = (
    Model("ruc", "d2", (Source("dwd_icon_d2_ruc_native", 100, (*SURFACE, *base_layers(D2_LEVELS))),), high_layers(D2_LEVELS),
          quarters=Source("dwd_icon_d2_ruc_native_15min", 397, HOURS_OF_QUARTERS, QUARTER), max_lag=3),
    Model("d2", "d2", (Source("dwd_icon_d2_native", 121, (*ICON, *base_layers(D2_LEVELS))),), high_layers(D2_LEVELS),
          quarters=Source("dwd_icon_d2_native_15min", 264, HOURS_OF_QUARTERS, QUARTER), max_lag=6),
    Model("eu", "eu", (Source("dwd_icon_eu_native", 193, (*ICON, *base_layers(COARSE_LEVELS))),), high_layers(COARSE_LEVELS)),
    Model("global", "global", (Source("dwd_icon_global_native", 253, (*ICON, *base_layers(COARSE_LEVELS))),), high_layers(COARSE_LEVELS)),
    Model("ifs", "ifs", (Source("ecmwf_ifs", 504, (
        "temperature_2m", "dew_point_2m", "pressure_msl", "cloud_cover", "wind_u_component_10m", "wind_v_component_10m", "wind_gusts_10m",
        "snow_depth", "precipitation", "snowfall_water_equivalent", "showers", "cape", "convective_inhibition", "boundary_layer_height",
        "visibility", "direct_radiation", "shortwave_radiation", "temperature_2m_max", "temperature_2m_min")),), tile=8),
    Model("knmi", "knmi", (Source("knmi_harmonie_arome_netherlands", 90, (
        "temperature_2m", "relative_humidity_2m", "cloud_cover", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "snow_depth",
        "precipitation", "snowfall_water_equivalent", "visibility", "shortwave_radiation")),), max_lag=6),
    Model("eueps", "eueps", (Source("dwd_icon_eu_eps_native", 193, ("precipitation_probability",)),)),
    Model("globaleps", "globaleps", (Source("dwd_icon_global_eps_native", 253, ("precipitation_probability",)),), max_lag=24),
    Model("ifseps", "quarterdegree", (Source("ecmwf_ifs025_ensemble", 104, ("precipitation_probability",), THREE_HOURS),), tile=8),
    Model("ifs025", "quarterdegree", (Source("ecmwf_ifs025", 104, base_layers(COARSE_LEVELS), THREE_HOURS),), high_layers(COARSE_LEVELS), 8, 8),
    Model("gfs", "quarterdegree", (Source("ncep_gfs025", 481, ("freezing_level_height", *base_layers(COARSE_LEVELS))),), high_layers(COARSE_LEVELS), 8, 8),
    Model("uv", "gfs013", (Source("ncep_gfs013", 481, ("uv_index",)),)),
)
#: Abweichungen bei IFS. Der Luftdruck steht dort in Pascal
SOURCE_SCALES = {("ecmwf_ifs", "pressure_msl"): 0.1, ("ecmwf_ifs", "wind_u_component_10m"): 20, ("ecmwf_ifs", "wind_v_component_10m"): 20}
#: Faktor in der Datei, wo er vom Faktor beim Lesen abweicht: hPa statt Pascal
FILE_SCALES = {("ecmwf_ifs", "pressure_msl"): 10}


#: Diese Größe gibt es nicht in jedem Lauf; auf ihre Datei wird deshalb nicht gewartet
NOT_IN_EVERY_RUN = {("ecmwf_ifs", "snow_depth")}


def source_scale(source, name):
    return SOURCE_SCALES.get((source.model, name), SCALES[name])


def file_scale(source, name):
    return FILE_SCALES.get((source.model, name), source_scale(source, name))
