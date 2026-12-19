# Best Weather — E2E Test Suites (`tests/e2e/`)

Alle Playwright Browser-Tests liegen zentral in diesem Ordner (aus dem Repo-Root konsolidiert).

## Ausführung
```bash
# Smoke Suites (auch in GitHub Actions ci.yml aktiv)
PYTHONPATH=. python3 tests/e2e/run_smoke.py

# Einzelne Suite
PYTHONPATH=. python3 tests/e2e/test_notifications_suite.py

# Visual-Regression-Baselines (390×844 & 1440×900 für CSS-@layer-Umbau)
PYTHONPATH=. python3 tests/e2e/visual_baseline.py
```

## Hinweise
- Gemeinsame deterministische API-Mocks & Port-0-Testserver: [`tests/mock_weather_routes.py`](../mock_weather_routes.py).
- Gepinnte Abhängigkeiten: [`requirements.txt`](./requirements.txt).
