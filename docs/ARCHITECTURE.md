# CampusTwin AI - System architecture

## 1. Data flow

```
 IoT simulator (Node)  --POST /api/sensors/ingest-->  Backend (Express + Socket.IO)  <--REST/WebSocket-->  React dashboard
 (or real gateways)        x-api-key                    |      ^                                              (Vite, Recharts, R3F)
                                                         v      | REST (fetch)
                                                      MongoDB   +---------------->  ML service (FastAPI, Python)
        raw SensorReadings --hourly rollup--> EnergyConsumption / WaterConsumption     forecasting - anomaly scoring - optimisation
```

| Service | Port | Language | Responsibility |
|---|---|---|---|
| `frontend/` | 5173 (dev) / 8080 (docker) | React + TS | dashboard, 3D digital twin, pages |
| `backend/` | 4000 | Node + Express + TS | REST API, auth, ingestion, rollups, anomaly detection, alerts, what-if, reports, Socket.IO |
| `ml-service/` | 8000 | Python + FastAPI | forecasting models, Isolation-Forest scoring, optimisation recommendations |
| `simulator/` | 4100 (control) | Node + TS | live sensor data generator + fault injection + demo day |
| `database/seed/` | - | TS | campus definition + 7 days of causal history |
| MongoDB | 27017 | - | all state |

**Why this shape.** The simulator only speaks the public ingestion API, so replacing it with real hardware (REST now, an MQTT
bridge later) needs no backend change. The ML service is stateless apart from its model files and reads the hourly rollups from
MongoDB; the backend degrades gracefully (HTTP 503 with a clear message, rules-only detection) when it is down.

## 2. Realistic data (one causal model, two consumers)
`database/seed/lib/*` + `generators/generateReadings.ts#generateTick` is used by **both** the seed (history) and the live simulator,
so live data continues seamlessly from the history. Everything derives from shared per-tick quantities:
climate (outdoor temperature/humidity/solar, daily weather offset) -> occupancy *presence* and *activity* (differ for the hostel:
people asleep at night are present but not using lights/water) -> HVAC (occupancy + temperature) -> lighting (activity + daylight) ->
equipment -> total power -> solar offsets grid draw. Weekday/weekend and the campus clock (UTC + `CAMPUS_UTC_OFFSET_MINUTES`, default IST)
are explicit, independent of the machine timezone. Faults are applied on top while keeping meters consistent with their components.

## 3. Storage: raw readings, rollups, TTL
* `SensorReading` (raw, flat documents, indexes `{sensor,timestamp}`, `{building,timestamp}`): **TTL = 7 days**.
* `EnergyConsumption` / `WaterConsumption`: hourly rollups per building (unique `{building,hourStart}`, UTC-hour buckets), **never expire**.
  They are what dashboards, analytics, ML training and reports read.
* **Rollup job** (backend scheduler): every 2 minutes it (re)aggregates the current and previous hour from raw readings (idempotent upsert; primary
  sensors only, sub-meters are never double counted; kWh = average kW x covered fraction of the hour). Every hour (and at start-up) a **safety net**
  scans the last **6 days** for hours without a rollup and aggregates them, so every hour is rolled up at least a day before MongoDB can expire its
  raw readings at 7 days. (This replaces the earlier wording "rollup processes readings older than 6 days": rollups are continuous, 6 days is the look-back ceiling.)
* Cost = grid-drawn kWh (consumption minus on-site solar) x tariff, everywhere (seed, rollups, KPIs, what-if).

## 4. Backend modules
`routes/` (thin, validated with zod, role-guarded) -> `services/`: `liveState` (in-memory latest value per sensor; snapshot per building),
`ingestionService`, `rollupService`, `energyService` (Mongo aggregations), `analyticsService` (waste estimate, efficiency score), `anomalyService`,
`alertService`, `predictionService`, `recommendationService`, `simulationService`, `reportService`, `schedulerService`, `mlClient`.
Cross-cutting: JWT auth (`bcryptjs`, disabled users rejected), RBAC, helmet, CORS (mismatch = no headers, never a 500), rate limiting,
central error handler, structured logging, production refuses placeholder/short `JWT_SECRET`.

