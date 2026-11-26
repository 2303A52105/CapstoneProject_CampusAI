"""MongoDB access: hourly rollups written by the backend (EnergyConsumption / WaterConsumption)."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Optional

import pandas as pd
from pymongo import MongoClient
from pymongo.database import Database

from . import config

_client: Optional[MongoClient] = None


def get_db() -> Database:
    global _client
    if _client is None:
        _client = MongoClient(config.MONGO_URI, serverSelectionTimeoutMS=3000, tz_aware=False)
    return _client[config.DB_NAME]


def ping() -> bool:
    try:
        get_db().command("ping")
        return True
    except Exception:
        return False


def load_buildings(db: Database) -> pd.DataFrame:
    rows = list(db["buildings"].find({}, {"code": 1, "name": 1, "type": 1, "operatingHours": 1, "hasHVAC": 1, "hasSolar": 1}))
    df = pd.DataFrame(
        [
            {
                "building_id": str(r["_id"]),
                "code": r["code"],
                "name": r.get("name", r["code"]),
                "type": r.get("type", ""),
                "op_start": (r.get("operatingHours") or {}).get("start", "08:00"),
                "op_end": (r.get("operatingHours") or {}).get("end", "20:00"),
                "has_hvac": bool(r.get("hasHVAC", True)),
                "has_solar": bool(r.get("hasSolar", False)),
            }
            for r in rows
        ]
    )
    return df


def _load(db: Database, collection: str, fields: dict, since: Optional[datetime]) -> pd.DataFrame:
    query = {"hourStart": {"$gte": since}} if since else {}
    proj = {"building": 1, "hourStart": 1, **{k: 1 for k in fields}}
    rows = list(db[collection].find(query, proj))
    if not rows:
        return pd.DataFrame(columns=["building_id", "hour_start", *fields.values()])
    df = pd.DataFrame(rows)
    df["building_id"] = df["building"].astype(str)
    df = df.rename(columns={"hourStart": "hour_start", **fields})
    df["hour_start"] = pd.to_datetime(df["hour_start"])
    return df[["building_id", "hour_start", *fields.values()]]


ENERGY_FIELDS = {
    "totalKwh": "value",
    "avgPowerKw": "avg_power_kw",
    "peakPowerKw": "peak_power_kw",
    "hvacKwh": "hvac_kwh",
    "lightingKwh": "lighting_kwh",
    "solarGeneratedKwh": "solar_kwh",
    "avgOccupancy": "occupancy",
    "avgTemperature": "temperature",
}
WATER_FIELDS = {"totalLiters": "value", "avgFlowRateLpm": "avg_flow_lpm", "peakFlowRateLpm": "peak_flow_lpm"}


def load_energy(db: Database, buildings: pd.DataFrame, since: Optional[datetime] = None) -> pd.DataFrame:
    df = _load(db, "energyconsumptions", ENERGY_FIELDS, since)
    return df.merge(buildings[["building_id", "code"]], on="building_id").rename(columns={"code": "building_code"})


def load_water(db: Database, buildings: pd.DataFrame, since: Optional[datetime] = None) -> pd.DataFrame:
    df = _load(db, "waterconsumptions", WATER_FIELDS, since)
    return df.merge(buildings[["building_id", "code"]], on="building_id").rename(columns={"code": "building_code"})


def days_ago(n: float) -> datetime:
    return datetime.now(timezone.utc).replace(tzinfo=None) - timedelta(days=n)
