"""Pydantic request models for the ML service API."""
from __future__ import annotations

from typing import List, Literal, Optional

from pydantic import BaseModel, Field


class PredictRequest(BaseModel):
    resource: Literal["electricity", "water"] = "electricity"
    horizon_hours: int = Field(24, ge=1, le=168, description="Hours to forecast from now (1-168)")
    building_codes: Optional[List[str]] = None


class TrainRequest(BaseModel):
    resources: List[Literal["electricity", "water", "anomaly"]] = ["electricity", "water", "anomaly"]


class BuildingState(BaseModel):
    building_code: str
    timestamp: Optional[str] = None
    power_kw: float = Field(..., ge=0)
    hvac_kw: Optional[float] = Field(0.0, ge=0)
    lighting_kw: Optional[float] = Field(0.0, ge=0)
    occupancy: Optional[float] = Field(0.0, ge=0)
    temperature: Optional[float] = None
    water_lpm: Optional[float] = Field(None, ge=0)


class ScoreRequest(BaseModel):
    states: List[BuildingState] = Field(..., min_length=1, max_length=100)


class OptimizeRequest(BaseModel):
    rate_inr_per_kwh: float = Field(8.0, gt=0)
    water_rate_inr_per_kl: float = Field(25.0, ge=0)
    co2_kg_per_kwh: float = Field(0.82, ge=0)
    demand_charge_inr_per_kw_month: Optional[float] = Field(None, ge=0)
