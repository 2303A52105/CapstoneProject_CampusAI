"""
Train the hourly consumption forecasting models (electricity kWh, water litres).

Model selection
---------------
Candidates: Linear Regression (scaled), Random Forest, Gradient Boosting and
XGBoost (if installed). They are compared with an expanding-window,
time-ordered cross-validation: 3 folds, each validating on the next 24 hours
after the training window (the last fold is the final 24-hour hold-out).
The model with the lowest mean validation RMSE is refit on all history and saved
(joblib) together with its feature list, profiles and per-building residual RMSE.

Reported metrics: MAE, RMSE, R^2 (pooled over buildings), weighted MAPE and, for
context, the MAE of the naive "same hour yesterday" forecast.
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingRegressor, RandomForestRegressor
from sklearn.linear_model import LinearRegression
from sklearn.metrics import mean_absolute_error, mean_squared_error, r2_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from . import config, db as database
from .feature_engineering import compute_profiles, design_matrix, prepare_training_frame

RESOURCES = ("electricity", "water")


class InsufficientDataError(RuntimeError):
    pass


def candidate_models(seed: int = 42) -> Dict[str, Any]:
    models: Dict[str, Any] = {
        "linear_regression": make_pipeline(StandardScaler(), LinearRegression()),
        "random_forest": RandomForestRegressor(n_estimators=250, min_samples_leaf=2, random_state=seed, n_jobs=-1),
        "gradient_boosting": GradientBoostingRegressor(n_estimators=300, learning_rate=0.05, max_depth=3, subsample=0.8, random_state=seed),
    }
    try:
        from xgboost import XGBRegressor

        models["xgboost"] = XGBRegressor(
            n_estimators=400, learning_rate=0.05, max_depth=4, subsample=0.8, colsample_bytree=0.8,
            random_state=seed, n_jobs=2, verbosity=0,
        )
    except Exception:  # xgboost not installed / unsupported platform: skip gracefully
        pass
    return models


def regression_metrics(y_true: np.ndarray, y_pred: np.ndarray, baseline: Optional[np.ndarray] = None) -> Dict[str, float]:
    y_true = np.asarray(y_true, dtype=float)
    y_pred = np.asarray(y_pred, dtype=float)
    out = {
        "mae": float(mean_absolute_error(y_true, y_pred)),
        "rmse": float(np.sqrt(mean_squared_error(y_true, y_pred))),
        "r2": float(r2_score(y_true, y_pred)) if len(y_true) > 1 else float("nan"),
        "wmape": float(np.abs(y_true - y_pred).sum() / max(np.abs(y_true).sum(), 1e-9)),
    }
    if baseline is not None:
        out["baseline_mae"] = float(mean_absolute_error(y_true, baseline))
        out["baseline_rmse"] = float(np.sqrt(mean_squared_error(y_true, baseline)))
    return out


def load_resource(resource: str, db=None) -> tuple[pd.DataFrame, List[str]]:
    db = db if db is not None else database.get_db()
    buildings = database.load_buildings(db)
    if resource == "electricity":
        raw = database.load_energy(db, buildings)
        raw = raw[["building_code", "hour_start", "value", "temperature", "occupancy"]]
    elif resource == "water":
        raw = database.load_water(db, buildings)
        raw = raw[["building_code", "hour_start", "value"]]
    else:
        raise ValueError(f"unknown resource {resource}")
    codes = sorted(raw["building_code"].unique().tolist())
    return raw, codes


def make_folds(frame: pd.DataFrame, n_folds: int = 3, val_hours: int = 24):
    hours = np.sort(frame["hour_start"].unique())
    if len(hours) < (n_folds + 1) * val_hours:
        raise InsufficientDataError(
            f"Only {len(hours)} usable hours after lag features; need at least {(n_folds + 1) * val_hours}. "
            "Run the seed or let the simulator collect more data."
        )
    folds = []
    for k in range(n_folds, 0, -1):
        train_end = hours[len(hours) - k * val_hours - 1]
        val_start = hours[len(hours) - k * val_hours]
        val_end = hours[len(hours) - (k - 1) * val_hours - 1]
        folds.append((train_end, val_start, val_end))
    return folds


def cross_validate(frame: pd.DataFrame, resource: str, codes: List[str], models: Dict[str, Any]) -> Dict[str, Any]:
    folds = make_folds(frame)
    results: Dict[str, Any] = {name: {"folds": [], "last_fold": None} for name in models}
    for fi, (train_end, val_start, val_end) in enumerate(folds):
        train = frame[frame["hour_start"] <= train_end]
        val = frame[(frame["hour_start"] >= val_start) & (frame["hour_start"] <= val_end)]
        profiles = compute_profiles(train, resource)  # training rows only: no leakage
        Xtr, ytr = design_matrix(train, profiles, resource, codes), train["value"].to_numpy()
        Xva, yva = design_matrix(val, profiles, resource, codes), val["value"].to_numpy()
        for name, model in models.items():
            from sklearn.base import clone

            # Forecast the CHANGE from "same hour yesterday" (residual on a seasonal-naive baseline)
            m = clone(model).fit(Xtr, ytr - train["lag24"].to_numpy())
            pred = np.clip(m.predict(Xva) + val["lag24"].to_numpy(), 0, None)
            met = regression_metrics(yva, pred, baseline=val["lag24"].to_numpy())
            results[name]["folds"].append(met)
            if fi == len(folds) - 1:
                resid = pd.DataFrame({"code": val["building_code"].to_numpy(), "err": yva - pred})
                results[name]["last_fold"] = {
                    "per_building_rmse": resid.groupby("code")["err"].apply(lambda e: float(np.sqrt(np.mean(e**2)))).to_dict(),
                    "n_valid": int(len(val)),
                }
    summary = {}
    for name, r in results.items():
        keys = r["folds"][0].keys()
        mean = {k: float(np.nanmean([f[k] for f in r["folds"]])) for k in keys}
        summary[name] = {"cv_mean": mean, "holdout": r["folds"][-1], **(r["last_fold"] or {})}
    return summary


def train_resource(resource: str, db=None, raw: Optional[pd.DataFrame] = None) -> Dict[str, Any]:
    """Train one resource. `raw` (building_code, hour_start, value[, temperature, occupancy]) can be injected (tests)."""
    t0 = time.time()
    if raw is None:
        raw, codes = load_resource(resource, db)
    else:
        codes = sorted(raw["building_code"].unique().tolist())
    if raw.empty:
        raise InsufficientDataError(f"No {resource} rollups found in the database. Run `npm run seed` first.")
    frame = prepare_training_frame(raw, resource)
    models = candidate_models()
    summary = cross_validate(frame, resource, codes, models)
    best = min(summary, key=lambda n: summary[n]["cv_mean"]["rmse"])

    # Refit the winner on all history
    from sklearn.base import clone

    profiles = compute_profiles(frame, resource)
    X, y = design_matrix(frame, profiles, resource, codes), frame["value"].to_numpy()
    final = clone(models[best]).fit(X, y - frame["lag24"].to_numpy())
    if hasattr(final, "n_jobs"):
        final.set_params(n_jobs=1)  # single-row recursive inference is faster without process fan-out

    hold = summary[best]["holdout"]
    base_rmse = summary[best]["cv_mean"]["baseline_rmse"]
    beats = bool(summary[best]["cv_mean"]["rmse"] < base_rmse)
    note = (
        f"The model beats the naive same-hour-yesterday forecast in cross-validation (RMSE {summary[best]['cv_mean']['rmse']:.2f} vs {base_rmse:.2f})."
        if beats
        else f"On this dataset the naive same-hour-yesterday forecast has a LOWER cross-validated RMSE ({base_rmse:.2f}) than the selected model "
        f"({summary[best]['cv_mean']['rmse']:.2f}): the simulated data is an almost perfect daily cycle, so yesterday is already a strong predictor. "
        "The model mainly adds value for weekday/weekend transitions and multi-day horizons, which this short history cannot validate."
    )
    meta = {
        "resource": resource,
        "unit": "kWh" if resource == "electricity" else "L",
        "model_name": best,
        "trained_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "n_rows": int(len(frame)),
        "n_buildings": len(codes),
        "building_codes": codes,
        "data_range": [frame["hour_start"].min().isoformat(), frame["hour_start"].max().isoformat()],
        "metrics": {  # hold-out = final 24 h; headline numbers shown in the UI
            "mae": hold["mae"], "rmse": hold["rmse"], "r2": hold["r2"], "wmape": hold["wmape"],
            "baseline_mae_same_hour_yesterday": hold.get("baseline_mae"),
            "cv_mean_rmse": summary[best]["cv_mean"]["rmse"],
            "baseline_cv_rmse": base_rmse,
        },
        "beats_naive_baseline": beats,
        "baseline_note": note,
        "comparison": {
            n: {
                "cv_mean_rmse": s["cv_mean"]["rmse"], "cv_mean_mae": s["cv_mean"]["mae"], "cv_mean_r2": s["cv_mean"]["r2"],
                "holdout_rmse": s["holdout"]["rmse"], "holdout_mae": s["holdout"]["mae"], "holdout_r2": s["holdout"]["r2"],
            }
            for n, s in summary.items()
        },
        "per_building_rmse": summary[best].get("per_building_rmse", {}),
        "target": "value - lag24 (change from the same hour yesterday); prediction = lag24 + model output",
        "validation": "expanding-window time-series CV, 3 folds x 24 h; hold-out = last 24 h",
        "data_note": config.DATA_NOTE,
        "train_seconds": round(time.time() - t0, 1),
    }
    config.MODELS_DIR.mkdir(parents=True, exist_ok=True)
    joblib.dump(
        {"model": final, "features": list(X.columns), "building_codes": codes, "profiles": profiles, "meta": meta},
        config.MODELS_DIR / f"{resource}_model.joblib",
    )
    (config.MODELS_DIR / f"{resource}_meta.json").write_text(json.dumps(meta, indent=2, default=str))
    return meta


def main() -> None:
    ap = argparse.ArgumentParser(description="Train CampusTwin forecasting models")
    ap.add_argument("--resource", choices=[*RESOURCES, "all"], default="all")
    args = ap.parse_args()
    for r in RESOURCES if args.resource == "all" else (args.resource,):
        try:
            meta = train_resource(r)
        except InsufficientDataError as e:
            print(f"[{r}] skipped: {e}")
            continue
        m = meta["metrics"]
        print(f"[{r}] best={meta['model_name']}  MAE={m['mae']:.2f} RMSE={m['rmse']:.2f} R2={m['r2']:.3f} wMAPE={m['wmape']*100:.1f}%  "
              f"(naive yesterday MAE={m['baseline_mae_same_hour_yesterday']:.2f})  rows={meta['n_rows']}  {meta['train_seconds']}s")
        for n, c in meta["comparison"].items():
            print(f"      {n:<18} cv RMSE={c['cv_mean_rmse']:.2f}  holdout RMSE={c['holdout_rmse']:.2f}  holdout R2={c['holdout_r2']:.3f}")


if __name__ == "__main__":
    main()
