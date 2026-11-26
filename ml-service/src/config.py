"""Configuration (environment variables; service .env first, then repo-root .env)."""
from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import urlparse

from dotenv import load_dotenv

_here = Path(__file__).resolve().parent
load_dotenv(_here.parent / ".env")
load_dotenv(_here.parent.parent / ".env")  # real environment variables always win


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, default))
    except ValueError:
        return default


def _bool(name: str, default: bool) -> bool:
    v = os.getenv(name)
    return default if v is None or v == "" else v.lower() in ("1", "true", "yes", "on")


MONGO_URI: str = os.getenv("MONGO_URI", "mongodb://localhost:27017/campustwin")
DB_NAME: str = urlparse(MONGO_URI).path.lstrip("/").split("?")[0] or "campustwin"
ML_SERVICE_PORT: int = _int("ML_SERVICE_PORT", 8000)
MODELS_DIR: Path = Path(os.getenv("ML_MODELS_DIR", str(_here.parent / "models")))
AUTO_TRAIN: bool = _bool("ML_AUTO_TRAIN", True)
CAMPUS_UTC_OFFSET_MINUTES: int = _int("CAMPUS_UTC_OFFSET_MINUTES", 330)
DEMAND_CHARGE_INR_PER_KW_MONTH: float = float(os.getenv("DEMAND_CHARGE_INR_PER_KW_MONTH", "150"))
# Minimum hours of hourly history needed to train (5 days).
MIN_TRAIN_HOURS: int = _int("ML_MIN_TRAIN_HOURS", 120)

DATA_NOTE = (
    "Models are trained and evaluated on SIMULATED campus data (seed + IoT simulator). "
    "Metrics describe fit to that synthetic data and are not real-world validated accuracy."
)
