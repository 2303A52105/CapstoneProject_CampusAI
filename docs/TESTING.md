# Testing

## Automated suites (135 tests)
| Suite | Command | Tests | Needs |
|---|---|---|---|
| Backend (unit + API integration) | `npm run test -w backend` | 77 | MongoDB on `localhost:27017` for the 51 integration tests (they use a throw-away DB `campustwin_test`; **skipped, not passed, if MongoDB is unreachable**) |
| IoT simulator | `npm run test -w simulator` | 21 | nothing |
| ML service | `cd ml-service && python -m pytest -q` (venv active, `pip install -r requirements-dev.txt`) | 37 | nothing (synthetic data, isolated models dir) |
| Everything JS | `npm test` | 98 | MongoDB |
| Type checks | `npm run typecheck` | - | - |

Set `MONGO_URI_TEST` to point the integration tests elsewhere (never at your real database name: the suite drops its DB).

## What the tests cover
* **Anomaly rules**: normal operation is quiet; weekend/weather variance is *not* flagged; HVAC on in an empty building at night, large unexplained power excess, lighting waste, water leaks (also on top of a usage peak) and solar underperformance *are*; tolerance widens with few baseline samples; user thresholds are honoured.
* **API**: login/JWT/roles for every mutating route, validation errors, ingestion (key vs JWT, partial acceptance, future timestamps, inactive sensors), live-state updates, detection -> anomaly -> alert -> recommendation -> building status, de-duplication, "ignored" is respected, status workflow, simulations (zero-change = exactly 0; monotonic, consistent cost/CO2), reports + CSV, thresholds, rollups (idempotent, primary sensors only), TTL index = 7 days, graceful 503s when ML/simulator are down, CORS mismatch never 500.
* **Simulator**: causal chain (occupancy -> HVAC/lighting/power), weekday vs weekend, solar only in daylight, campus clock independent of machine timezone, the three fault scenarios, fault expiry, the 96-step demo day and its event schedule, control-API auth.
* **ML**: feature engineering (campus-local time, lags, profile leakage), model selection and honest metrics, recursive forecasts (shape, ordering, interval widening, weekday/weekend pattern, accuracy on held-out truth, gaps, stale data), anomaly scoring, optimiser arithmetic and ranking, API contracts.

## Manual end-to-end check (5 minutes)
1. `npm run seed`, then start backend, ML, simulator, frontend (see README).
2. Log in as admin; Dashboard shows live KPIs and "Live" in the header.
3. What-If Simulator page -> **Start smart campus simulation**. Over ~3 min watch: occupancy/HVAC/solar follow the day; at virtual 02:00 a **hostel water leak**, 11:00 **high energy in ECE**, 20:30 **HVAC left on in the CSE labs after closing** are detected automatically (toasts, Anomaly Center, red/yellow buildings in the Digital Twin), recommendations appear, the forecast refreshes.
4. Anomaly Center -> mark one *Investigating* then *Resolved*.
5. What-If page -> reduce HVAC 10 % -> *Run simulation* -> before/after cards.
6. Reports -> Generate -> Export CSV.
After a demo run, `npm run seed` restores a clean dataset (demo data is stored like normal live data).
