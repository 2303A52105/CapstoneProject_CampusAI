# CampusTwin AI - API reference

Base URL: `http://localhost:4000/api` (the frontend dev server proxies `/api` and `/socket.io`).
All bodies are JSON. Errors always look like `{ "error": { "code": "...", "message": "...", "details": ... } }`
(`400 VALIDATION_ERROR` lists `details[{path,message}]`, `401 UNAUTHORIZED`, `403 FORBIDDEN`, `404 NOT_FOUND`,
`409 CONFLICT`, `422` partially-rejected ingestion, `503 SERVICE_UNAVAILABLE` when the ML service / simulator is down).

**Auth:** `Authorization: Bearer <JWT>` from `POST /auth/login`. Roles: `admin` > `facility_manager` > `viewer`.
Viewer = read-only. "Staff" below = admin + facility_manager.

## Authentication & users
| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/auth/login` | public | `{email,password}` -> `{token,user}` (rate-limited, identical error for every failure) |
| GET | `/auth/me` | any | current user |
| GET/POST | `/users` | admin | list / create `{name,email,password(>=8),role}` |
| PATCH | `/users/:id` | admin | `{name?,role?,isActive?,password?}` (cannot disable/demote yourself) |

## Sensor ingestion (IoT entry point)
| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/sensors/ingest` | `x-api-key` **or** staff JWT | `{readings:[{sensorId,value,timestamp?,voltage?,current?,powerFactor?,occupancyCount?,setpointTemp?,isOn?}]}` (1-2000) or a single reading object. `201` all accepted, `207` partially, `422` none. Response `{accepted,rejected:[{sensorId,reason}],buildingsUpdated}`. Rejects unknown/inactive sensors, timestamps >5 min in the future or >30 days old. |
| GET | `/sensors` | any | filters `buildingId`, `category`, `active`; includes `latest` value |
| POST | `/sensors` | staff | `{sensorId,buildingId,roomId?,category,unit,metadata?}` |
| PATCH | `/sensors/:id` | staff | `{isActive?,metadata?,unit?}` |

`sensorId` is the human id, e.g. `CSE-ENERGY-01` (`<building code>-<type>-<n>`). A real gateway/MQTT bridge only needs to call this endpoint.

## Buildings & rooms
| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/buildings` | any | all buildings with live values + analytics + `position3D` |
| GET | `/buildings/analytics?sort=consumption\|waste\|efficiency\|cost\|name` | any | ranking (`rank`, kWh/day, waste, efficiency, cost, trend, predicted 24h, open anomalies) |
| GET | `/buildings/:id` | any | detail: analytics, rooms, sensors, open anomalies, recommendations, last-24h hourly, weekly kWh/cost |
| GET | `/buildings/:id/readings?category=&sensorId=&minutes=60&from=&to=&limit=500` | any | raw readings (<= 5000) |
| GET | `/buildings/:id/rooms` | any | rooms |
| POST | `/buildings` | staff | create |
| PATCH | `/buildings/:id` | staff | update (code immutable) |
| DELETE | `/buildings/:id` | admin | refused (409) while sensors exist |
| POST | `/buildings/:id/rooms` | staff | create room |

## Dashboard, energy, water, resources
| Method | Path | Description |
|---|---|---|
| GET | `/dashboard/overview` | KPI cards (current power, today's energy/cost/water, solar, active anomalies, predicted next 24 h, efficiency score), efficiency breakdown, building statuses, tariff |
| GET | `/dashboard/efficiency` | campus efficiency score + components |
| GET | `/energy/current` | live campus + per-building values |
| GET | `/energy/history?buildingId=&hours=24&from=&to=&granularity=hour\|day` | hourly / daily series (energy, HVAC, lighting, solar, grid, cost, demand) |
| GET | `/energy/breakdown?days=7` | per building and per category |
| GET | `/water/current`, `/water/history`, `/water/leaks` | live flow + tank, hourly litres, night-share leak indicators + open leak anomalies |
| GET | `/resources/summary?days=7` | electricity, water, solar, HVAC & lighting runtime, daily series |

## Predictions (needs the ML service)
| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/predictions/forecast?resource=electricity\|water&horizon=1h\|6h\|24h\|7d&buildingId=&refresh=` | any | stored forecast if < 30 min old, else generates one. Returns `history`, `forecast[{t,value,low,high}]`, `totalPredicted`, `byBuilding`, `model{name,metrics}` |
| GET | `/predictions` | any | last stored forecast (`forecast: null` if none) |
| POST | `/predictions/generate` | staff | `{buildingId?,resource,horizon}` |
| GET | `/predictions/accuracy` | any | predicted-vs-actual for elapsed hours (MAE, RMSE, wMAPE) |
| GET | `/predictions/model` | any | ML model metadata/metrics (`/ml/status` is an alias) |
| POST | `/predictions/train` | admin | retrain forecasting + anomaly models |

