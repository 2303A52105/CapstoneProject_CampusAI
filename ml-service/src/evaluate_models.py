"""
Model evaluation helpers.

* `prediction_report()`: the stored hold-out / cross-validation metrics of the forecasting models.
* `anomaly_benchmark()`: precision / recall of the anomaly detector on a SYNTHETIC injection benchmark:
  a fixed-seed 6% sample of hourly rows is perturbed (power and HVAC x1.6-3.0) and labelled as anomalous;
  all other rows are labelled normal. It is an in-sample benchmark on simulated data, so the numbers are
  indicative only (rows genuinely abnormal in the history are counted as "normal", which lowers precision).
"""
from __future__ import annotations

import json
from typing import Any, Dict

import numpy as np

from . import config
from . import anomaly_service
from .train_anomaly_model import build_frame

SEED = 7
INJECT_FRACTION = 0.06


def prediction_report() -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for r in ("electricity", "water"):
        p = config.MODELS_DIR / f"{r}_meta.json"
        if p.exists():
            out[r] = json.loads(p.read_text())
    return out


def anomaly_benchmark(db=None) -> Dict[str, Any]:
    art = anomaly_service.load_models()
    frame, _ = build_frame(db)
    rng = np.random.default_rng(SEED)
    tp = fp = fn = tn = 0
    for code, g in frame.groupby("building_code"):
        if code not in art["models"]:
            continue
        g = g.reset_index(drop=True)
        n_inject = max(1, int(len(g) * INJECT_FRACTION))
        inject = set(rng.choice(len(g), n_inject, replace=False).tolist())
        for i, row in g.iterrows():
            state = {
                "building_code": code, "timestamp": row["hour_start"].isoformat() + "+00:00",
                "power_kw": float(row["power_kw"]), "hvac_kw": float(row["hvac_kw"]), "lighting_kw": float(row["lighting_kw"]),
                "occupancy": float(row["occupancy"]), "temperature": float(row["temperature"]),
            }
            if i in inject:
                f = float(rng.uniform(1.6, 3.0))
                state["power_kw"] *= f
                state["hvac_kw"] *= f
            flagged = anomaly_service.score_state(state, art)["is_anomaly"]
            if i in inject:
                tp += flagged
                fn += not flagged
            else:
                fp += flagged
                tn += not flagged
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    return {
        "benchmark": "synthetic anomaly injection (fixed seed, 6% of hourly rows, power & HVAC x1.6-3.0)",
        "true_positives": int(tp), "false_positives": int(fp), "false_negatives": int(fn), "true_negatives": int(tn),
        "precision": round(precision, 3), "recall": round(recall, 3), "f1": round(f1, 3),
        "note": config.DATA_NOTE + " Injected multipliers are in-sample; treat as indicative.",
    }


if __name__ == "__main__":
    print(json.dumps(prediction_report(), indent=2)[:3000])
    print(json.dumps(anomaly_benchmark(), indent=2))
