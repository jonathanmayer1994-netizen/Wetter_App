"""
Feste Antworten aller Dienste für die Browser-Tests

Der erfundene Tag ist Dienstag, der 24. November 2026, 13:20 Uhr. In Kempten sind es 8,4 °C unter lockeren Wolken. Von 15 bis
17 Uhr regnet es, zwischen 16 und 17 Uhr kommen Böen bis 58 km/h. Am Mittwoch gibt es um 14 Uhr ein Gewitter, der Donnerstag ist
sonnig, am Freitagvormittag schneit es.

Mengen, Böen und Wettercodes stehen wie bei Open-Meteo am Ende ihrer Stunde. Geliefert wird nur, was die App abfragt. Kennt
diese Datei einen Dienst oder Wert nicht, meldet sie einen Fehler und merkt sich die Adresse in `unknown`; jede Suite prüft am
Ende, dass diese Liste leer ist.
"""

import base64
import json
import math
import re
import struct
import zlib
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

CET = timezone(timedelta(hours=1))
RAIN_MAP = "jonathanmayer1994-netizen.github.io"
#: Kartenwerte wie in services/rain-map/values.py: Beginn des Laufs, Stunden, Ausschnitt (Süd, Nord, West, Ost), Punktabstände
MAP_VALUES = {"d2": (10, 48, (43.25, 58, -3.75, 20.25), (0.0625, 0.125, 0.25)), "eu": (7, 60, (34.5, 70.4, -12, 35.25), (0.125, 0.25, 0.5, 1, 2))}
VALUE_GROUPS = {
    "surface": {"temperature_2m": 0.2, "relative_humidity_2m": 1, "precipitation": 0.1, "snowfall": 0.1, "weather_code": 1, "cloud_cover_low": 4},
    "wind": {"wind_speed_10m": 1, "wind_direction_10m": 4, "wind_gusts_10m": 1},
    "sky": {"cloud_cover": 2, "pressure_msl": 0.2, "cape": 20},
}
VALUES_AS_DIFFERENCE = {"temperature_2m", "relative_humidity_2m", "wind_speed_10m", "wind_direction_10m", "wind_gusts_10m", "pressure_msl"}
MAP_TILE = Path(__file__).parent.parent / "fixtures/map-14.pbf"
NOW = datetime(2026, 11, 24, 13, 20, tzinfo=CET)
TODAY = NOW.replace(hour=0, minute=0)
HOUR = timedelta(hours=1)
DAY = timedelta(days=1)

KEMPTEN = {"name": "Kempten (Allgäu)", "lat": 47.7267, "lon": 10.3168, "elevation": 674, "country": "Deutschland", "isMountain": False}
ZUGSPITZE = {"name": "Zugspitze", "lat": 47.4211, "lon": 10.9853, "elevation": 2962, "country": "Deutschland", "isMountain": True}
KUEHTAI = {"name": "Kühtai", "lat": 47.2, "lon": 11.02, "elevation": 2020, "country": "Österreich", "isMountain": True}
DAVOS = {"name": "Weissfluhjoch", "lat": 46.835, "lon": 9.795, "elevation": 2693, "country": "Schweiz", "isMountain": True}

# Tag und Uhrzeit, zu der die Stunde beginnt
SNOW_HOUR = {"precipitation": 1.0, "snowfall": 0.7, "weather_code": 73, "precipitation_probability": 85}
EVENTS = {
    (0, 15): {"precipitation": 1.2, "weather_code": 61, "wind_gusts_10m": 40, "precipitation_probability": 80},
    (0, 16): {"precipitation": 0.8, "weather_code": 61, "wind_gusts_10m": 58, "precipitation_probability": 80},
    (1, 14): {"precipitation": 4.0, "weather_code": 95, "wind_gusts_10m": 72, "precipitation_probability": 60, "cape": 900},
    **{(3, h): SNOW_HOUR for h in range(6, 12)},
}
CLOUDS = {2: 5, 3: 95}
DAY_TEMP = {1: 1, 2: 2, 3: -8, 4: -6, 5: -4, 6: -2, 8: 1, 9: 2, 10: 2}
UV = {10: 0.6, 11: 1.0, 12: 1.2, 13: 1.0, 14: 0.6}
LEVELS = {1000: 110, 925: 760, 850: 1460, 700: 3010, 600: 4200, 500: 5570}
MODELS = {"icon_seamless": 0.0, "meteoswiss_icon_seamless": 0.0, "meteofrance_seamless": 0.0, "ukmo_seamless": 0.0, "ecmwf_ifs": 0.5, "gfs_seamless": -0.5,
          "best_match": 0.0, "ecmwf_aifs025_single": 0.5, "gem_seamless": 0.4, "metno_seamless": -0.4}
SUNRISE, SUNSET = "07:38", "16:33"


def day_of(t):
    return (t.date() - NOW.date()).days


def floor_hour(t):
    return t.replace(minute=0, second=0, microsecond=0)


def alert(level, event, hours, start=0):
    """Warnung im Format von Bright Sky, die in `start` Stunden beginnt und in `hours` Stunden endet."""
    return {"id": 1, "alert_id": "2.49.0.0.276.0.DWD.TEST", "status": "actual", "effective": (NOW - timedelta(hours=1)).isoformat(), "onset": (NOW + timedelta(hours=start)).isoformat(),
            "expires": (NOW + timedelta(hours=hours)).isoformat(), "category": "met", "response_type": "prepare", "urgency": "immediate", "severity": level, "certainty": "likely",
            "event_code": 51, "event_en": event, "event_de": event, "headline_en": "Test", "headline_de": f"Amtliche WARNUNG vor {event}",
            "description_en": "Test", "description_de": "Es treten Sturmböen mit Geschwindigkeiten bis 75 km/h auf.", "instruction_en": None, "instruction_de": "Achten Sie auf herabfallende Äste."}


