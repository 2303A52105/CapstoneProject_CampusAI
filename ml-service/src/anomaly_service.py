"""Real-time anomaly scoring of building states (Isolation Forest + robust z-score)."""
from __future__ import annotations

import threading
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd

from . import config
from .feature_engineering import add_calendar_features

MIN_DEVIATION_PCT = 25.0  # ignore statistically unusual but practically tiny deviations
Z_THRESHOLD = 4.0

_cache: Dict[str, Any] = {}
_lock = threading.Lock()


class AnomalyModelNotAvailable(RuntimeError):
    pass


def load_models() -> Dict[str, Any]:
    path = config.MODELS_DIR / "anomaly_model.joblib"
    if not path.exists():
        raise AnomalyModelNotAvailable("No trained anomaly model found. Call POST /train first.")
    mtime = path.stat().st_mtime
    with _lock:
        if _cache.get("mtime") != mtime:
            _cache["art"] = joblib.load(path)
            _cache["mtime"] = mtime
        return _cache["art"]


def model_available() -> bool:
    return (config.MODELS_DIR / "anomaly_model.joblib").exists()


def _lookup(profile: Optional[Dict[str, Dict[str, float]]], hour: int, weekend: int) -> Optional[Dict[str, float]]:
    if not profile:
        return None
    p = profile.get(f"{hour}:{weekend}")
    if p and p["n"] >= 2:
        return p
    return profile.get(f"{hour}")


def score_state(state: Dict[str, Any], art: Dict[str, Any]) -> Dict[str, Any]:
    code = state["building_code"]
    bm = art["models"].get(code)
    if bm is None:
        return {"building_code": code, "is_anomaly": False, "score": 0.0, "expected_power_kw": float(state.get("power_kw", 0)),
                "deviation_pct": 0.0, "z_score": 0.0, "reasons": ["no model for this building"]}
    ts = pd.Timestamp(state.get("timestamp") or datetime.now(timezone.utc)).tz_convert("UTC").tz_localize(None).floor("h") \
        if pd.Timestamp(state.get("timestamp") or datetime.now(timezone.utc)).tzinfo else pd.Timestamp(state.get("timestamp") or datetime.utcnow()).floor("h")
    cal = add_calendar_features(pd.DataFrame({"hour_start": [ts]})).iloc[0]
    hour, weekend = int(cal["hour"]), int(cal["is_weekend"])
    power = float(state.get("power_kw") or 0.0)
    x = np.array([[power, float(state.get("hvac_kw") or 0.0), float(state.get("lighting_kw") or 0.0),
                   float(state.get("occupancy") or 0.0), float(state.get("temperature") if state.get("temperature") is not None else 0.0),
                   cal["hour_sin"], cal["hour_cos"], float(weekend)]])
    score = float(-bm["forest"].score_samples(x)[0])
    if_flag = score > bm["score_threshold"]

    prof = _lookup(bm["power_profile"], hour, weekend)
    expected = float(prof["median"]) if prof else power
    scale = max(1.4826 * (prof["mad"] if prof else 0.0), 0.05 * max(expected, 1.0), 1.0)
    z = (power - expected) / scale
    deviation = (power - expected) / max(expected, 1.0) * 100.0

    reasons: List[str] = []
    if if_flag:
        reasons.append(f"Isolation Forest score {score:.3f} above the learned threshold {bm['score_threshold']:.3f}")
    if z >= Z_THRESHOLD:
        reasons.append(f"power is {z:.1f} robust standard deviations above the {hour:02d}h {'weekend' if weekend else 'weekday'} norm")
    hvac_prof = _lookup(bm["hvac_profile"], hour, weekend)
    exp_hvac = float(hvac_prof["median"]) if hvac_prof else None
    out: Dict[str, Any] = {
        "building_code": code,
        "is_anomaly": bool((if_flag or z >= Z_THRESHOLD) and deviation >= MIN_DEVIATION_PCT),
        "score": round(score, 4),
        "expected_power_kw": round(expected, 3),
        "deviation_pct": round(min(deviation, 999.0), 1),
        "z_score": round(float(z), 2),
        "expected_hvac_kw": round(exp_hvac, 3) if exp_hvac is not None else None,
        "reasons": reasons,
    }
    wl = state.get("water_lpm")
    if wl is not None and bm.get("water_profile"):
        wp = _lookup(bm["water_profile"], hour, weekend)
        if wp:
            out["expected_water_lpm"] = round(float(wp["median"]), 3)
            out["water_deviation_pct"] = round(min((float(wl) - wp["median"]) / max(wp["median"], 0.5) * 100.0, 999.0), 1)
            out["water_anomaly"] = bool(float(wl) > max(3.0, 2.0 * wp["median"]))
            if out["water_anomaly"]:
                out["reasons"].append(f"water flow {float(wl):.1f} L/min vs {wp['median']:.1f} L/min normally at this hour")
    return out


def score_states(states: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    art = load_models()
    return [score_state(s, art) for s in states]