## Anomalies, alerts, recommendations
| Method | Path | Role | Description |
|---|---|---|---|
| GET | `/anomalies?severity=&buildingId=&sensorId=&type=&status=open\|investigating\|resolved\|ignored\|unresolved&from=&to=&page=&limit=` | any | each item: building, sensor, type, severity, observed, expected, deviationPct, probableCause, recommendedAction, detectionMethod |
| GET | `/anomalies/summary?days=7` | any | counts by severity/type/status + daily timeline |
| GET | `/anomalies/:id` | any | one anomaly |
| PATCH | `/anomalies/:id` | staff | `{status}` (resolved/ignored record who and when) |
| GET | `/alerts?unread=&level=&limit=` | any | alert feed + unread count |
| PATCH | `/alerts/:id/read`, POST `/alerts/read-all` | any | mark read |
| GET | `/recommendations?status=active\|pending\|accepted\|dismissed\|implemented&buildingId=&priority=` | any | with savings totals |
| POST | `/recommendations/generate` | staff | runs the ML optimisation engine, stores/refreshes results |
| PATCH | `/recommendations/:id` | staff | `{status}` |

## What-if simulations
| Method | Path | Role | Description |
|---|---|---|---|
| POST | `/simulations` | staff | body below; `save:false` = calculate only |
| GET | `/simulations`, `/simulations/:id` | any | saved runs (non-admins see their own) |

Body: `{label?, hvacReductionPct 0-100, lightingReductionPct 0-100, solarCapacityIncreasePct 0-500, operatingHoursShiftMin 0-240 (close earlier on weekdays), hostelConsumptionReductionPct 0-100, waterConsumptionReductionPct 0-100, occupancyChangePct -50..100, targetBuildings?:[id], save?}`.
Response `result`: before/after energy & cost per day, `energySavedKwhPerDay`, `costSavedInrPerDay/PerMonth`, `co2ReductionKgPerMonth`, % saved, water figures, per-building `breakdown`, and the list of `assumptions`.

## Settings, reports, system
| Method | Path | Role | Description |
|---|---|---|---|
| GET/PUT | `/settings/thresholds` | any / staff | `{highEnergyDeviationPct, lowOccupancyPct, waterLeakMultiplier, solarMinPct}` |
| GET | `/settings/system` | any | tariffs, CO2 factor, campus UTC offset |
| GET | `/reports/campus?from=&to=&days=7&format=json\|csv` | any | totals, solar contribution, anomalies, waste, recommendations, per-building table, daily series; CSV download |
| GET | `/health` | public | database / ML / simulator / live-data status |
| POST | `/ml/anomaly-benchmark` | staff | precision/recall on a synthetic injection benchmark |
| GET | `/simulator/status` | any | demo/fault state (proxied) |
| POST | `/simulator/demo/start`, `/demo/stop`, `/inject {scenario,durationMinutes}`, `/clear` | staff | scenarios: `hvac_after_hours`, `water_leak`, `high_energy` |

## Real-time (Socket.IO)
Connect with `io({ auth: { token } })`. Server -> client events: `live:update {ts,buildings[],campus}` (every ingested batch),
`anomaly:new`, `anomaly:updated`, `alert:new`, `building:status`, `prediction:updated`, `recommendation:updated`, `efficiency:updated`.

## ML service (internal, port 8000)
`GET /health`, `GET /models/status`, `POST /train`, `POST /predict`, `POST /anomaly/score`, `POST /optimize`, `POST /models/evaluate`.
Interactive docs at `http://localhost:8000/docs`.