### Anomaly detection (every 30 s)
For each building with fresh data the live state is compared with a **baseline**: median of the same campus hour and same day-type
(weekday/weekend) over the last 14 days of rollups (never weekday vs weekend; skipped if no same-day-type sample exists).
Rules: HVAC above the *upper edge of normal* for that hour (90th percentile over all days, because HVAC swings +-50 % with weather) or running while the
building is empty; lighting on while empty; electricity above baseline by the configurable threshold *after* allowing weather-driven HVAC; water flow above
`multiplier x normal` or `normal + large margin` (catches leaks riding on a usage peak); solar below a share of normal.
Tolerances widen when the baseline has few samples. The ML service provides a second opinion (Isolation Forest + robust z-score) for buildings the rules
did not flag. Anomalies are de-duplicated (same building+type while open), escalate in severity, auto-resolve after 15 quiet minutes, respect "ignored",
create an alert, a linked recommendation, update the building status and push Socket.IO events.

### Efficiency score (0-100)
Components (re-weighted over those that apply): **energy 30 %** (idle-to-busy load ratio), **waste control 30 %** (avoidable HVAC+lighting while occupancy < 10 % of the building's
peak, 85 % counted avoidable), **HVAC 25 %** (share of HVAC energy used while empty), **water 15 %** (night-time share of use), **solar 10 %** (yield vs 7.5 ideal sun-hours,
85 % of ideal = full marks); minus an open-anomaly penalty (critical 5, high 3, medium 1.5, low 0.5; max 15). Campus score = weighted combination of buildings.

### What-if model
Baseline = average day of the last 7 days of rollups. Energy/cost are **grid** energy. HVAC/lighting reductions scale those categories; occupancy change uses
elasticities (HVAC 0.5, lighting 0.4, other 0.3, water 0.7); "close earlier" removes the weekday HVAC+lighting load of the final minutes (hour-boundary aware, 5/7 days);
solar increase scales buildings that already have panels; hostel reduction applies to hostel buildings. Month = 30 days. Every response lists these assumptions.

## 5. ML service
* **Forecasting** (`train_prediction_model.py`, `prediction_service.py`): one pooled model per resource over all buildings. The target is the *change from the same hour
  yesterday*; features are campus-local calendar terms, lag-24/48, previous-day mean, weekday/weekend-aware hour profiles (learned on the training split only) and, for
  electricity, typical temperature/occupancy. Candidates: linear regression, random forest, gradient boosting, XGBoost. Selection by expanding-window time-series CV
  (3 folds x 24 h; the last fold is the hold-out). Forecasts are **recursive** (hourly steps up to 7 days; predictions feed later lags) with an 80 % interval from the
  hold-out residual error widened with horizon.
* **Anomaly scoring** (`train_anomaly_model.py`, `anomaly_service.py`): Isolation Forest per building on power, HVAC, lighting, occupancy, temperature, hour (cyclic), weekend,
  plus a robust median/MAD hour profile for z-scores and expected values. A flag requires a statistical signal **and** >= 25 % practical deviation.
* **Optimisation** (`optimization.py`): minimise *energy cost + waste + peak demand*; candidate actions (HVAC set-back, lighting off, +2 C set-point within 24-26 C, overnight idle load,
  peak shaving, water-leak inspection) ranked by `monthly saving + 0.5 x avoidable-kWh value + peak-kW x demand charge` under comfort/equipment constraints (see module docstring).
* **Honest limitations.** Models are trained and evaluated on *simulated* data, and the reported metrics say so. On this near-periodic data the naive "same hour yesterday" forecast has a
  **lower cross-validated error** than the selected model; the app shows that comparison and a note instead of hiding it. The model's value (weekday/weekend transitions, multi-day horizons) cannot be
  validated on a 7-day history. XGBoost/Prophet/LSTM were not tuned further because the data does not justify it. The demand charge used for peak shaving is an assumption.

## 6. Frontend
Vite + React 18 + TypeScript + Tailwind (light/dark), Recharts, `socket.io-client`. `useApi` fetches with polling and refreshes on named real-time events. Pages:
Dashboard (8 KPIs, 8 charts), Digital Twin (React-Three-Fiber: buildings coloured by status, critical = pulsing glow, solar panels, click for live panel; lazily loaded), Buildings (sortable ranking), Building detail
(live power, sensor table), Predictions (history + forecast + interval + model comparison), Anomaly Center (filters + status workflow), Recommendations, What-If Simulator (+ demo day and fault injection), Resources, Reports (CSV, print-to-PDF), Settings (thresholds, health, ML models, users).

## 7. Security notes
JWT bearer auth (no cookies), bcrypt password hashes, role checks on every mutating route, validation on every input, rate limits, helmet. **Change the demo passwords and secrets before any non-local use.**
