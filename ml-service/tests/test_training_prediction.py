import json

import numpy as np
import pandas as pd
import pytest

from src import config, prediction_service as ps
from src import train_prediction_model as tp
from tests.conftest import FIXED_END, make_energy, make_water


def raw_for(resource, df):
    cols = ["building_code", "hour_start", "value"] + (["temperature", "occupancy"] if resource == "electricity" else [])
    return df[cols]


def test_training_selects_the_best_validated_model_and_reports_honest_metrics(models_dir):
    meta = tp.train_resource("electricity", raw=raw_for("electricity", make_energy(days=10)))
    assert meta["model_name"] in meta["comparison"]
    assert set(meta["comparison"]) >= {"linear_regression", "random_forest", "gradient_boosting"}
    best_cv = min(c["cv_mean_rmse"] for c in meta["comparison"].values())
    assert meta["comparison"][meta["model_name"]]["cv_mean_rmse"] == best_cv
    m = meta["metrics"]
    for k in ("mae", "rmse", "r2", "wmape", "baseline_mae_same_hour_yesterday", "baseline_cv_rmse"):
        assert k in m and np.isfinite(m[k])
    assert m["r2"] > 0.9                       # clean synthetic data is easy
    assert m["rmse"] >= m["mae"] > 0
    assert isinstance(meta["beats_naive_baseline"], bool) and meta["baseline_note"]
    assert "SIMULATED" in meta["data_note"]    # never claims real-world validation
    assert (models_dir / "electricity_model.joblib").exists()
    assert json.loads((models_dir / "electricity_meta.json").read_text())["model_name"] == meta["model_name"]


def test_water_model_trains_on_a_single_building(models_dir):
    meta = tp.train_resource("water", raw=raw_for("water", make_water(days=10)))
    assert meta["building_codes"] == ["AAA"] and meta["unit"] == "L"


def test_insufficient_history_is_rejected_with_a_clear_message(models_dir):
    with pytest.raises(tp.InsufficientDataError, match="usable hours"):
        tp.train_resource("electricity", raw=raw_for("electricity", make_energy(days=3)))


def test_regression_metrics_are_computed_correctly():
    y = np.array([10.0, 20.0, 30.0, 40.0])
    p = np.array([12.0, 18.0, 33.0, 37.0])
    m = tp.regression_metrics(y, p, baseline=np.array([10.0, 20.0, 30.0, 40.0]))
    assert m["mae"] == pytest.approx(2.5)
    assert m["rmse"] == pytest.approx(np.sqrt((4 + 4 + 9 + 9) / 4))
    assert m["wmape"] == pytest.approx(10 / 100)
    assert m["baseline_mae"] == 0 and m["baseline_rmse"] == 0


def test_cv_folds_are_time_ordered_and_never_leak_the_future():
    frame = pd.DataFrame({"hour_start": pd.date_range("2026-11-01", periods=200, freq="h").repeat(2)})
    folds = tp.make_folds(frame)
    assert len(folds) == 3
    for train_end, val_start, val_end in folds:
        assert train_end < val_start <= val_end
    assert [f[0] for f in folds] == sorted(f[0] for f in folds)
    assert folds[-1][2] == frame["hour_start"].max()  # last fold is the most recent 24 h


@pytest.fixture()
def trained(models_dir):
    tp.train_resource("electricity", raw=raw_for("electricity", make_energy(days=10)))
    return make_energy(days=10)


def history(df):
    return {c: g.set_index("hour_start")["value"] for c, g in df.groupby("building_code")}


NOW = FIXED_END.to_pydatetime() + pd.Timedelta(hours=1)  # right after the last observation


