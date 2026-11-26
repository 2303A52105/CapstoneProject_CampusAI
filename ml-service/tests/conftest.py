"""Shared fixtures: synthetic hourly campus data (no database needed) and an isolated models directory."""
import sys
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from src import config  # noqa: E402

OFFSET = timedelta(minutes=config.CAMPUS_UTC_OFFSET_MINUTES + 30)  # bucket centre in campus-local time
FIXED_END = pd.Timestamp("2026-11-12 03:00")  # a Thursday 08:30-09:30 IST bucket start (UTC)


def make_energy(days: int = 10, end: pd.Timestamp = FIXED_END, seed: int = 1, night_hvac: float = 0.0, codes=("AAA", "BBB", "CCC")) -> pd.DataFrame:
    """Hourly rollups with a clear daily + weekly pattern. `night_hvac` = kW of HVAC left on while empty."""
    rng = np.random.default_rng(seed)
    scale = {"AAA": 1.0, "BBB": 2.5, "CCC": 0.6}
    rows = []
    hours = pd.date_range(end - pd.Timedelta(hours=days * 24 - 1), end, freq="h")
    for code in codes:
        for h in hours:
            local = h + OFFSET
            weekend = local.dayofweek >= 5
            busy = (not weekend) and 9 <= local.hour < 17
            occ = (40 if busy else 2) * scale[code] * (1 + rng.normal(0, 0.05))
            hvac = (14.0 if busy else night_hvac) * scale[code] * (1 + rng.normal(0, 0.05))
            light = (4.0 if busy else 0.3) * scale[code]
            power = (6 + 0.15 * occ + hvac + light) * (1 + rng.normal(0, 0.02))
            rows.append({
                "building_id": f"id-{code}", "building_code": code, "hour_start": h, "value": power, "avg_power_kw": power,
                "peak_power_kw": power * 1.1, "hvac_kwh": max(hvac, 0), "lighting_kwh": light, "solar_kwh": 0.0,
                "occupancy": max(occ, 0), "temperature": 27 + 4 * np.sin((local.hour - 9) / 24 * 2 * np.pi) + rng.normal(0, 0.3),
            })
    return pd.DataFrame(rows)


def make_water(days: int = 10, end: pd.Timestamp = FIXED_END, seed: int = 2, leak_hours=()) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rows = []
    for h in pd.date_range(end - pd.Timedelta(hours=days * 24 - 1), end, freq="h"):
        local = h + OFFSET
        base = 40 if local.hour in (6, 7, 8, 18, 19, 20, 21) else 4
        flow = base * (1 + rng.normal(0, 0.05)) + (35 if h in leak_hours else 0)
        rows.append({"building_id": "id-AAA", "building_code": "AAA", "hour_start": h, "value": flow * 60, "avg_flow_lpm": flow, "peak_flow_lpm": flow * 1.2})
    return pd.DataFrame(rows)


@pytest.fixture()
def energy():
    return make_energy()


@pytest.fixture()
def models_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "MODELS_DIR", tmp_path / "models")
    return config.MODELS_DIR


@pytest.fixture()
def buildings():
    return pd.DataFrame([
        {"building_id": f"id-{c}", "code": c, "name": f"Building {c}", "type": "academic", "op_start": "08:00", "op_end": "18:00", "has_hvac": True, "has_solar": False}
        for c in ("AAA", "BBB", "CCC")
    ])