def temperature(t, elevation=700):
    hour = t.hour + t.minute / 60
    return 5 + DAY_TEMP.get(day_of(t), 0) + 3.5 * math.cos((hour - 14) / 12 * math.pi) - 0.0065 * (elevation - 700)


def in_austria(lat, lon):
    return lat < 47.4 and lon > 9.6


def cloud_code(cloud):
    return 0 if cloud < 15 else 2 if cloud < 80 else 3


def png(width, height, rows):
    """PNG aus RGB-Zeilen; mehr als ein paar Zeilen Code braucht es dafür nicht."""
    def chunk(kind, data):
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))
    header = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(b"".join(b"\0" + row for row in rows))) + chunk(b"IEND", b"")


@lru_cache(maxsize=None)
def terrain_tile():
    """Hügel, die über die Kachelränder hinweg weitergehen, 400 bis 2.000 m hoch (Terrarium-Kodierung)."""
    rows = []
    for y in range(256):
        row = bytearray()
        for x in range(256):
            value = 32768 + 1200 + 800 * math.sin(x / 128 * math.pi) * math.cos(y / 128 * math.pi)
            row += bytes((int(value) >> 8, int(value) & 255, int((value % 1) * 256)))
        rows.append(bytes(row))
    return png(256, 256, rows)


class UnknownRequest(Exception):
    pass


