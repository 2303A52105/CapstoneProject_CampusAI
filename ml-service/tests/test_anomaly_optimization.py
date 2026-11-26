import numpy as np
import pandas as pd
import pytest

from src import anomaly_service as an
from src import optimization as opt
from src.train_anomaly_model import make_frames, train_anomaly
from tests.conftest import FIXED_END, make_energy, make_water

TS = "2026-11-12T05:30:00+00:00"  # Thursday 11:00 IST


@pytest.fixture()
def trained_anomaly(models_dir):
    energy, water = make_energy(days=10), make_water(days=10)
    meta = train_anomaly(frames=make_frames(energy, water))
    assert meta["buildings"] == ["AAA", "BBB", "CCC"]
    return an.load_models()


def state(code="AAA", power=None, hvac=14.0, occ=40.0, ts=TS, **kw):
    base = {"AAA": 6 + 0.15 * 40 + 14 + 4}
    return {"building_code": code, "timestamp": ts, "power_kw": power if power is not None else base["AAA"], "hvac_kw": hvac, "lighting_kw": 4.0, "occupancy": occ, "temperature": 28.0, **kw}


def test_normal_operation_is_not_flagged(trained_anomaly):
    r = an.score_state(state(), trained_anomaly)
    assert r["is_anomaly"] is False
    assert abs(r["deviation_pct"]) < 15 and abs(r["z_score"]) < 3


def test_a_large_spike_is_flagged_with_expected_value_and_deviation(trained_anomaly):
    r = an.score_state(state(power=60, hvac=40), trained_anomaly)
    assert r["is_anomaly"] is True
    assert r["deviation_pct"] > 90 and r["z_score"] > 4
    assert 20 < r["expected_power_kw"] < 35 and r["reasons"]


def test_hvac_on_in_an_empty_building_at_night_is_flagged(trained_anomaly):
    night = "2026-11-12T20:30:00+00:00"  # 02:00 IST
    r = an.score_state(state(power=30, hvac=18, occ=1, ts=night), trained_anomaly)
    assert r["is_anomaly"] is True
    assert r["expected_hvac_kw"] < 2


def test_a_tiny_statistical_blip_is_not_flagged_unless_practically_large(trained_anomaly):
    r = an.score_state(state(power=26.0 * 1.12), trained_anomaly)  # +12% < the 25% practical-significance gate
    assert r["is_anomaly"] is False


def test_weekend_is_compared_to_weekend_not_weekday(trained_anomaly):
    sat = "2026-11-14T05:30:00+00:00"  # Saturday 11:00 IST, normally quiet
    quiet = an.score_state(state(power=8.0, hvac=0.0, occ=2.0, ts=sat), trained_anomaly)
    busy_like_weekday = an.score_state(state(power=26.0, hvac=14.0, occ=40.0, ts=sat), trained_anomaly)
    assert quiet["is_anomaly"] is False
    assert busy_like_weekday["is_anomaly"] is True


def test_water_flow_far_above_normal_is_flagged(trained_anomaly):
    night = "2026-11-12T21:30:00+00:00"  # 03:00 IST, normal ~4 L/min
    r = an.score_state(state(ts=night, power=8, hvac=0, occ=1, water_lpm=40), trained_anomaly)
    assert r["water_anomaly"] is True and r["expected_water_lpm"] < 8
    assert an.score_state(state(ts=night, power=8, hvac=0, occ=1, water_lpm=4.2), trained_anomaly)["water_anomaly"] is False


def test_unknown_buildings_are_reported_not_crashed(trained_anomaly):
    r = an.score_state(state(code="ZZZ"), trained_anomaly)
    assert r["is_anomaly"] is False and "no model" in r["reasons"][0]


