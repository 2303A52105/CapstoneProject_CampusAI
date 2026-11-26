"""
Feature engineering for the hourly consumption forecasting models.

Design notes
------------
* One model per resource is trained on ALL buildings (building one-hot encoded),
  which gives more training rows than one model per building.
* The target is the consumption of a building in a given UTC-hour bucket
  (`value`: kWh for electricity, litres for water).
* Features are chosen so they are available at forecast time for any horizon
  up to 7 days, using recursive forecasting:
    - calendar features of the target hour (campus-local hour/day-of-week, cyclic encoded),
    - lag_24 / lag_48 (same hour yesterday / the day before),
    - prev_day_mean (mean of the 24 hours ending 24 h before the target),
    - a "profile" of what is typical for that building at that hour of day,
      learned from the TRAINING split only (no leakage into validation),
    - for electricity: the typical temperature and occupancy at that hour.
* Hour-of-day is evaluated in campus-local time (default IST). A UTC-hour bucket
  is labelled by the local hour at its centre, matching the backend exactly.
"""
from __future__ import annotations

from typing import Dict, List, Sequence

import numpy as np
import pandas as pd

from . import config

HOUR = pd.Timedelta(hours=1)

BASE_FEATURES = [
    "hour_sin", "hour_cos", "dow_sin", "dow_cos", "is_weekend",
    "lag24", "lag48", "prev_day_mean", "profile_value", "profile_wk", "lag24_dev",
]
ELECTRICITY_EXTRA = ["profile_temp", "profile_occ"]


def feature_columns(resource: str, building_codes: Sequence[str]) -> List[str]:
    cols = list(BASE_FEATURES)
    if resource == "electricity":
        cols += ELECTRICITY_EXTRA
    return cols + [f"b_{c}" for c in building_codes]


def add_calendar_features(df: pd.DataFrame, ts_col: str = "hour_start") -> pd.DataFrame:
    """Adds campus-local hour / weekday features (bucket labelled by its centre)."""
    out = df.copy()
    local = out[ts_col] + pd.to_timedelta(config.CAMPUS_UTC_OFFSET_MINUTES + 30, unit="m")
    out["hour"] = local.dt.hour.astype(int)
    out["dow"] = local.dt.dayofweek.astype(int)  # Monday = 0
    out["is_weekend"] = (out["dow"] >= 5).astype(float)
    out["hour_sin"] = np.sin(2 * np.pi * out["hour"] / 24)
    out["hour_cos"] = np.cos(2 * np.pi * out["hour"] / 24)
    out["dow_sin"] = np.sin(2 * np.pi * out["dow"] / 7)
    out["dow_cos"] = np.cos(2 * np.pi * out["dow"] / 7)
    return out


def complete_hourly(df: pd.DataFrame, value_cols: Sequence[str]) -> pd.DataFrame:
    """Reindex every building onto a gap-free hourly grid; short gaps are interpolated, longer ones left NaN."""
    parts = []
    for code, g in df.groupby("building_code"):
        g = g.drop_duplicates("hour_start").set_index("hour_start").sort_index()
        idx = pd.date_range(g.index.min(), g.index.max(), freq="h")
        g = g.reindex(idx)
        g.index.name = "hour_start"
        for c in value_cols:
            if c in g.columns:
                g[c] = g[c].interpolate(limit=6, limit_area="inside")
        g["building_code"] = code
        parts.append(g.reset_index())
    if not parts:
        return df.iloc[0:0]
    return pd.concat(parts, ignore_index=True)


def add_lag_features(df: pd.DataFrame, value_col: str = "value") -> pd.DataFrame:
    """lag24, lag48 (falls back to lag24) and prev_day_mean per building. Input must be gap-free hourly."""
    out = []
    for _, g in df.groupby("building_code", sort=False):
        g = g.sort_values("hour_start").copy()
        g["lag24"] = g[value_col].shift(24)
        g["lag48"] = g[value_col].shift(48).fillna(g["lag24"])
        g["prev_day_mean"] = g[value_col].rolling(24, min_periods=12).mean().shift(24)
        out.append(g)
    return pd.concat(out, ignore_index=True) if out else df


def compute_profiles(train: pd.DataFrame, resource: str) -> pd.DataFrame:
    """Typical value / temperature / occupancy per (building, local hour of day), from training rows only."""
    agg: Dict[str, str] = {"value": "mean"}
    if resource == "electricity":
        agg.update({"temperature": "mean", "occupancy": "mean"})
    prof = train.groupby(["building_code", "hour"]).agg(agg).reset_index()
    prof = prof.rename(columns={"value": "profile_value", "temperature": "profile_temp", "occupancy": "profile_occ"})
    # weekday/weekend-aware typical value (hour-of-day x weekend flag); missing combos fall back to profile_value
    wk = (
        train.groupby(["building_code", "hour", "is_weekend"])["value"].mean().rename("profile_wk").reset_index()
    )
    prof.attrs["wk"] = wk
    return prof


def attach_profiles(df: pd.DataFrame, profiles: pd.DataFrame, resource: str) -> pd.DataFrame:
    out = df.merge(profiles, on=["building_code", "hour"], how="left")
    wk = profiles.attrs.get("wk")
    if wk is not None:
        out = out.merge(wk, on=["building_code", "hour", "is_weekend"], how="left")
    else:
        out["profile_wk"] = np.nan
    # hours never seen in training for a building fall back to that building's overall mean
    overall = profiles.groupby("building_code").mean(numeric_only=True)
    for col in ["profile_value", "profile_temp", "profile_occ"]:
        if col in out.columns:
            out[col] = out[col].fillna(out["building_code"].map(overall[col]) if col in overall else 0.0)
    # the weekday/weekend profile falls back to the (already completed) hour profile
    out["profile_wk"] = out["profile_wk"].fillna(out["profile_value"])
    if resource != "electricity":
        out["profile_temp"] = 0.0
        out["profile_occ"] = 0.0
    return out


def one_hot_buildings(df: pd.DataFrame, building_codes: Sequence[str]) -> pd.DataFrame:
    out = df.copy()
    for c in building_codes:
        out[f"b_{c}"] = (out["building_code"] == c).astype(float)
    return out


def prepare_training_frame(raw: pd.DataFrame, resource: str) -> pd.DataFrame:
    """raw: rows of (building_code, hour_start, value[, temperature, occupancy]) -> frame with calendar + lag features."""
    value_cols = ["value", "temperature", "occupancy"]
    df = complete_hourly(raw, value_cols)
    df = add_calendar_features(df)
    df = add_lag_features(df, "value")
    return df.dropna(subset=["value", "lag24", "prev_day_mean"]).reset_index(drop=True)


def design_matrix(frame: pd.DataFrame, profiles: pd.DataFrame, resource: str, building_codes: Sequence[str]) -> pd.DataFrame:
    f = attach_profiles(frame, profiles, resource)
    f["lag24_dev"] = f["lag24"] - f["profile_wk"]
    f = one_hot_buildings(f, building_codes)
    return f[feature_columns(resource, building_codes)]
