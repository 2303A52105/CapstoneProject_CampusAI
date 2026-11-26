"""
Resource optimisation engine -> actionable recommendations.

Objective (what is being minimised)
-----------------------------------
    minimise   Energy cost  +  Waste  +  Peak demand
which is implemented as ranking candidate actions by the value they remove:

    score = monthly cost saving                       (energy cost term)
          + W_WASTE * avoidable kWh/month * tariff    (extra credit for removing pure waste)
          + W_PEAK  * peak-kW reduction * demand charge   (peak demand term)

Constraints (what an action is NOT allowed to do)
-------------------------------------------------
* comfort / operations: HVAC and lighting are only counted as avoidable in hours
  when occupancy is below LOW_OCC_FRACTION (10%) of the building's typical peak
  occupancy (its 90th percentile); occupied hours are never touched,
* equipment: 15% of the load in those hours is assumed necessary (safety lighting,
  equipment protection) -> AVOIDABLE_SHARE = 0.85,
* the cooling set-point is only raised within the 24-26 C comfort band (+2 C max),
* actions that save less than a minimum threshold are not recommended (noise floor).

All numbers are derived from the last 7 days of hourly rollups; estimates are
explicitly labelled as such in each recommendation's reason.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

from . import config, db as database
from .feature_engineering import add_calendar_features

LOW_OCC_FRACTION = 0.10
AVOIDABLE_SHARE = 0.85
SETPOINT_SAVING_PER_DEGREE = 0.06  # ~6% HVAC energy per 1 C (engineering rule of thumb)
W_WASTE = 0.5
W_PEAK = 1.0
MIN_SAVING_KWH_DAY = 1.0


def _priority(monthly: float, base: str = "") -> str:
    if monthly >= 4000:
        return "high"
    if monthly >= 1500:
        return "medium"
    return "low"


def _confidence(days_with_pattern: int, days_observed: float, hours: int) -> float:
    consistency = days_with_pattern / max(days_observed, 1.0)
    sufficiency = min(1.0, hours / 120.0)
    return float(np.clip(0.4 + 0.5 * consistency * sufficiency, 0.3, 0.95))


def _rec(code: str, title: str, reason: str, action: str, kwh_day: float, cost_day: float, rate: float, co2: float,
         difficulty: str, confidence: float, peak_kw: float = 0.0, demand_charge: float = 0.0, priority: Optional[str] = None,
         waste_kwh_day: float = 0.0) -> Dict[str, Any]:
    monthly = cost_day * 30
    score = monthly + W_WASTE * waste_kwh_day * 30 * rate + W_PEAK * peak_kw * demand_charge
    return {
        "building_code": code, "title": title, "reason": reason, "action_type": action,
        "priority": priority or _priority(monthly),
        "energy_saving_kwh_per_day": round(kwh_day, 2), "cost_saving_inr_per_day": round(cost_day, 2),
        "monthly_saving_inr": round(monthly, 2), "co2_reduction_kg_per_month": round(kwh_day * 30 * co2, 2),
        "difficulty": difficulty, "confidence": round(confidence, 2), "score": round(score, 2),
    }


def _fmt_hour(h: int) -> str:
    return f"{h % 12 or 12}:00 {'AM' if h < 12 or h == 24 else 'PM'}"


def generate_recommendations(
    rate: float, water_rate: float, co2: float, demand_charge: Optional[float] = None,
    db=None, energy: Optional[pd.DataFrame] = None, water: Optional[pd.DataFrame] = None, buildings: Optional[pd.DataFrame] = None,
) -> Dict[str, Any]:
    demand_charge = config.DEMAND_CHARGE_INR_PER_KW_MONTH if demand_charge is None else demand_charge
    if energy is None:
        db = db if db is not None else database.get_db()
        buildings = database.load_buildings(db)
        since = database.days_ago(7)
        energy = database.load_energy(db, buildings, since)
        water = database.load_water(db, buildings, since)
    assert buildings is not None
    water = water if water is not None else pd.DataFrame()

    recs: List[Dict[str, Any]] = []
    for b in buildings.itertuples():
        e = energy[energy["building_code"] == b.code].sort_values("hour_start")
        if len(e) < 48:
            continue
        e = add_calendar_features(e)
        days = len(e) / 24.0
        total_day = e["value"].sum() / days
        hvac_day = e["hvac_kwh"].sum() / days
        occ_ref = float(np.percentile(e["occupancy"], 90))
        low = (e["occupancy"] < LOW_OCC_FRACTION * occ_ref) if occ_ref > 0 else pd.Series(False, index=e.index)
        e_low = e[low]
        low_hours = int(low.sum())
        dates = (e["hour_start"] + pd.to_timedelta(config.CAMPUS_UTC_OFFSET_MINUTES, unit="m")).dt.date

        # 1) HVAC schedule: avoid cooling while (nearly) empty
        hvac_low_day = e_low["hvac_kwh"].sum() / days
        avoid = AVOIDABLE_SHARE * hvac_low_day
        if b.has_hvac and hvac_day > 1 and avoid >= MIN_SAVING_KWH_DAY:
            wk = e[(e["is_weekend"] == 0)]
            cutoff = None
            for h in range(14, 24):
                later = [x for x in range(h, 24) if wk[wk["hour"] == x]["hvac_kwh"].mean() > 0.5]
                if later and all((low[wk[wk["hour"] == x].index].mean() >= 0.5) for x in later):
                    cutoff = h
                    break
            share = e_low["hvac_kwh"].sum() / max(e["hvac_kwh"].sum(), 1e-9)
            pattern_days = e_low[e_low["hvac_kwh"] > 0.5].groupby(dates[e_low.index]).ngroups
            title = (f"Reduce HVAC operation in {b.name} after {_fmt_hour(cutoff)}" if cutoff
                     else f"Set back HVAC in {b.name} during unoccupied periods (nights/weekends)")
            reason = (f"Occupancy stayed below {int(LOW_OCC_FRACTION*100)}% of its typical peak for {low_hours} of {len(e)} hours, "
                      f"yet {share*100:.0f}% of the building's HVAC energy ({hvac_low_day:.1f} kWh/day) was used in those hours. "
                      f"Estimated avoidable: {avoid:.1f} kWh/day (85% of that load; 15% kept for safety/protection).")
            recs.append(_rec(b.code, title, reason, "hvac_schedule", avoid, avoid * rate, rate, co2, "easy",
                             _confidence(pattern_days, days, len(e)), waste_kwh_day=avoid))

        # 2) Lighting left on while empty
        light_low_day = e_low["lighting_kwh"].sum() / days
        avoid_l = AVOIDABLE_SHARE * light_low_day
        if avoid_l >= MIN_SAVING_KWH_DAY * 0.5:
            pattern_days = e_low[e_low["lighting_kwh"] > 0.3].groupby(dates[e_low.index]).ngroups
            recs.append(_rec(
                b.code, f"Turn off unused lighting in {b.name}",
                f"{light_low_day:.1f} kWh/day of lighting was consumed in hours with occupancy below {int(LOW_OCC_FRACTION*100)}% of peak. "
                f"Estimated avoidable: {avoid_l:.1f} kWh/day. Occupancy-based switching would remove most of it.",
                "lighting_off", avoid_l, avoid_l * rate, rate, co2, "easy", _confidence(pattern_days, days, len(e)), waste_kwh_day=avoid_l))

        # 3) Cooling set-point +2 C (comfort band 24-26 C), on occupied-hours HVAC only
        hvac_occ_day = max(hvac_day - hvac_low_day, 0.0)
        sp = SETPOINT_SAVING_PER_DEGREE * 2 * hvac_occ_day
        if b.has_hvac and total_day > 0 and hvac_day / total_day >= 0.12 and sp >= 3:
            recs.append(_rec(
                b.code, f"Raise cooling set-point from 24 C to 26 C in {b.name}",
                f"HVAC is {hvac_day/total_day*100:.0f}% of this building's energy. About {SETPOINT_SAVING_PER_DEGREE*100:.0f}% HVAC energy is saved per degree; "
                f"a 2 C rise stays inside the 24-26 C comfort band. Estimated saving on occupied-hour HVAC ({hvac_occ_day:.1f} kWh/day): {sp:.1f} kWh/day.",
                "setpoint", sp, sp * rate, rate, co2, "easy", 0.7))

        # 4) Idle overnight load
        local_hour = e["hour"]
        op_start = int(str(b.op_start).split(":")[0]); op_end = int(str(b.op_end).split(":")[0])
        is_24h = op_end <= op_start or (op_end - op_start) >= 23
        if not is_24h and b.type not in ("hostel",):
            night = e[(local_hour >= (op_end + 2) % 24) | (local_hour < max(op_start - 2, 0))] if op_end + 2 < 24 else e[local_hour < max(op_start - 2, 0)]
            day = e[(local_hour >= op_start + 1) & (local_hour < op_end - 1)]
            if len(night) >= 12 and len(day) >= 12:
                night_kw, day_kw = night["avg_power_kw"].mean(), day["avg_power_kw"].mean()
                floor_kw = 0.30 * day_kw
                avoidable_kw = max(night_kw - floor_kw, 0.0)
                night_hours = max(24 - (op_end - op_start) - 4, 1)
                saving = 0.5 * avoidable_kw * night_hours
                if night_kw / max(day_kw, 1e-9) > 0.35 and saving >= 2:
                    recs.append(_rec(
                        b.code, f"Shut down idle equipment overnight in {b.name}",
                        f"Overnight demand averages {night_kw:.1f} kW, {night_kw/day_kw*100:.0f}% of daytime demand ({day_kw:.1f} kW). "
                        f"Assuming 30% of daytime load must stay on, about {avoidable_kw:.1f} kW is idle; cutting half of it for ~{night_hours} h saves ~{saving:.1f} kWh/day.",
                        "idle_load", saving, saving * rate, rate, co2, "moderate", 0.6, waste_kwh_day=saving))

        # 5) Peak demand shaving (demand-charge term of the objective)
        p_max, p95 = float(e["avg_power_kw"].max()), float(np.percentile(e["avg_power_kw"], 95))
        peak_cut = 0.4 * (p_max - p95)
        if demand_charge > 0 and peak_cut >= 3:
            cost_day = peak_cut * demand_charge / 30.0
            recs.append(_rec(
                b.code, f"Stagger HVAC/equipment start-up in {b.name} to cut peak demand",
                f"Peak demand reached {p_max:.1f} kW against a 95th-percentile level of {p95:.1f} kW. Staggering start-ups could shave ~{peak_cut:.1f} kW. "
                f"Valued at an ASSUMED demand charge of Rs {demand_charge:.0f}/kW-month (set DEMAND_CHARGE_INR_PER_KW_MONTH to your tariff).",
                "peak_shaving", 0.0, cost_day, rate, co2, "moderate", 0.5, peak_kw=peak_cut, demand_charge=demand_charge))

        # 6) Water leakage
        wb = water[water["building_code"] == b.code].sort_values("hour_start") if not water.empty else water
        if len(wb) >= 48:
            wb = add_calendar_features(wb)
            med = wb.groupby("hour")["avg_flow_lpm"].transform("median")
            # same criterion as the backend's live rule: >2.2x normal, or normal + a large margin
            # (the second form catches a leak riding on top of an already-high usage peak)
            threshold = np.minimum(2.2 * med, med + np.maximum(15.0, 0.6 * med))
            leak = wb[(wb["avg_flow_lpm"] > threshold) & (wb["avg_flow_lpm"] > 3.0)]
            if len(leak) >= 2:
                excess_l_day = float(((leak["avg_flow_lpm"] - med[leak.index]) * 60).sum() / (len(wb) / 24.0))
                cost_day = excess_l_day / 1000.0 * water_rate
                recs.append(_rec(
                    b.code, f"Inspect water pipeline in {b.name} for leakage",
                    f"Water flow was far above its normal level for the hour in {len(leak)} hours this week (up to {leak['avg_flow_lpm'].max():.0f} L/min). "
                    f"Estimated excess: {excess_l_day:.0f} L/day (Rs {cost_day:.1f}/day) - possible leak or stuck valve.",
                    "water_leak", 0.0, cost_day, rate, co2, "moderate", 0.7, priority="high" if len(leak) >= 3 else "medium"))

    recs.sort(key=lambda r: r["score"], reverse=True)
    return {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "objective": {
            "minimise": "energy cost + waste + peak demand",
            "score": "monthly cost saving + 0.5 x avoidable-kWh value + 1.0 x peak-kW reduction x demand charge",
            "constraints": [
                "HVAC/lighting only counted as avoidable when occupancy < 10% of the building's typical peak",
                "15% of the load in those hours is kept (safety, equipment protection)",
                "set-point change limited to +2 C within the 24-26 C comfort band",
            ],
            "demand_charge_inr_per_kw_month": demand_charge,
            "window": "last 7 days of hourly rollups",
        },
        "recommendations": recs,
    }