def test_synthetic_injection_benchmark_has_high_recall(models_dir, monkeypatch):
    from src import evaluate_models as ev
    frames = make_frames(make_energy(days=10), make_water(days=10))
    train_anomaly(frames=frames)
    monkeypatch.setattr(ev, "build_frame", lambda db=None: frames)
    res = ev.anomaly_benchmark()
    assert res["recall"] > 0.8 and res["precision"] > 0.5
    assert res["true_positives"] + res["false_negatives"] > 0
    assert "SIMULATED" in res["note"]


# ---------------------------------------------------------------- optimisation
def run(energy, water=None, buildings=None, **kw):
    return opt.generate_recommendations(8.0, 25.0, 0.82, energy=energy, water=water, buildings=buildings, **kw)


def test_wasteful_night_hvac_produces_a_quantified_recommendation(buildings):
    out = run(make_energy(days=7, night_hvac=6.0), buildings=buildings)
    hv = [r for r in out["recommendations"] if r["action_type"] == "hvac_schedule" and r["building_code"] == "AAA"]
    assert len(hv) == 1
    r = hv[0]
    assert r["energy_saving_kwh_per_day"] > 40  # ~6 kW x ~15 empty h/day x 85%
    assert r["cost_saving_inr_per_day"] == pytest.approx(r["energy_saving_kwh_per_day"] * 8, rel=0.01)
    assert r["monthly_saving_inr"] == pytest.approx(r["cost_saving_inr_per_day"] * 30, rel=0.01)
    assert r["co2_reduction_kg_per_month"] == pytest.approx(r["energy_saving_kwh_per_day"] * 30 * 0.82, rel=0.01)
    assert 0.3 <= r["confidence"] <= 0.95 and r["priority"] in ("low", "medium", "high") and r["difficulty"] == "easy"
    assert "Occupancy stayed below" in r["reason"] and "15%" in r["reason"]


def test_an_efficient_building_gets_no_hvac_waste_recommendation(buildings):
    out = run(make_energy(days=7, night_hvac=0.0), buildings=buildings)
    assert not [r for r in out["recommendations"] if r["action_type"] == "hvac_schedule"]


def test_recommendations_scale_with_the_amount_of_waste(buildings):
    small = run(make_energy(days=7, night_hvac=2.0), buildings=buildings)["recommendations"]
    large = run(make_energy(days=7, night_hvac=8.0), buildings=buildings)["recommendations"]
    pick = lambda rs: next(r for r in rs if r["action_type"] == "hvac_schedule" and r["building_code"] == "BBB")
    assert pick(large)["energy_saving_kwh_per_day"] > 3 * pick(small)["energy_saving_kwh_per_day"]


def test_results_are_ranked_by_objective_score_and_never_negative(buildings):
    recs = run(make_energy(days=7, night_hvac=5.0), buildings=buildings)["recommendations"]
    assert recs and [r["score"] for r in recs] == sorted((r["score"] for r in recs), reverse=True)
    assert all(r["energy_saving_kwh_per_day"] >= 0 and r["cost_saving_inr_per_day"] >= 0 for r in recs)


def test_water_leak_is_recommended_when_flow_spikes(buildings):
    leak_hours = set(pd.date_range(FIXED_END - pd.Timedelta(hours=60), periods=3, freq="h"))
    out = run(make_energy(days=7), water=make_water(days=7, leak_hours=leak_hours), buildings=buildings)
    leaks = [r for r in out["recommendations"] if r["action_type"] == "water_leak"]
    assert len(leaks) == 1 and leaks[0]["building_code"] == "AAA" and leaks[0]["priority"] == "high"
    clean = run(make_energy(days=7), water=make_water(days=7), buildings=buildings)
    assert not [r for r in clean["recommendations"] if r["action_type"] == "water_leak"]


def test_objective_and_constraints_are_documented_in_the_output(buildings):
    o = run(make_energy(days=7), buildings=buildings)["objective"]
    assert "energy cost" in o["minimise"] and len(o["constraints"]) == 3 and o["window"]


def test_too_little_data_yields_no_recommendations(buildings):
    assert run(make_energy(days=1), buildings=buildings)["recommendations"] == []