def test_forecast_shape_ordering_and_interval(trained):
    out = ps.forecast("electricity", 24, now=NOW, history=history(trained))
    assert [p["building_code"] for p in out["predictions"]] == ["AAA", "BBB", "CCC"]
    for p in out["predictions"]:
        s = p["series"]
        assert len(s) == 24
        ts = pd.to_datetime([x["timestamp"] for x in s], utc=True).tz_localize(None)
        assert ts[0] == pd.Timestamp(NOW).floor("h") and (np.diff(ts.values).astype("timedelta64[h]").astype(int) == 1).all()
        assert all(x["low"] <= x["value"] <= x["high"] and x["value"] >= 0 and x["low"] >= 0 for x in s)
        widths = [x["high"] - x["low"] for x in s]
        assert widths[-1] > widths[0]  # uncertainty grows with the horizon
    assert out["stale_hours"] == 1 and out["model"]["name"]  # the in-progress hour has no rollup yet
    campus = out["campus"]
    assert len(campus) == 24
    assert campus[0]["value"] == pytest.approx(sum(p["series"][0]["value"] for p in out["predictions"]), abs=0.01)


def test_forecast_learns_the_daily_and_weekly_pattern(trained):
    """Thursday 03:00 UTC = 08:30 IST. The next 24 h include the weekday working day; the following days include the weekend."""
    out = ps.forecast("electricity", 168, building_codes=["AAA"], now=NOW, history=history(trained))
    s = out["predictions"][0]["series"]
    by_local = [(pd.Timestamp(x["timestamp"]).tz_localize(None) + pd.Timedelta(hours=6), x["value"]) for x in s]  # bucket centre in IST
    weekday_work = [v for t, v in by_local if t.dayofweek < 5 and 10 <= t.hour < 16]
    weekday_night = [v for t, v in by_local if t.dayofweek < 5 and (t.hour < 5 or t.hour >= 21)]
    weekend_work = [v for t, v in by_local if t.dayofweek >= 5 and 10 <= t.hour < 16]
    assert np.mean(weekday_work) > 1.8 * np.mean(weekday_night)
    assert np.mean(weekend_work) < 0.6 * np.mean(weekday_work)


def test_forecast_accuracy_against_held_out_truth(models_dir):
    full = make_energy(days=12, seed=5)
    cut = FIXED_END - pd.Timedelta(hours=48)
    tp.train_resource("electricity", raw=raw_for("electricity", full[full.hour_start <= cut]))
    hist = history(full[full.hour_start <= cut])
    out = ps.forecast("electricity", 24, now=(cut + pd.Timedelta(hours=1)).to_pydatetime(), history=hist)
    truth = full[(full.hour_start > cut) & (full.hour_start <= cut + pd.Timedelta(hours=24))]
    errs = []
    for p in out["predictions"]:
        t = truth[truth.building_code == p["building_code"]].sort_values("hour_start")["value"].to_numpy()
        pred = np.array([x["value"] for x in p["series"]])
        errs.append(np.abs(pred - t).sum() / t.sum())
    assert np.mean(errs) < 0.12  # weighted MAPE under 12% on clean data


def test_forecast_bridges_a_gap_between_last_data_and_now(trained):
    later = (FIXED_END + pd.Timedelta(hours=10) + pd.Timedelta(minutes=20)).to_pydatetime()
    out = ps.forecast("electricity", 6, now=later, history=history(trained))
    assert out["stale_hours"] == 10
    first = out["predictions"][0]["series"][0]["timestamp"]
    assert pd.Timestamp(first).tz_localize(None) == (FIXED_END + pd.Timedelta(hours=10)).floor("h")
    assert all(len(p["series"]) == 6 for p in out["predictions"])


def test_forecast_refuses_data_older_than_a_week_and_unknown_models(trained, models_dir):
    with pytest.raises(ps.StaleDataError, match="hours old"):
        ps.forecast("electricity", 24, now=(FIXED_END + pd.Timedelta(days=9)).to_pydatetime(), history=history(trained))
    with pytest.raises(ps.ModelNotAvailable):
        ps.forecast("water", 24, now=NOW, history={})
    with pytest.raises(ps.StaleDataError):
        ps.forecast("electricity", 24, now=NOW, history={"AAA": pd.Series([1.0], index=[FIXED_END])})


def test_forecast_for_a_subset_of_buildings(trained):
    out = ps.forecast("electricity", 6, building_codes=["CCC", "ZZZ"], now=NOW, history=history(trained))
    assert [p["building_code"] for p in out["predictions"]] == ["CCC"]