class Services:
    """Antwortet anstelle aller Dienste. Vor dem Öffnen der App lassen sich Ereignisse, Warnungen und Ausfälle einstellen."""

    def __init__(self):
        self.events = dict(EVENTS)
        self.current = {}
        self.alerts = []
        self.pollen = {}
        self.radar_rain = (NOW.replace(hour=14, minute=50), NOW.replace(hour=17, minute=0))
        self.down = set()
        # So viel zu warm war die Vorhersage an der Station in den letzten zwei Wochen; None: keine Messreihe, die App lernt nichts
        self.station_error = None
        self.offline = False
        self.requests = []
        # Anteil der Modellläufe mit Regen in den nassen Stunden, in Prozent
        self.rain_chance = 100
        self.unknown = []

    # --- Open-Meteo ------------------------------------------------------------------------------------------------

    def hour_values(self, t, elevation):
        """Alle Stundenwerte zu einem Zeitstempel, so wie Open-Meteo sie stempelt."""
        begun = t - HOUR
        ended = self.events.get((day_of(begun), begun.hour), {})
        cloud = CLOUDS.get(day_of(t), 40)
        ended_cloud = CLOUDS.get(day_of(begun), 40)
        base = temperature(t)
        temp = round(temperature(t, elevation), 1)
        daylight = {7: 22 / 60, 16: 33 / 60}.get(begun.hour, 1 if 8 <= begun.hour <= 15 else 0)
        since = (t - NOW.replace(hour=9, minute=0)) / HOUR
        values = {
            "temperature_2m": temp,
            "relative_humidity_2m": 78,
            "apparent_temperature": round(temp - 2.5, 1),
            "is_day": int(8 <= t.hour <= 16),
            "precipitation_probability": ended.get("precipitation_probability", 5),
            "precipitation": ended.get("precipitation", 0.0),
            "snowfall": ended.get("snowfall", 0.0),
            "weather_code": ended.get("weather_code", cloud_code(ended_cloud)),
            "wind_gusts_10m": ended.get("wind_gusts_10m", 24),
            "sunshine_duration": 0 if ended.get("precipitation") else round(3600 * daylight * (1 - ended_cloud / 100)),
            "pressure_msl": round(1018 - 1.2 * max(0, min(6, since)), 1),
            "visibility": 24000,
            "wind_speed_10m": 12,
            "wind_direction_10m": 225,
            "uv_index": UV.get(t.hour, 0.0),
            "cloud_cover": cloud,
            "cloud_cover_low": 20,
            "cape": self.events.get((day_of(t), t.hour), {}).get("cape", 20),
            "snow_depth": 0.6 if elevation >= 1500 else 0.0,
            "freezing_level_height": round(700 + base / 0.0065),
            "shortwave_radiation": round(280 * daylight),
            "direct_normal_irradiance": round(320 * daylight),
            "diffuse_radiation": round(90 * daylight),
            "soil_temperature_0cm": round(temp - 1, 1),
            "soil_temperature_6cm": 5.0,
            "soil_moisture_3_to_9cm": 0.31,
            "et0_fao_evapotranspiration": 0.03,
        }
        for hpa, z in LEVELS.items():
            values[f"temperature_{hpa}hPa"] = round(base - 0.0065 * (z - 700), 1)
            values[f"relative_humidity_{hpa}hPa"] = 90
            values[f"geopotential_height_{hpa}hPa"] = z
            values[f"wind_speed_{hpa}hPa"] = 20 + z // 100
            values[f"wind_direction_{hpa}hPa"] = 240
        return values

    def _series(self, times, elevation, names, models, first_missing):
        rows = [self.hour_values(t, elevation) for t in times]
        if not models:
            return {name: [row[name] for row in rows] for name in names}
        series = {}
        for model in models:
            shift = MODELS[model]
            for name in names:
                bias = shift if name == "temperature_2m" else 0
                # Das feine Modell rechnet nur fünf Tage weit
                series[f"{name}_{model}"] = [None if shift == 0 and t >= first_missing else round(row[name] + bias, 1) for t, row in zip(times, rows)]
        return series

    def forecast(self, query):
        lats, lons = query["latitude"].split(","), query["longitude"].split(",")
        heights = query["elevation"].split(",") if query.get("elevation") else [None] * len(lats)
        places = [self._forecast_at(float(lat), float(lon), float(z) if z else 700.0, query) for lat, lon, z in zip(lats, lons, heights)]
        return places if len(places) > 1 else places[0]

    def previous_runs(self, query):
        """Ältere Läufe: Die Vorhersage vom Vortag nennt hier dasselbe wie die frische."""
        models = query["models"].split(",")
        answer = self.forecast({**query, "hourly": "temperature_2m"})
        for model in models:
            answer["hourly"][f"temperature_2m_previous_day1_{model}"] = answer["hourly"][f"temperature_2m_{model}"]
        return answer

    def dwd_history(self, query):
        """Messreihe einer Station, um `station_error` kälter als die Vorhersage"""
        if self.station_error is None:
            return {"weather": [], "sources": [self.STATION]}
        rows, t = [], floor_hour(NOW) - 15 * DAY
        while t <= NOW:
            rows.append({"timestamp": t.isoformat(), "source_id": 4711, "temperature": round(temperature(t, 705) - self.station_error, 1)})
            t += HOUR
        return {"weather": rows, "sources": [self.STATION]}

    def norway(self, query):
        """Vorhersage von MET Norway: 60 Stunden stündlich, die Mengen gelten ab dem Zeitstempel"""
        steps = []
        for i in range(61):
            t = floor_hour(NOW) + i * HOUR
            v, following = self.hour_values(t, float(query["altitude"])), self.hour_values(t + HOUR, 700)
            details = {"air_temperature": v["temperature_2m"], "relative_humidity": 78, "wind_speed": 3.3, "wind_from_direction": 225, "cloud_area_fraction": v["cloud_cover"], "air_pressure_at_sea_level": v["pressure_msl"]}
            ahead = {"summary": {"symbol_code": "rain" if following["precipitation"] else "cloudy"}, "details": {"precipitation_amount": following["precipitation"]}}
            steps.append({"time": t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "data": {"instant": {"details": details}, **({"next_1_hours": ahead} if i < 60 else {})}})
        return {"type": "Feature", "properties": {"timeseries": steps}}

    def _forecast_at(self, lat, lon, elevation, query):
        number = lambda key, fallback=0: int(query.get(key, fallback))
        unix = query.get("timeformat") == "unixtime"
        stamp = (lambda t: int(t.timestamp())) if unix else (lambda t: t.strftime("%Y-%m-%dT%H:%M"))
        days = number("forecast_days", 7)
        if "forecast_hours" in query or "past_hours" in query:
            start = floor_hour(NOW) - number("past_hours") * HOUR
            count = number("past_hours") + number("forecast_hours", days * 24)
        else:
            start = TODAY - number("past_days") * DAY
            count = 24 * (number("past_days") + days)
        times = [start + i * HOUR for i in range(count)]
        answer = {"latitude": lat, "longitude": lon, "elevation": elevation, "utc_offset_seconds": 0 if query.get("timezone") == "GMT" else 3600,
                  "timezone": query.get("timezone") if query.get("timezone") == "GMT" else "Europe/Berlin"}
        if query.get("hourly"):
            models = [m for m in query.get("models", "").split(",") if m]
            answer["hourly"] = {"time": [stamp(t) for t in times], **self._series(times, elevation, query["hourly"].split(","), models, TODAY + 5 * DAY)}
        if query.get("current"):
            answer["current"] = self._current(query["current"].split(","), elevation)
        if query.get("minutely_15"):
            answer["minutely_15"] = self._quarters(query["minutely_15"].split(","), elevation, number("past_minutely_15"), number("forecast_minutely_15", 96))
        if query.get("daily"):
            answer["daily"] = self._daily(query["daily"].split(","), elevation, days)
        return answer

    def _current(self, names, elevation):
        t = NOW.replace(minute=NOW.minute // 15 * 15)
        values = self.hour_values(floor_hour(t), elevation)
        temp = round(temperature(t, elevation), 1)
        values.update(temperature_2m=temp, apparent_temperature=round(temp - 2.5, 1), rain=0.0, showers=0.0)
        values.update({k: v for k, v in self.current.items()})
        return {"time": t.strftime("%Y-%m-%dT%H:%M"), "interval": 900, **{name: values[name] for name in names}}

    def _quarters(self, names, elevation, past, ahead):
        first = NOW.replace(minute=NOW.minute // 15 * 15) - past * timedelta(minutes=15)
        times = [first + i * timedelta(minutes=15) for i in range(past + ahead)]
        rows = []
        for t in times:
            hour_end = floor_hour(t - timedelta(minutes=1)) + HOUR
            whole = self.hour_values(hour_end, elevation)
            rows.append({"temperature_2m": round(temperature(t, elevation), 1), "precipitation": round(whole["precipitation"] / 4, 2), "weather_code": whole["weather_code"]})
        return {"time": [t.strftime("%Y-%m-%dT%H:%M") for t in times], **{name: [row[name] for row in rows] for name in names}}

    def _daily(self, names, elevation, days):
        dates = [TODAY + i * DAY for i in range(days)]
        temps = [[round(temperature(d + h * HOUR, elevation), 1) for h in range(24)] for d in dates]
        known = {
            "sunrise": [f"{d:%Y-%m-%d}T{SUNRISE}" for d in dates],
            "sunset": [f"{d:%Y-%m-%d}T{SUNSET}" for d in dates],
            "temperature_2m_max": [max(t) for t in temps],
            "temperature_2m_min": [min(t) for t in temps],
        }
        return {"time": [f"{d:%Y-%m-%d}" for d in dates], **{name: known[name] for name in names}}

    def air_value(self, name, t):
        base = {"european_aqi": 32, "pm2_5": 8, "pm10": 14, "ozone": 52, "nitrogen_dioxide": 11}
        return base[name] if name in base else self.pollen.get(name.replace("_pollen", ""), {}).get(day_of(t), 0)

    def air_quality(self, query):
        lats = query["latitude"].split(",")
        if "forecast_days" in query:
            times = [TODAY + i * HOUR for i in range(24 * int(query["forecast_days"]))]
        else:
            past = int(query.get("past_hours", 0))
            times = [floor_hour(NOW) + (i - past) * HOUR for i in range(past + int(query["forecast_hours"]))]
        unix = query.get("timeformat") == "unixtime"
        answer = [{
            "latitude": float(lat), "longitude": float(lon), "utc_offset_seconds": 0 if query.get("timezone") == "GMT" else 3600, "timezone": "Europe/Berlin",
            "hourly": {"time": [int(t.timestamp()) if unix else f"{t:%Y-%m-%dT%H:%M}" for t in times],
                       **{name: [self.air_value(name, t) for t in times] for name in query["hourly"].split(",")}},
        } for lat, lon in zip(lats, query["longitude"].split(","))]
        return answer if len(answer) > 1 else answer[0]

    def elevations(self, query):
        lats = query["latitude"].split(",")
        # Fünf Punkte um einen Berg: nach Süden abfallend. Ein Punkt: Höhe von Kempten.
        return {"elevation": [2940, 3040, 2840, 2950, 2930] if len(lats) == 5 else [674] * len(lats)}

    PLACES = [
        ("Kempten", 47.7267, 10.3139, 674, "PPLA3", "DE", "Deutschland", "Bayern", "Schwaben", 68907),
        ("Kempten", 49.9667, 7.9500, 90, "PPL", "DE", "Deutschland", "Rheinland-Pfalz", "", 900),
        ("Hamburg", 53.5507, 9.9930, 6, "PPLA", "DE", "Deutschland", "Hamburg", "", 1845229),
        ("Berlin", 52.5244, 13.4105, 43, "PPLC", "DE", "Deutschland", "Berlin", "", 3426354),
        ("Matterhorn", 45.9765, 7.6586, 4478, "MT", "CH", "Schweiz", "Wallis", "Visp", 0),
        ("Zugspitze", 47.4211, 10.9853, 2962, "MT", "DE", "Deutschland", "Bayern", "Oberbayern", 0),
        ("Nebelhorn", 47.4219, 10.3444, 2224, "MT", "DE", "Deutschland", "Bayern", "Schwaben", 0),
        ("Innsbruck", 47.2627, 11.3945, 574, "PPLA", "AT", "Österreich", "Tirol", "Innsbruck Stadt", 132493),
    ]

    def search(self, query):
        wanted = unquote(query["name"]).lower()
        keys = ("name", "latitude", "longitude", "elevation", "feature_code", "country_code", "country", "admin1", "admin2", "population")
        return {"results": [{"id": i, **dict(zip(keys, row))} for i, row in enumerate(self.PLACES) if row[0].lower().startswith(wanted)]}

    # --- Deutscher Wetterdienst über Bright Sky --------------------------------------------------------------------

    STATION = {"id": 4711, "dwd_station_id": "02559", "observation_type": "current", "lat": 47.7233, "lon": 10.3348, "height": 705.2, "station_name": "KEMPTEN"}

    def measured(self, query):
        if abs(float(query["lat"]) - 47.72) > 0.3 or abs(float(query["lon"]) - 10.33) > 0.4:
            return 404, {"title": "Not Found"}
        source = {**self.STATION, "first_record": "2026-11-01T00:00:00+00:00", "last_record": f"{floor_hour(NOW).astimezone(timezone.utc).isoformat()}"}
        return 200, {"sources": [source], "weather": {
            "source_id": source["id"], "timestamp": (NOW - timedelta(minutes=10)).isoformat(), "temperature": round(8.1 - (self.station_error or 0), 1), "relative_humidity": 80, "wind_speed_10": 10.4,
            "wind_gust_speed_10": 19.8, "wind_direction_10": 230, "precipitation_10": 0.0, "precipitation_60": 0.0, "condition": "dry", "fallback_source_ids": {},
        }}

    def _radar_times(self):
        run = NOW - timedelta(minutes=5)
        return run, [run + timedelta(minutes=5 * i) for i in range(-12, 25)]

    def _is_raining(self, t):
        return bool(self.radar_rain) and self.radar_rain[0] < t <= self.radar_rain[1]

    def radar(self, query):
        run, times = self._radar_times()
        plain = query["format"] == "plain"
        frame = lambda t: {"timestamp": t.isoformat(), "source": f"DE1200_RV::{run.isoformat()}"}
        if plain:
            # Rohwert 10 heißt 0,1 mm in fünf Minuten, also 1,2 mm/h
            return {"latlon_position": {"x": 1.0, "y": 1.0}, "radar": [{**frame(t), "precipitation_5": [[10 if self._is_raining(t) else 0] * 3] * 3} for t in times]}
        box = tuple(int(edge) for edge in query.get("bbox", "0,0,1199,1099").split(","))
        return {"radar": [{**frame(t), "precipitation_5": radar_picture(self._is_raining(t), box)} for t in times]}

    def dwd_rows(self, query):
        """MOSMIX-Zeilen für die Ersatzvorhersage oder Stundenmeldungen einer Station."""
        start, end = datetime.fromisoformat(query["date"].replace("Z", "+00:00")), datetime.fromisoformat(query["last_date"].replace("Z", "+00:00"))
        if start.tzinfo is None:
            start, end = start.replace(tzinfo=CET), end.replace(tzinfo=CET)
        rows, t = [], start.astimezone(CET)
        while t <= end:
            v = self.hour_values(t, 705)
            rows.append({"timestamp": t.isoformat(), "source_id": 4711, "temperature": v["temperature_2m"], "relative_humidity": 78, "dew_point": v["temperature_2m"] - 3.5,
                         "precipitation": v["precipitation"], "precipitation_probability": v["precipitation_probability"], "cloud_cover": v["cloud_cover"], "wind_speed": 12,
                         "wind_direction": 225, "wind_gust_speed": v["wind_gusts_10m"], "pressure_msl": v["pressure_msl"], "visibility": 24000,
                         "sunshine": v["sunshine_duration"] / 60, "condition": "rain" if v["precipitation"] else "dry", "icon": "cloudy"})
            t += HOUR
        return {"weather": rows, "sources": self.dwd_sources({})["sources"]}

    def dwd_sources(self, _query):
        last = (NOW + 9 * DAY).isoformat()
        return {"sources": [{**self.STATION, "last_record": floor_hour(NOW).isoformat()}, {**self.STATION, "id": 4712, "observation_type": "forecast", "last_record": last}]}

    # --- Lawinen und Schnee ----------------------------------------------------------------------------------------

    @staticmethod
    def bulletin(bulletin_id, region_id):
        utc = lambda t: t.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        ratings = [{"mainValue": "considerable", "elevation": {"lowerBound": "2000"}}, {"mainValue": "moderate", "elevation": {"upperBound": "2000"}}]
        return {
            "bulletinID": bulletin_id, "regions": [{"regionID": region_id, "name": region_id}], "publicationTime": utc(NOW - 4 * HOUR),
            "validTime": {"startTime": utc(NOW - 3 * HOUR), "endTime": utc(NOW + 21 * HOUR)},
            "dangerRatings": [{**rating, "validTimePeriod": period} for period in ("earlier", "later") for rating in ratings],
            "avalancheProblems": [{"problemType": "wind_slab", "aspects": ["N", "NE", "NW"], "elevation": {"lowerBound": "2000"}, "avalancheSize": 2,
                                   "frequency": "some", "snowpackStability": "poor", "comment": "Frischer Triebschnee in Kammlagen."}],
            "tendency": [{"tendencyType": "steady"}],
            "avalancheActivity": {"highlights": "Vorsicht in steilen Triebschneehängen über 2000 m.", "comment": "Einzelne Lawinen sind auslösbar."},
            "snowpackStructure": {"comment": "Triebschnee liegt auf kantigen Altschneeschichten."},
        }

    def swiss_bulletin(self):
        area = [[[5.8, 45.7], [10.6, 45.7], [10.6, 47.9], [5.8, 47.9], [5.8, 45.7]]]
        return {"type": "FeatureCollection", "features": [{"type": "Feature", "geometry": {"type": "Polygon", "coordinates": area}, "properties": self.bulletin("CH-DAVOS", "CH-7111")}]}

    def micro_regions(self, url):
        # Ein Rechteck je Region reicht: Geprüft wird die Zuordnung Ort, Region, Bericht
        boxes = {"AT-07": ("AT-07-14", 10.9, 46.8, 11.6, 47.35), "DE-BY": ("DE-BY-10", 9.8, 47.35, 11.2, 47.8)}
        key = url.split("/micro-regions/")[1].split("_micro-regions")[0]
        features = []
        if key in boxes:
            region, w, s, e, n = boxes[key]
            features = [{"type": "Feature", "properties": {"id": region}, "geometry": {"type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]]}}]
        return {"type": "FeatureCollection", "features": features}

    def snow_stations(self):
        rows = [("LWD_SELLRAIN", "Kühtai / Sellrain", "LWD Tirol", 11.12, 47.12, 2350, 122, 16, -3.5), ("LWD_PLATT", "Zugspitzplatt", "LWD Bayern", 10.99, 47.41, 2600, 95, 10, -4.5)]
        return {"type": "FeatureCollection", "features": [{
            "type": "Feature", "id": key, "geometry": {"type": "Point", "coordinates": [lon, lat, z]},
            "properties": {"name": name, "operator": operator, "date": (NOW - timedelta(minutes=30)).isoformat(), "HS": depth, "HSD24": fresh, "HSD72": 2 * fresh, "LT": temp},
        } for key, name, operator, lon, lat, z, depth, fresh, temp in rows]}

    def rain_forecast(self, query):
        """Vorhersage im 1-km-Raster: überall dieselben Stundenmengen wie bei Open-Meteo, ebenso am Ende der Stunde gestempelt."""
        south, west, north, east = (float(v) for v in query["bbox"].split(","))
        rows = [r for r in range(945) if south <= 43.002 + r * 0.009 <= north]
        cols = [c for c in range(1300) if west <= 5.0317 + c * 0.0135 <= east]
        start, end = (datetime.fromisoformat(query[key]).replace(tzinfo=timezone.utc) for key in ("start", "end"))
        times = [start + i * HOUR for i in range(round((end - start) / HOUR) + 1)]
        amounts = tuple(round(self.hour_values(t.astimezone(CET), 700)["precipitation"] * 100) for t in times)
        return rain_file(rows[0], len(rows), cols[0], len(cols), start.strftime("%Y-%m-%d %H:%M:%S"), amounts)

    def rain_image(self, url):
        """Eine Stunde aus ICON-D2 oder ICON-EU mit denselben Mengen; nicht vorhandene Läufe meldet der Dienst als Text."""
        subsets = dict(re.fullmatch(r"(\w+)\((.*)\)", part).groups() for part in parse_qs(urlsplit(url).query)["subset"])
        end, run = (datetime.fromisoformat(subsets[key].strip('"').replace("Z", "+00:00")) for key in ("time", "REFERENCE_TIME"))
        if not timedelta(0) < end - run <= timedelta(hours=48) or run > NOW - timedelta(hours=2):
            return b"<ows:ExceptionReport/>", "application/xml"
        south, north = (float(v) for v in subsets["Lat"].split(","))
        west, east = (float(v) for v in subsets["Long"].split(","))
        amount = self.hour_values(end.astimezone(CET), 700)["precipitation"]
        if "Probabilities" in subsets.get("ENSEMBLE_PRODUCT", ""):
            amount = self.rain_chance if amount >= 0.1 else 0
        return rain_tiff(south, west, north, east, amount), "image/tiff"

    def rain_map(self, path):
        """Regenkarte: je halbe Stunde ein Bild mit der Rate ihrer Stunde, überall dieselbe."""
        runs = {}
        # Um 13:20 Uhr sind der Lauf von 12 Uhr (ICON-D2-RUC) und der von 10 Uhr (ICON-D2) fertig
        for model, start, hours in (("ruc", 12, 27), ("d2", 10, 48)):
            run = NOW.replace(hour=start, minute=0)
            rates = [self.hour_values(run + (step // 2 + 1) * HOUR, 700)["precipitation"] for step in range(2 * hours)]
            runs[model] = (run.astimezone(timezone.utc), [tuple(rates[i:i + 12]) for i in range(0, len(rates), 12)])
        if path == "latest.json":
            models = {model: {"run": f"{run:%Y-%m-%dT%H:%MZ}", "steps": sum(map(len, blocks)), "blocks": [("1" if any(block) else "0") * 100 for block in blocks]}
                      for model, (run, blocks) in runs.items()}
            return 200, {"format": 2, "grid": {"lat0": 43.2, "lon0": -3.8, "latStep": 0.02, "lonStep": 0.03, "rows": 740, "cols": 800},
                         "tile": 80, "stepMinutes": 30, "rateMinutes": 15, "blockSteps": 12, "models": models, "values": self.value_runs()}, "application/json"
        if path.startswith("values-"):
            return self.value_tile(path)
        if path.startswith("air/"):
            return 200, self.air_file(is_overview=not path.startswith("air/0/")), "application/octet-stream"
        model, stamp, block, row = re.fullmatch(r"(\w+)-(\d{10})/(\d)-(\d)-\d\.bin", path).groups()
        run, blocks = runs[model]
        if stamp != f"{run:%Y%m%d%H}":
            return 404, {}, "application/json"
        return 200, rain_tile(blocks[int(block)], 20 if row == "9" else 80), "application/octet-stream"

    def air_file(self, is_overview):
        """Luft und Pollen (services/rain-map/air.py), in jeder Zelle dieselben Werte wie bei Open-Meteo."""
        run = NOW.astimezone(timezone.utc).replace(hour=0, minute=0)
        times = [run + (i - 3) * HOUR for i in range(100)]
        names = [f"{name}_pollen" for name in ("alder", "birch", "grass", "mugwort", "ragweed")]
        names = names if is_overview else ["european_aqi", "pm2_5", "pm10", "ozone", "nitrogen_dioxide", *names]
        body = b""
        for name in names:
            series = [self.air_value(name, t.astimezone(CET)) for t in times]
            steps = [(b - a) % 65536 for a, b in zip([0, *series], series)]
            body += bytes(s & 255 for s in steps) * 100 + bytes(s >> 8 for s in steps) * 100
        hour = int(run.timestamp()) // 3600
        return struct.pack("<BBHII", 1, len(names), len(times), hour - 3, hour) + zlib.compress(body)

    def value_runs(self):
        """Verzeichnis der Kartenwerte; in jedem Ausschnitt gibt es überall Werte."""
        models = {}
        for model, (start, hours, (south, north, west, east), steps) in MAP_VALUES.items():
            levels = []
            for step in steps:
                row0, col0 = math.ceil(south / step), math.ceil(west / step / 1.5)
                rows, cols = math.floor(north / step) - row0 + 1, math.floor(east / step / 1.5) - col0 + 1
                levels.append({"step": step, "row0": row0, "col0": col0, "rows": rows, "cols": cols, "tiles": "1" * (-(-rows // 24) * -(-cols // 24))})
            run = NOW.replace(hour=start, minute=0).astimezone(timezone.utc)
            models[model] = {"run": f"{run:%Y-%m-%dT%H:%MZ}", "hours": hours, "levels": levels}
        return {"format": 1, "tile": 24, "blockHours": 12, "lonFactor": 1.5, "models": models}

    def value_tile(self, path):
        """Ein Feld der Kartenwerte mit überall denselben Werten, für 700 m Höhe wie das Punktgitter."""
        model, stamp, group, block = re.fullmatch(r"values-(\w+)-(\d{10})/[\d.]+/(\w+)-(\d)-\d+-\d+\.bin", path).groups()
        start, hours, *_ = MAP_VALUES[model]
        run, first = NOW.replace(hour=start, minute=0), 12 * int(block)
        if stamp != f"{run.astimezone(timezone.utc):%Y%m%d%H}" or first >= hours:
            return 404, {}, "application/json"
        rows = [self.hour_values(run + hour * HOUR, 700) for hour in range(first, min(first + 12, hours) + 1)]
        return 200, value_file(group, tuple(tuple(row[name] for name in VALUE_GROUPS[group]) for row in rows)), "application/octet-stream"

    # --- Verteiler -------------------------------------------------------------------------------------------------

    def answer(self, url):
        """Antwort zu einer Adresse als (Status, Inhalt, Medientyp)."""
        parts = urlsplit(url)
        host, path = parts.netloc, parts.path
        query = {k: v[0] for k, v in parse_qs(parts.query, keep_blank_values=True).items()}
        if host in self.down:
            return 503, {"error": "nicht erreichbar"}, "application/json"

        # Wie in Wirklichkeit antwortet jeder Warndienst nur für sein eigenes Land
        if path in ("/alerts", "/wsapp/api/getWarningsForCoords") and in_austria(float(query["lat"]), float(query["lon"])) != (host == "warnungen.zamg.at"):
            return 404, {"title": "Not Found"}, "application/json"

        data = None
        if host == "api.open-meteo.com":
            data = {"/v1/forecast": self.forecast, "/v1/elevation": self.elevations}[path](query)
        elif host == "previous-runs-api.open-meteo.com":
            data = self.previous_runs(query)
        elif host == "api.met.no":
            data = self.norway(query)
        elif host == "mesonet.agron.iastate.edu":
            return 200, b"station,valid,tmpc\n", "text/plain"
        elif host == "air-quality-api.open-meteo.com":
            data = self.air_quality(query)
        elif host == "geocoding-api.open-meteo.com":
            data = self.search(query)
        elif host == "api.bigdatacloud.net":
            data = {"locality": "Durach", "city": "Durach", "principalSubdivision": "Bayern", "countryName": "Deutschland", "countryCode": "DE"}
        elif host == "api.brightsky.dev":
            if path == "/current_weather":
                status, data = self.measured(query)
                return status, data, "application/json"
            data = {"/alerts": lambda q: {"alerts": self.alerts, "location": {"name": "Stadt Kempten", "state": "Bayern"}}, "/radar": self.radar,
                    "/weather": self.dwd_history if "dwd_station_id" in query else self.dwd_rows, "/sources": self.dwd_sources}[path](query)
        elif host == "warnungen.zamg.at":
            data = {"type": "Feature", "properties": {"location": {}, "warnings": []}}
        elif host == "dataset.api.hub.geosphere.at":
            if path.endswith("/nwp-v2-1h-1km"):
                return 200, self.rain_forecast(query), "application/x-netcdf"
            data = {"stations": []} if path.endswith("/metadata") else {"timestamps": [], "features": []}
        elif host == RAIN_MAP:
            return self.rain_map(path.removeprefix("/regenkarte/"))
        elif host == "maps.dwd.de":
            return (200, *self.rain_image(url))
        elif host == "data.geo.admin.ch":
            data = {"type": "FeatureCollection", "features": []}
        elif host in ("api.weather.gov", "api.weather.gc.ca"):
            data = {"type": "FeatureCollection", "features": []}
        elif host == "api01.nve.no":
            data = []
        elif host == "aws.slf.ch":
            data = self.swiss_bulletin()
        elif host == "regions.avalanches.org":
            data = self.micro_regions(url)
        elif host == "static.avalanche.report" and path.endswith("stations.geojson"):
            data = self.snow_stations()
        elif host in ("avalanche.report", "static.avalanche.report", "bollettini.aineva.it") or host.endswith(".lawinen-warnung.eu"):
            data = {"bulletins": [self.bulletin("AT-07-SELLRAIN", "AT-07-14"), self.bulletin("DE-BY-ALL", "DE-BY-10")]}
        elif host == "tiles.openfreemap.org":
            if path != "/planet":
                # Echte Kachel aus Vals in Tirol (© OpenStreetMap-Mitwirkende, ODbL); die gröberen Stufen bleiben leer
                return 200, MAP_TILE.read_bytes() if "/14/" in path else b"", "application/x-protobuf"
            data = {"tilejson": "3.0.0", "tiles": ["https://tiles.openfreemap.org/planet/20261118_001001_pt/{z}/{x}/{y}.pbf"], "minzoom": 0, "maxzoom": 14}
        elif host == "elevation-tiles-prod.s3.amazonaws.com":
            return 200, terrain_tile(), "image/png"
        if data is None:
            raise UnknownRequest(url)
        return 200, data, "application/json"

    def handle(self, route):
        url = route.request.url
        self.requests.append(url)
        if self.offline:
            return route.abort("internetdisconnected")
        headers = {"Access-Control-Allow-Origin": "*", "Date": NOW.astimezone(timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")}
        try:
            status, data, kind = self.answer(url)
        except (UnknownRequest, KeyError, ValueError, AttributeError) as err:
            self.unknown.append(f"{url[:200]} ({type(err).__name__}: {str(err)[:80]})")
            return route.fulfill(status=400, headers=headers, content_type="application/json", body=json.dumps({"error": True, "reason": str(err)[:200]}))
        body = data if isinstance(data, bytes) else json.dumps(data)
        return route.fulfill(status=status, headers=headers, content_type=kind, body=body)

    def install(self, context):
        context.route(re.compile(r"^https?://(?!(?:127\.0\.0\.1|localhost)(?::|/|$))"), self.handle)


@lru_cache(maxsize=32)
def radar_picture(is_raining, box):
    """Ausschnitt (oben, links, unten, rechts) des Radarbilds: trocken oder mit einem Regengebiet von 60 km um Kempten."""
    top, left, bottom, right = box
    col, row = 569, 986
    empty = bytes(2 * (right - left + 1))
    wet = b"".join(bytes([10 if is_raining and abs(x - col) <= 30 else 0, 0]) for x in range(left, right + 1))
    raw = b"".join(wet if abs(y - row) <= 30 else empty for y in range(top, bottom + 1))
    return base64.b64encode(zlib.compress(raw)).decode()


@lru_cache(maxsize=64)
def rain_tiff(south, west, north, east, amount):
    """GeoTIFF mit überall derselben Menge, aufgebaut wie beim Geodienst des DWD."""
    step, size = 0.05, 64
    width, height = (int((to - start) / step) + 3 for start, to in ((west, east), (south, north)))
    tiles = -(-width // size) * -(-height // size)
    packed = zlib.compress(struct.pack(">d", amount) * size * size)
    transform = struct.pack(">16d", step, 0, 0, west - step, 0, -step, 0, north + step, *([0] * 7), 1)
    fields = [(256, 3, width), (257, 3, height), (258, 3, 64), (259, 3, 32946), (277, 3, 1), (322, 3, size), (323, 3, size), (324, 4, None), (325, 4, None), (339, 3, 3), (34264, 12, None)]
    extra = 8 + 2 + 12 * len(fields) + 4
    at = extra + len(transform) + 8 * tiles
    lists = {324: struct.pack(f">{tiles}I", *[at] * tiles), 325: struct.pack(f">{tiles}I", *[len(packed)] * tiles)}
    out = b"MM" + struct.pack(">HIH", 42, 8, len(fields))
    for tag, kind, value in fields:
        if tag == 34264:
            out += struct.pack(">HHII", tag, kind, 16, extra)
        elif tag in lists:
            place = extra + len(transform) + (4 * tiles if tag == 325 else 0)
            out += struct.pack(">HHI", tag, kind, tiles) + (lists[tag] if tiles == 1 else struct.pack(">I", place))
        else:
            out += struct.pack(">HHIHH", tag, kind, 1, value, 0)
    return out + bytes(4) + transform + lists[324] + lists[325] + packed


@lru_cache(maxsize=64)
def rain_tile(rates, rows):
    """Ein Feld der Regenkarte (services/rain-map/rainpack.py) mit überall derselben Rate je Bild."""
    return zlib.compress(b"".join(bytes([round(math.log2(rate / 0.1) * 4) + 1 if rate else 0]) * (80 * rows) for rate in rates))


@lru_cache(maxsize=64)
def value_file(group, hours):
    """Ein Feld der Kartenwerte (services/rain-map/valuepack.py); `hours`: je Stunde die Werte der Gruppe."""
    cells = 24 * 24
    out = struct.pack("<h", 700) + bytes(2 * (cells - 1)) if group == "surface" else b""
    for values, (name, step) in zip(zip(*hours), VALUE_GROUPS[group].items()):
        numbers = [round(value / step) for value in values]
        while max(numbers) - min(numbers) >= 255:
            step *= 2
            numbers = [round(value / step) for value in values]
        codes = [number - min(numbers) for number in numbers]
        out += struct.pack("<ff", min(numbers) * step, step)
        if name in VALUES_AS_DIFFERENCE:
            # Überall gleich: Nur der erste Punkt jeder Stunde unterscheidet sich, und zwar von der Stunde davor
            out += b"".join(bytes([(code - before) % 256]) + bytes(cells - 1) for before, code in zip([0, *codes], codes))
        else:
            out += b"".join(bytes([code]) * cells for code in codes)
    return zlib.compress(out)


@lru_cache(maxsize=8)
def rain_file(row, rows, col, cols, start, amounts):
    """Kleinste Datei im Format NetCDF-4 (HDF5), wie sie GeoSphere Austria für das 1-km-Raster liefert; Mengen in 0,01 mm."""
    out = bytearray(48)

    def put(data):
        out.extend(data)
        return len(out) - len(data)

    def message(kind, data):
        return struct.pack("<BHB", kind, len(data), 0) + data

    def header(*messages):
        body = b"".join(messages)
        return put(b"OHDR" + struct.pack("<BBI", 2, 2, len(body)) + body + bytes(4))

    def attribute(name, kind, value):
        return message(12, struct.pack("<BBHHHB", 3, 0, len(name) + 1, 8, 4, 0) + name + b"\0" + struct.pack("<BBBBI", 0x10 | kind, 0, 0, 0, len(value)) + bytes((2, 0, 0, 0)) + value)

    def variable(kind, size, shape, layout, *more):
        space = struct.pack("<BBBB", 2, len(shape), 0, 1) + struct.pack(f"<{len(shape)}Q", *shape)
        return header(message(1, space), message(3, struct.pack("<BBBBI", 0x10 | kind, 0, 0, 0, size)), message(8, layout), *more)

    def series(kind, code, values, *more):
        data = struct.pack(f"<{len(values)}{code}", *values)
        return variable(kind, 8, (len(values),), struct.pack("<BBQQ", 3, 1, put(data), len(data)), *more)

    # Die Mengen als ein gepackter Block mit seinem Verzeichnis
    packer = zlib.compressobj(1)
    packed = b"".join(packer.compress(struct.pack("<h", value) * (rows * cols)) for value in amounts) + packer.flush()
    shape = (len(amounts), rows, cols)
    tree = put(b"TREE" + struct.pack("<BBHQQ", 1, 0, 1, 2 ** 64 - 1, 2 ** 64 - 1) + struct.pack("<II4QQ", len(packed), 0, 0, 0, 0, 0, put(packed)) + bytes(40))
    links = {
        b"tp": variable(0, 2, shape, struct.pack("<BBBQ4I", 3, 2, 4, tree, *shape, 2), message(11, struct.pack("<BBHHHI", 2, 1, 1, 0, 1, 1)), attribute(b"scale_factor", 1, struct.pack("<d", 0.01))),
        b"lat": series(1, "d", [43.002 + (row + i) * 0.009 for i in range(rows)]),
        b"lon": series(1, "d", [5.0317 + (col + i) * 0.0135 for i in range(cols)]),
        b"time": series(0, "q", range(len(amounts)), attribute(b"units", 3, f"hours since {start}".encode())),
    }
    root = header(*(message(6, struct.pack("<BBB", 1, 0, len(name)) + name + struct.pack("<Q", at)) for name, at in links.items()))
    out[:48] = b"\x89HDF\r\n\x1a\n" + struct.pack("<BBBBQQQQI", 2, 8, 8, 0, 0, 2 ** 64 - 1, len(out), root, 0)
    return bytes(out)
