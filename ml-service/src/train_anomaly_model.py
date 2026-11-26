"""
Train the anomaly detectors (one per building).

Two complementary signals are stored per building:
  1. An Isolation Forest on the building's operating state
     [power, HVAC, lighting, occupancy, temperature, hour (cyclic), weekend].
     It catches *combinations* that are unusual (e.g. HVAC at full load with nobody present)
     without needing labels.
  2. A robust statistical profile: median and MAD of power per
     (campus-local hour, weekday/weekend), used for a modified z-score and for the
     "expected value" reported with every alert (plus HVAC and water medians).

Unsupervised training data contains the few abnormal events present in the
history (<1% of rows), so `contamination` is set low (3%).
"""
from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from typing import Any, Dict

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

from . import config, db as database
from .feature_engineering import add_calendar_features

FEATURES = ["power_kw", "hvac_kw", "lighting_kw", "occupancy", "temperature", "hour_sin", "hour_cos", "is_weekend"]
CONTAMINATION = 0.03
MIN_ROWS = 72


def _profile(df: pd.DataFrame, col: str) -> Dict[str, Dict[str, float]]:
    out: Dict[str, Dict[str, float]] = {}
    for (h, w), g in df.groupby(["hour", "is_weekend"]):
        v = g[col].to_numpy()
        med = float(np.median(v))
        out[f"{int(h)}:{int(w)}"] = {"median": med, "mad": float(np.median(np.abs(v - med))), "n": int(len(v))}
    for h, g in df.groupby("hour"):
        v = g[col].to_numpy()
        med = float(np.median(v))
        out[f"{int(h)}"] = {"median": med, "mad": float(np.median(np.abs(v - med))), "n": int(len(v))}
    return out


def build_frame(db=None):
    db = db if db is not None else database.get_db()
    buildings = database.load_buildings(db)
    return make_frames(database.load_energy(db, buildings), database.load_water(db, buildings))


def make_frames(energy: pd.DataFrame, water: pd.DataFrame):
    """Pure transformation of raw rollup frames into model-ready frames (separate so tests can inject data)."""
    energy = energy.rename(columns={"avg_power_kw": "power_kw", "hvac_kwh": "hvac_kw", "lighting_kwh": "lighting_kw"})
    frame = add_calendar_features(energy)
    frame["hour_sin"] = np.sin(2 * np.pi * frame["hour"] / 24)
    frame["hour_cos"] = np.cos(2 * np.pi * frame["hour"] / 24)
    wf = add_calendar_features(water) if not water.empty else water
    return frame, wf


def train_anomaly(db=None, frames=None) -> Dict[str, Any]:
    t0 = time.time()
    frame, wframe = frames if frames is not None else build_frame(db)
    if frame.empty:
        raise RuntimeError("No energy rollups found. Run `npm run seed` first.")
    models: Dict[str, Any] = {}
    skipped = []
    for code, g in frame.groupby("building_code"):
        if len(g) < MIN_ROWS:
            skipped.append(code)
            continue
        X = g[FEATURES].fillna(0.0).to_numpy()
        forest = IsolationForest(n_estimators=200, contamination=CONTAMINATION, random_state=42, n_jobs=1).fit(X)
        scores = -forest.score_samples(X)  # higher = more anomalous
        wb = wframe[wframe["building_code"] == code] if not wframe.empty else wframe
        models[code] = {
            "forest": forest,
            "score_threshold": float(np.quantile(scores, 1 - CONTAMINATION)),
            "power_profile": _profile(g, "power_kw"),
            "hvac_profile": _profile(g, "hvac_kw"),
            "water_profile": _profile(wb, "avg_flow_lpm") if len(wb) >= 24 else None,
            "n_rows": int(len(g)),
        }
    meta = {
        "trained_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "buildings": sorted(models.keys()),
        "skipped": skipped,
        "features": FEATURES,
        "contamination": CONTAMINATION,
        "rows": int(len(frame)),
        "method": "Isolation Forest per building + robust (median/MAD) hour-of-day profile",
        "data_note": config.DATA_NOTE,
        "train_seconds": round(time.time() - t0, 1),
    }
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump({"models": models, "meta": meta, "features": FEATURES}, config.MODELS_DIR / "anomaly_model.joblib")
    (config.MODELS_DIR / "anomaly_meta.json").write_text(json.dumps(meta, indent=2))
    return meta


if __name__ == "__main__":
    m = train_anomaly()
    print(f"[anomaly] trained {len(m['buildings'])} building models on {m['rows']} rows in {m['train_seconds']}s")
