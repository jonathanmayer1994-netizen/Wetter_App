import http.server
import json
import re
import threading
from datetime import datetime, timedelta


def start_test_http_server():
    class QuietHandler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def end_headers(self):
            self.send_header('Cache-Control', 'no-cache')
            super().end_headers()

        def copyfile(self, source, outputfile):
            try:
                super().copyfile(source, outputfile)
            except (BrokenPipeError, ConnectionResetError):
                pass

    class TestHTTPServer(http.server.ThreadingHTTPServer):
        request_queue_size = 128
        allow_reuse_address = True
        daemon_threads = True

        def handle_error(self, request, client_address):
            pass

    httpd = TestHTTPServer(('127.0.0.1', 0), QuietHandler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def build_weather_mock_payloads(url: str = ""):
    now = datetime.now()
    midnight = datetime(now.year, now.month, now.day, 0, 0, 0)
    past_start = midnight - timedelta(hours=12)
    hourly_times = [(past_start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00") for i in range(12 + 240)]
    total_h = len(hourly_times)
    hourly_temp = [round(4.0 + 4.0 * ((i % 24) / 24.0), 1) for i in range(total_h)]
    hourly_precip = [0.2 if (i % 24) in (14, 15) else 0.0 for i in range(total_h)]
    hourly_pressure = [1015.0 - (1.2 if i >= 12 else 0.0) for i in range(total_h)]

    m15_start = now.replace(minute=(now.minute // 15) * 15, second=0, microsecond=0) - timedelta(hours=1)
    m15_times = [(m15_start + timedelta(minutes=15 * i)).strftime("%Y-%m-%dT%H:%M") for i in range(28)]
    m15_temp = [round(1.5 + 0.2 * i, 2) for i in range(28)]
    m15_precip = [0.3 if 4 <= i <= 6 else 0.0 for i in range(28)]
    daily_times = [(midnight + timedelta(days=d)).strftime("%Y-%m-%d") for d in range(10)]

    if "models=" in url:
        mm_times = [(midnight + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00") for i in range(240)]
        return {
            "latitude": 47.421,
            "longitude": 10.986,
            "elevation": 820,
            "utc_offset_seconds": 3600,
            "timezone": "Europe/Berlin",
            "hourly": {
                "time": mm_times,
                "temperature_2m_icon_eu": [(2.0 + 0.02 * i) if i < 120 else None for i in range(240)],
                "precipitation_icon_eu": [0.1 if i < 120 else None for i in range(240)],
                "wind_speed_10m_icon_eu": [14.0 if i < 120 else None for i in range(240)],
                "temperature_2m_ecmwf_ifs025": [2.5 + 0.03 * i for i in range(240)],
                "precipitation_ecmwf_ifs025": [0.2 if i % 12 == 0 else 0.0 for i in range(240)],
                "wind_speed_10m_ecmwf_ifs025": [16.0 for _ in range(240)],
                "temperature_2m_gfs_seamless": [3.0 + 0.025 * i for i in range(240)],
                "precipitation_gfs_seamless": [0.0 for _ in range(240)],
                "wind_speed_10m_gfs_seamless": [15.0 for _ in range(240)],
            },
        }

    return {
        "latitude": 47.421,
        "longitude": 10.986,
        "elevation": 820,
        "utc_offset_seconds": 3600,
        "timezone": "Europe/Berlin",
        "current": {
            "time": now.strftime("%Y-%m-%dT%H:%M"),
            "temperature_2m": 6.0,
            "relative_humidity_2m": 78,
            "apparent_temperature": 3.5,
            "is_day": 1,
            "precipitation": 0.0,
            "rain": 0.0,
            "showers": 0.0,
            "snowfall": 0.0,
            "weather_code": 2,
            "cloud_cover": 40,
            "pressure_msl": 1014.2,
            "surface_pressure": 920.0,
            "wind_speed_10m": 12,
            "wind_direction_10m": 225,
            "wind_gusts_10m": 24,
            "uv_index": 2.0,
        },
        "hourly": {
            "time": hourly_times,
            "temperature_2m": hourly_temp,
            "relative_humidity_2m": [78] * total_h,
            "dew_point_2m": [2.0] * total_h,
            "apparent_temperature": [4.0] * total_h,
            "is_day": [1 if 7 <= (i % 24) <= 18 else 0 for i in range(total_h)],
            "precipitation_probability": [20] * total_h,
            "precipitation": hourly_precip,
            "weather_code": [2] * total_h,
            "pressure_msl": hourly_pressure,
            "surface_pressure": [920.0] * total_h,
            "visibility": [18000] * total_h,
            "wind_speed_10m": [12] * total_h,
            "wind_direction_10m": [225] * total_h,
            "wind_gusts_10m": [24] * total_h,
            "uv_index": [2.0 if 10 <= (i % 24) <= 15 else 0.0 for i in range(total_h)],
            "cloud_cover": [40] * total_h,
            "cape": [25] * total_h,
            "snowfall": [0.0] * total_h,
            "snow_depth": [0.25] * total_h,
            "freezing_level_height": [2200] * total_h,
            "shortwave_radiation": [260] * total_h,
            "global_tilted_irradiance": [290] * total_h,
            "sunshine_duration": [2100] * total_h,
            "geopotential_height_850hPa": [1500] * total_h,
            "geopotential_height_700hPa": [3050] * total_h,
            "geopotential_height_500hPa": [5600] * total_h,
            "temperature_850hPa": [1.0] * total_h,
            "temperature_700hPa": [-8.0] * total_h,
            "temperature_500hPa": [-24.0] * total_h,
            "wind_speed_850hPa": [28] * total_h,
            "wind_speed_700hPa": [42] * total_h,
            "relative_humidity_850hPa": [72] * total_h,
            "relative_humidity_700hPa": [65] * total_h,
        },
        "minutely_15": {
            "time": m15_times,
            "temperature_2m": m15_temp,
            "precipitation": m15_precip,
            "weather_code": [61 if p > 0.2 else 2 for p in m15_precip],
            "wind_speed_10m": [12] * len(m15_times),
            "wind_gusts_10m": [22] * len(m15_times),
        },
        "daily": {
            "time": daily_times,
            "weather_code": [2, 61, 1, 3, 2, 0, 2, 61, 1, 2],
            "temperature_2m_max": [8.0, 6.0, 9.0, 7.0, 10.0, 11.0, 8.0, 5.0, 7.0, 9.0],
            "temperature_2m_min": [1.0, 0.0, 2.0, 1.0, 3.0, 4.0, 1.0, -1.0, 0.0, 2.0],
            "apparent_temperature_max": [6.0] * 10,
            "apparent_temperature_min": [-1.0] * 10,
            "sunrise": [f"{d}T07:35" for d in daily_times],
            "sunset": [f"{d}T16:35" for d in daily_times],
            "uv_index_max": [3.0] * 10,
            "precipitation_sum": [0.4, 3.2, 0.0, 0.8, 0.0, 0.0, 0.5, 4.1, 0.2, 0.0],
            "precipitation_probability_max": [30] * 10,
            "precipitation_hours": [2] * 10,
            "snowfall_sum": [0.0] * 10,
            "sunshine_duration": [21600] * 10,
            "daylight_duration": [32400] * 10,
            "wind_speed_10m_max": [22] * 10,
            "wind_gusts_10m_max": [34] * 10,
        },
    }


def _caaml_bulletin(bulletin_id: str, region_id: str):
    now = datetime.now()
    start_iso = (now - timedelta(hours=3)).strftime("%Y-%m-%dT%H:%M:%SZ")
    end_iso = (now + timedelta(hours=21)).strftime("%Y-%m-%dT%H:%M:%SZ")
    return {
        "bulletinID": bulletin_id,
        "regions": [{"regionID": region_id, "name": region_id}],
        "validTime": {"startTime": start_iso, "endTime": end_iso},
        "dangerRatings": [
            {"mainValue": "considerable", "elevation": {"lowerBound": "2000"}, "validTimePeriod": "earlier"},
            {"mainValue": "considerable", "elevation": {"lowerBound": "2000"}, "validTimePeriod": "later"},
        ],
        "avalancheProblems": [
            {
                "problemType": "wind_slab",
                "aspects": ["N", "NE", "NW"],
                "elevation": {"lowerBound": "2000"},
                "avalancheSize": 2,
                "frequency": "some",
                "stability": "poor",
                "comment": "Frischer Triebschnee in Kammlagen.",
            }
        ],
        "tendency": [{"tendencyType": "steady"}],
        "avalancheActivity": {"highlights": "Vorsicht in steilen Triebschneehängen über 2000 m."},
        "snowpackStructure": {"comment": "Triebschnee auf kantigen Altschneeschichten."},
        "weatherForecast": {"comment": "Wechselhaft in den Hochlagen."},
    }


def install_weather_mocks(target):
    now = datetime.now()
    hourly_times = [(now + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00") for i in range(24)]

    def handle_route(route):
        url = route.request.url
        if "127.0.0.1" in url or "localhost" in url:
            route.continue_()
            return
        if "geocoding-api.open-meteo.com" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "results": [
                        {
                            "id": 2659732,
                            "name": "Matterhorn",
                            "latitude": 45.9765,
                            "longitude": 7.6586,
                            "elevation": 4478,
                            "feature_code": "MT",
                            "country": "Schweiz",
                            "admin1": "Wallis",
                            "admin2": "Visp",
                            "postcodes": ["3920"],
                            "population": 5000,
                        },
                        {
                            "id": 2867714,
                            "name": "München",
                            "latitude": 48.1371,
                            "longitude": 11.5754,
                            "elevation": 519,
                            "feature_code": "PPLA",
                            "country": "Deutschland",
                            "admin1": "Bayern",
                            "postcodes": ["80331"],
                            "population": 1480000,
                        },
                    ]
                }),
            )
            return
        if "api.open-meteo.com/v1/elevation" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({"elevation": [1513, 1850, 2240, 2610, 2875, 1980, 1513]}),
            )
            return
        if "api.open-meteo.com/v1/forecast" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps(build_weather_mock_payloads(url)),
            )
            return
        if "air-quality-api.open-meteo.com" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "hourly": {
                        "time": hourly_times,
                        "uv_index": [2.0] * 24,
                        "uv_index_clear_sky": [3.0] * 24,
                        "pm10": [10] * 24,
                        "pm2_5": [6] * 24,
                        "ozone": [68] * 24,
                        "alder_pollen": [0] * 24,
                        "birch_pollen": [5] * 24,
                        "grass_pollen": [2] * 24,
                    }
                }),
            )
            return
        if "api.brightsky.dev/alerts" in url:
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"alerts": [], "location": {"name": "Testgemeinde", "state": "Bayern"}}))
            return
        if "regions.avalanches.org/micro-regions/" in url:
            # Ein Rechteck je Region reicht: geprüft wird die Zuordnung Ort -> Region -> Bericht.
            boxes = {
                "AT-07": ("AT-07-14", 10.9, 47.0, 11.3, 47.3),
                "DE-BY": ("DE-BY-10", 9.8, 47.25, 10.7, 47.8),
            }
            key = url.split("/micro-regions/")[1].split("_micro-regions")[0]
            features = []
            if key in boxes:
                rid, w, s, e, n = boxes[key]
                features.append({
                    "type": "Feature",
                    "properties": {"id": rid},
                    "geometry": {"type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]]},
                })
            route.fulfill(status=200, content_type="application/json",
                          body=json.dumps({"type": "FeatureCollection", "features": features}))
            return
        if "aws.slf.ch/api/bulletin/caaml" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "geometry": {
                                "type": "Polygon",
                                "coordinates": [[[5.8, 45.7], [10.6, 45.7], [10.6, 47.9], [5.8, 47.9], [5.8, 45.7]]],
                            },
                            "properties": _caaml_bulletin("CH-GR-DAVOS", "CH-7111"),
                        }
                    ],
                }),
            )
            return
        if "static.avalanche.report/bulletins" in url or ".lawinen-warnung.eu/bulletins" in url or "bollettini.aineva.it/albina_files" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "bulletins": [
                        _caaml_bulletin("AT-07-SELLRAIN", "AT-07-14"),
                        _caaml_bulletin("DE-BY-ALL", "DE-BY-10"),
                    ]
                }),
            )
            return
        if "static.avalanche.report/weather_stations/stations.geojson" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "type": "FeatureCollection",
                    "features": [
                        {
                            "type": "Feature",
                            "id": "LWD_SELLRAIN",
                            "geometry": {"type": "Point", "coordinates": [11.12, 47.12, 2350]},
                            "properties": {
                                "LWD-Nummer": "701",
                                "name": "Kühtai / Sellrain",
                                "operator": "LWD Tirol",
                                "HS": 122,
                                "HSD24": 16,
                                "HSD72": 32,
                                "LT": -3.5,
                                "OFT": -6.0,
                            },
                        },
                        {
                            "type": "Feature",
                            "id": "LWD_ALLGAEU",
                            "geometry": {"type": "Point", "coordinates": [10.12, 47.34, 1980]},
                            "properties": {
                                "LWD-Nummer": "801",
                                "name": "Fellhorn / Allgäu",
                                "operator": "LWD Bayern",
                                "HS": 95,
                                "HSD24": 10,
                                "LT": -1.5,
                            },
                        },
                    ],
                }),
            )
            return
        if "nominatim.openstreetmap.org" in url:
            route.fulfill(
                status=200,
                content_type="application/json",
                body=json.dumps({
                    "address": {
                        "city": "Durach",
                        "postcode": "87471",
                        "state": "Bayern",
                        "country": "Deutschland",
                    }
                }),
            )
            return
        if url.endswith(".png") or "tile" in url:
            route.abort()
            return
        route.fulfill(status=200, content_type="application/json", body=json.dumps({}))

    target.route(re.compile(r"^https?://(?!(?:127\.0\.0\.1|localhost)(?::|/|$))"), handle_route)
