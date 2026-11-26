import pandas as pd
import pytest
from fastapi.testclient import TestClient

from src import config, main, prediction_service as ps
from src import train_prediction_model as tp
from src.train_anomaly_model import make_frames, train_anomaly
from tests.conftest import FIXED_END, make_energy, make_water


@pytest.fixture()
def client(models_dir, monkeypatch):
    monkeypatch.setattr(config, "AUTO_TRAIN", False)
    monkeypatch.setattr(main.database, "ping", lambda: True)
    with TestClient(main.app) as c:
        yield c


def test_health_reports_which_models_exist(client):
    h = client.get("/health").json()
    assert h["status"] == "ok" and h["models"] == {"electricity": False, "water": False, "anomaly": False}


def test_endpoints_explain_what_to_do_when_models_are_missing(client):
    r = client.post("/predict", json={"resource": "electricity", "horizon_hours": 24})
    assert r.status_code == 409 and "POST /train" in r.json()["detail"]
    assert client.post("/anomaly/score", json={"states": [{"building_code": "A", "power_kw": 5}]}).status_code == 409
    assert client.post("/models/evaluate").status_code == 409


def test_request_validation(client):
    assert client.post("/predict", json={"horizon_hours": 9999}).status_code == 422
    assert client.post("/predict", json={"resource": "gas"}).status_code == 422
    assert client.post("/anomaly/score", json={"states": []}).status_code == 422
    assert client.post("/anomaly/score", json={"states": [{"building_code": "A", "power_kw": -3}]}).status_code == 422
    assert client.post("/optimize", json={"rate_inr_per_kwh": 0}).status_code == 422
    assert client.post("/train", json={"resources": ["bogus"]}).status_code == 422


def test_full_flow_with_trained_models(client, monkeypatch):
    energy, water = make_energy(days=10), make_water(days=10)
    cols = ["building_code", "hour_start", "value", "temperature", "occupancy"]
    tp.train_resource("electricity", raw=energy[cols])
    train_anomaly(frames=make_frames(energy, water))
    hist = {c: g.set_index("hour_start")["value"] for c, g in energy.groupby("building_code")}
    monkeypatch.setattr(ps, "_history", lambda resource, codes, db: hist)

    h = client.get("/health").json()
    assert h["models"]["electricity"] and h["models"]["anomaly"] and not h["models"]["water"]

    class FrozenDatetime(ps.datetime):
        @classmethod
        def now(cls, tz=None):
            return (FIXED_END + pd.Timedelta(hours=1)).to_pydatetime().replace(tzinfo=tz)
    monkeypatch.setattr(ps, "datetime", FrozenDatetime)

    p = client.post("/predict", json={"resource": "electricity", "horizon_hours": 12, "building_codes": ["AAA"]})
    assert p.status_code == 200, p.text
    body = p.json()
    assert len(body["predictions"][0]["series"]) == 12 and body["model"]["metrics"]["r2"] > 0.8

    s = client.post("/anomaly/score", json={"states": [
        {"building_code": "AAA", "timestamp": "2026-11-12T05:30:00+00:00", "power_kw": 26, "hvac_kw": 14, "lighting_kw": 4, "occupancy": 40, "temperature": 28},
        {"building_code": "AAA", "timestamp": "2026-11-12T05:30:00+00:00", "power_kw": 90, "hvac_kw": 50, "lighting_kw": 4, "occupancy": 40, "temperature": 28}]})
    r = s.json()["results"]
    assert [x["is_anomaly"] for x in r] == [False, True]

    st = client.get("/models/status").json()
    assert st["prediction"]["electricity"]["model_name"] and st["anomaly"]["buildings"] == ["AAA", "BBB", "CCC"]
    frames = make_frames(energy, water)
    monkeypatch.setattr(main.evaluate_models, "build_frame", lambda db=None: frames)
    ev = client.post("/models/evaluate")
    assert ev.status_code == 200 and ev.json()["recall"] > 0.8


def test_training_endpoint_reports_per_resource_errors(client, monkeypatch):
    def boom(resource, db=None, raw=None):
        raise tp.InsufficientDataError("not enough history")
    monkeypatch.setattr(main, "train_resource", boom)
    monkeypatch.setattr(main, "train_anomaly", lambda: (_ for _ in ()).throw(RuntimeError("db down")))
    r = client.post("/train", json={"resources": ["electricity", "anomaly"]})
    assert r.status_code == 409
    detail = r.json()["detail"]["results"]
    assert "not enough history" in detail["electricity"]["error"] and "db down" in detail["anomaly"]["error"]
