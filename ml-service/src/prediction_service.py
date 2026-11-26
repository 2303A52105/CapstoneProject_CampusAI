"""
Inference for the forecasting models: recursive hour-by-hour forecasts.

For every step the features of all buildings are assembled together (calendar
features, lag_24 / lag_48 / prev_day_mean from the observed-or-already-predicted
series, profiles) and one vectorised `predict` call is made. Each prediction is
appended to the series so later steps (and horizons beyond 24 h) can use it.
"""
from __future__ import annotations

import threading
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Sequence

import joblib
import numpy as np
import pandas as pd

from . import config, db as database
from .feature_engineering import HOUR, add_calendar_features

Z_80 = 1.2816  # two-sided 80% interval under a normal residual assumption


class ModelNotAvailable(RuntimeError):
    pass


class StaleDataError(RuntimeError):
    pass


_cache: Dict[str, Dict[str, Any]] = {}
_lock = threading.Lock()


def load_artifact(resource: str) -> Dict[str, Any]:
    path = config.MODELS_DIR / f"{resource}_model.joblib"
    if not path.exists():
        raise ModelNotAvailable(f"No trained {resource} model found. Call POST /train first (needs seeded data).")
    mtime = path.stat().st_mtime
    with _lock:
        hit = _cache.get(resource)
        if hit and hit["mtime"] == mtime:
            return hit["artifact"]
        artifact = joblib.load(path)
        _cache[resource] = {"mtime": mtime, "artifact": artifact}
        return artifact


def model_available(resource: str) -> bool:
    return (config.MODELS_DIR / f"{resource}_model.joblib").exists()


def _floor_hour(ts: pd.Timestamp) -> pd.Timestamp:
    return ts.floor("h")


def _history(resource: str, codes: Sequence[str], db) -> Dict[str, pd.Series]:
    buildings = database.load_buildings(db)
    since = database.days_ago(14)
    raw = database.load_energy(db, buildings, since) if resource == "electricity" else database.load_water(db, buildings, since)
    out: Dict[str, pd.Series] = {}
    for code in codes:
        g = raw[raw["building_code"] == code].drop_duplicates("hour_start").set_index("hour_start").sort_index()["value"]
        if g.empty:
            continue
        idx = pd.date_range(g.index.min(), g.index.max(), freq="h")
        out[code] = g.reindex(idx).interpolate(limit=6, limit_area="inside")
    return out


