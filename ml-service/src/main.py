"""CampusTwin AI ML service (FastAPI).

Endpoints
---------
GET  /health              liveness + which models are trained
GET  /models/status       metadata + metrics of the trained models
POST /models/evaluate     anomaly-detector precision/recall on a synthetic benchmark
POST /train               (re)train forecasting + anomaly models from MongoDB rollups
POST /predict             recursive hourly forecast (electricity kWh / water L)
POST /anomaly/score       score current building states (Isolation Forest + z-score)
POST /optimize            data-driven optimisation recommendations
"""
from __future__ import annotations

import logging
import threading
from contextlib import asynccontextmanager
from typing import Any, Dict

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from . import anomaly_service, config, db as database, evaluate_models, optimization, prediction_service
from .schemas import OptimizeRequest, PredictRequest, ScoreRequest, TrainRequest
from .train_anomaly_model import train_anomaly
from .train_prediction_model import InsufficientDataError, train_resource

log = logging.getLogger("campustwin.ml")
logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

_training = {"active": False, "last_error": None, "last_finished": None}
_train_lock = threading.Lock()


def run_training(resources) -> Dict[str, Any]:
    """Runs training synchronously; returns per-resource results (errors are reported, not raised)."""
    out: Dict[str, Any] = {}
    with _train_lock:
        _training["active"] = True
        try:
            for r in resources:
                try:
                    if r == "anomaly":
                        out[r] = train_anomaly()
                    else:
                        meta = train_resource(r)
                        out[r] = meta
                except InsufficientDataError as e:
                    out[r] = {"error": str(e)}
                except Exception as e:  # noqa: BLE001 - surface any training failure to the caller
                    log.exception("training %s failed", r)
                    out[r] = {"error": f"{type(e).__name__}: {e}"}
            _training["last_error"] = None
        finally:
            _training["active"] = False
            from datetime import datetime, timezone

            _training["last_finished"] = datetime.now(timezone.utc).isoformat()
    return out


def _auto_train():
    missing = [r for r in ("electricity", "water") if not prediction_service.model_available(r)]
    if not anomaly_service.model_available():
        missing.append("anomaly")
    if not missing:
        return
    if not database.ping():
        log.warning("MongoDB not reachable; skipping auto-training. POST /train once the database is up.")
        return
    log.info("Auto-training missing models: %s", missing)
    res = run_training(missing)
    for k, v in res.items():
        log.info("  %s -> %s", k, v.get("error") or "trained")


@asynccontextmanager
async def lifespan(_: FastAPI):
    if config.AUTO_TRAIN:
        threading.Thread(target=_auto_train, daemon=True).start()
    yield


app = FastAPI(title="CampusTwin AI ML Service", version="1.0.0", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.get("/health")
def health() -> Dict[str, Any]:
    return {
        "status": "ok",
        "mongo": database.ping(),
        "models": {
            "electricity": prediction_service.model_available("electricity"),
            "water": prediction_service.model_available("water"),
            "anomaly": anomaly_service.model_available(),
        },
        "training": _training["active"],
    }


@app.get("/models/status")
def models_status() -> Dict[str, Any]:
    report = evaluate_models.prediction_report()
    anomaly = None
    if anomaly_service.model_available():
        anomaly = anomaly_service.load_models()["meta"]
    return {"prediction": report, "anomaly": anomaly, "training": _training, "data_note": config.DATA_NOTE}


@app.post("/models/evaluate")
def models_evaluate() -> Dict[str, Any]:
    if not anomaly_service.model_available():
        raise HTTPException(409, "Anomaly model is not trained yet")
    return evaluate_models.anomaly_benchmark()


@app.post("/train")
def train(req: TrainRequest) -> Dict[str, Any]:
    if _training["active"]:
        raise HTTPException(409, "Training is already running")
    if not database.ping():
        raise HTTPException(503, "MongoDB is not reachable")
    results = run_training(req.resources)
    if all("error" in v for v in results.values()):
        raise HTTPException(409, {"message": "No model could be trained", "results": results})
    return {"results": results}


@app.post("/predict")
def predict(req: PredictRequest) -> Dict[str, Any]:
    try:
        return prediction_service.forecast(req.resource, req.horizon_hours, req.building_codes)
    except prediction_service.ModelNotAvailable as e:
        raise HTTPException(409, str(e))
    except prediction_service.StaleDataError as e:
        raise HTTPException(409, str(e))
    except Exception as e:  # noqa: BLE001
        if not database.ping():
            raise HTTPException(503, "MongoDB is not reachable")
        log.exception("forecast failed")
        raise HTTPException(500, f"Forecast failed: {type(e).__name__}: {e}")


@app.post("/anomaly/score")
def anomaly_score(req: ScoreRequest) -> Dict[str, Any]:
    try:
        return {"results": anomaly_service.score_states([s.model_dump() for s in req.states])}
    except anomaly_service.AnomalyModelNotAvailable as e:
        raise HTTPException(409, str(e))


@app.post("/optimize")
def optimize(req: OptimizeRequest) -> Dict[str, Any]:
    if not database.ping():
        raise HTTPException(503, "MongoDB is not reachable")
    return optimization.generate_recommendations(
        req.rate_inr_per_kwh, req.water_rate_inr_per_kl, req.co2_kg_per_kwh, req.demand_charge_inr_per_kw_month
    )
