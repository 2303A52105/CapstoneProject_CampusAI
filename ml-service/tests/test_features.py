import numpy as np
import pandas as pd

from src import feature_engineering as fe
from tests.conftest import make_energy


def test_calendar_features_use_campus_local_time_with_bucket_centre():
    df = pd.DataFrame({"hour_start": pd.to_datetime(["2026-11-14 03:00", "2026-11-13 18:00", "2026-11-13 17:00"])})
    out = fe.add_calendar_features(df)
    # 03:00 UTC bucket = 08:30-09:30 IST -> labelled 9, Saturday (weekend)
    assert out.loc[0, ["hour", "is_weekend"]].tolist() == [9, 1.0]
    assert out.loc[1, ["hour", "is_weekend"]].tolist() == [0, 1.0]   # Saturday 00:00 IST
    assert out.loc[2, ["hour", "is_weekend"]].tolist() == [23, 0.0]  # Friday 23:00 IST
    assert np.allclose(out["hour_sin"] ** 2 + out["hour_cos"] ** 2, 1)


def test_complete_hourly_fills_short_gaps_only():
    df = make_energy(days=4, codes=("AAA",))
    df = df.drop(index=[10, 11, 12]).reset_index(drop=True)            # 3 h gap -> interpolated
    df = df.drop(index=range(50, 60)).reset_index(drop=True)           # 10 h gap -> left NaN
    out = fe.complete_hourly(df, ["value"])
    assert len(out) == 96
    assert out["value"].isna().sum() >= 10 - 6  # at most 6 interpolated hours of the long gap
    assert out["hour_start"].is_monotonic_increasing


def test_lag_features_are_correct_and_per_building():
    df = fe.add_calendar_features(fe.complete_hourly(make_energy(days=5, codes=("AAA", "BBB")), ["value"]))
    out = fe.add_lag_features(df, "value")
    a = out[out.building_code == "AAA"].reset_index(drop=True)
    assert a.loc[30, "lag24"] == a.loc[6, "value"]
    assert a.loc[60, "lag48"] == a.loc[12, "value"]
    assert a.loc[30, "lag48"] == a.loc[30, "lag24"]                     # not enough history -> falls back to lag24
    assert np.isclose(a.loc[50, "prev_day_mean"], a.loc[3:26, "value"].mean())
    assert out[out.building_code == "BBB"].iloc[0]["lag24"] != out[out.building_code == "BBB"].iloc[0]["lag24"]  # NaN at start


def test_training_frame_drops_rows_without_history():
    frame = fe.prepare_training_frame(make_energy(days=6), "electricity")
    assert frame["lag24"].notna().all() and frame["prev_day_mean"].notna().all()
    # first 24 h have no lag24; prev_day_mean additionally needs 12 h of history -> 35 rows dropped per building
    assert frame.groupby("building_code").size().iloc[0] == 6 * 24 - 35


def test_profiles_are_learned_from_the_given_rows_only_and_fall_back_for_unseen_hours():
    frame = fe.prepare_training_frame(make_energy(days=8), "electricity")
    train = frame[frame.hour_start < frame.hour_start.max() - pd.Timedelta(hours=48)]
    prof = fe.compute_profiles(train, "electricity")
    row = train[(train.building_code == "AAA") & (train.hour == 12)]
    assert np.isclose(prof[(prof.building_code == "AAA") & (prof.hour == 12)].profile_value.iloc[0], row.value.mean())
    # weekday/weekend-aware profile separates the two regimes
    wk = prof.attrs["wk"]
    mid = wk[(wk.building_code == "AAA") & (wk.hour == 12)].set_index("is_weekend").profile_wk
    assert mid[0.0] > mid[1.0] * 1.5
    # an hour absent from the profile gets that building's average instead of NaN
    cut = prof[prof.hour != 12]
    cut.attrs["wk"] = wk[wk.hour != 12]
    X = fe.design_matrix(frame.head(30), cut, "electricity", ["AAA", "BBB", "CCC"])
    assert not X.isna().any().any()


def test_design_matrix_has_a_stable_column_order_and_one_hot_buildings():
    frame = fe.prepare_training_frame(make_energy(days=6), "electricity")
    prof = fe.compute_profiles(frame, "electricity")
    X = fe.design_matrix(frame, prof, "electricity", ["AAA", "BBB", "CCC"])
    assert list(X.columns) == fe.feature_columns("electricity", ["AAA", "BBB", "CCC"])
    assert (X[["b_AAA", "b_BBB", "b_CCC"]].sum(axis=1) == 1).all()
    water = fe.design_matrix(frame, prof, "water", ["AAA"])
    assert "profile_temp" not in water.columns