def forecast(
    resource: str,
    horizon_hours: int,
    building_codes: Optional[Sequence[str]] = None,
    now: Optional[datetime] = None,
    db=None,
    history: Optional[Dict[str, pd.Series]] = None,
) -> Dict[str, Any]:
    """Forecast [floor(now), floor(now)+horizon) for each building. `history` can be injected (tests)."""
    art = load_artifact(resource)
    meta = art["meta"]
    model, features = art["model"], art["features"]
    trained_codes: List[str] = art["building_codes"]
    profiles: pd.DataFrame = art["profiles"]
    wk = profiles.attrs.get("wk")
    codes = [c for c in (building_codes or trained_codes) if c in trained_codes]
    if not codes:
        raise ModelNotAvailable(f"No {resource} model is available for the requested buildings.")

    now_ts = pd.Timestamp(now.replace(tzinfo=None) if now else datetime.now(timezone.utc).replace(tzinfo=None))
    now_hour = _floor_hour(now_ts)
    hist = history if history is not None else _history(resource, codes, db or database.get_db())
    codes = [c for c in codes if c in hist and len(hist[c].dropna()) >= 48]
    if not codes:
        raise StaleDataError("Not enough recent hourly history to forecast (need >= 48 h). Run the seed or the simulator.")

    last_obs = max(hist[c].dropna().index.max() for c in codes)
    gap = int((now_hour - last_obs) / HOUR)
    if gap > 168:
        raise StaleDataError(
            f"Latest consumption data is {gap} hours old (last: {last_obs:%Y-%m-%d %H:%M} UTC). Run the simulator or re-seed to refresh it."
        )
    steps = max(gap, 0) + horizon_hours + 1  # steps from last_obs+1h up to (now_hour+horizon-1h)
    series = {c: hist[c].dropna().to_dict() for c in codes}  # ts -> value (observed, later predicted)
    prof_by_key = {(r.building_code, int(r.hour)): r for r in profiles.itertuples()}
    wk_by_key = {}
    if wk is not None:
        wk_by_key = {(r.building_code, int(r.hour), float(r.is_weekend)): r.profile_wk for r in wk.itertuples()}

    results: Dict[str, List[Dict[str, Any]]] = {c: [] for c in codes}
    per_rmse = meta.get("per_building_rmse", {})
    overall_rmse = float(meta["metrics"]["rmse"])

    for i in range(1, steps + 1):
        t = last_obs + i * HOUR
        cal = add_calendar_features(pd.DataFrame({"hour_start": [t]})).iloc[0]
        rows, lag24s = [], []
        for c in codes:
            s = series[c]
            p = prof_by_key.get((c, int(cal["hour"])))
            pv = float(p.profile_value) if p is not None else float(np.mean(list(s.values())))
            pwk = float(wk_by_key.get((c, int(cal["hour"]), float(cal["is_weekend"])), pv))
            lag24 = s.get(t - 24 * HOUR, pwk)
            lag48 = s.get(t - 48 * HOUR, lag24)
            window = [s[t - k * HOUR] for k in range(24, 48) if (t - k * HOUR) in s]
            prev_mean = float(np.mean(window)) if window else pv
            row = {
                "hour_sin": cal["hour_sin"], "hour_cos": cal["hour_cos"], "dow_sin": cal["dow_sin"], "dow_cos": cal["dow_cos"],
                "is_weekend": cal["is_weekend"], "lag24": lag24, "lag48": lag48, "prev_day_mean": prev_mean,
                "profile_value": pv, "profile_wk": pwk, "lag24_dev": lag24 - pwk,
                "profile_temp": float(getattr(p, "profile_temp", 0.0)) if p is not None else 0.0,
                "profile_occ": float(getattr(p, "profile_occ", 0.0)) if p is not None else 0.0,
            }
            for bc in trained_codes:
                row[f"b_{bc}"] = 1.0 if bc == c else 0.0
            rows.append(row)
            lag24s.append(lag24)
        X = pd.DataFrame(rows)[features]
        pred = np.clip(model.predict(X) + np.array(lag24s), 0, None)  # model predicts the change from yesterday
        for c, v in zip(codes, pred):
            series[c][t] = float(v)
            if t >= now_hour and t < now_hour + horizon_hours * HOUR:
                sigma = float(per_rmse.get(c, overall_rmse)) * np.sqrt(1 + (i - 1) / 24.0)
                results[c].append({
                    "timestamp": t.strftime("%Y-%m-%dT%H:%M:%SZ"),
                    "value": round(float(v), 3),
                    "low": round(max(0.0, float(v) - Z_80 * sigma), 3),
                    "high": round(float(v) + Z_80 * sigma, 3),
                })

    campus: Dict[str, Dict[str, float]] = {}
    for c in codes:
        for pt in results[c]:
            a = campus.setdefault(pt["timestamp"], {"value": 0.0, "lo2": 0.0, "hi2": 0.0})
            a["value"] += pt["value"]
            a["lo2"] += (pt["value"] - pt["low"]) ** 2
            a["hi2"] += (pt["high"] - pt["value"]) ** 2
    return {
        "resource": resource,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "horizon_hours": horizon_hours,
        "last_observation": last_obs.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "stale_hours": max(gap, 0),
        "model": {"name": meta["model_name"], "metrics": meta["metrics"], "trained_at": meta["trained_at"], "data_note": meta["data_note"]},
        "predictions": [{"building_code": c, "series": results[c]} for c in codes],
        "campus": [
            {"timestamp": t, "value": round(a["value"], 3), "low": round(float(max(0, a["value"] - np.sqrt(a["lo2"]))), 3), "high": round(float(a["value"] + np.sqrt(a["hi2"])), 3)}
            for t, a in sorted(campus.items())
        ],
    }
