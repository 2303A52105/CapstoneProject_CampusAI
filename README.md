# CampusTwin AI

**AI-powered digital twin for smart-campus energy & resource optimisation** - live IoT simulation, ML forecasting, anomaly detection,
optimisation recommendations, a what-if simulator and a 3D digital twin, in one project.

```
Simulator -> Backend API (Express, Socket.IO) -> MongoDB -> ML service (FastAPI) -> React dashboard + 3D twin
```
Folders: `frontend/` `backend/` `ml-service/` `simulator/` `database/` (seed) `docs/` - see [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/API.md](docs/API.md), [docs/TESTING.md](docs/TESTING.md), [docs/PHASE2_SEED_DATA.md](docs/PHASE2_SEED_DATA.md).

---
## Quick start on Windows 10/11 (PowerShell, VS Code)

### 0. Install once
| Tool | Version | Get it |
|---|---|---|
| Node.js (includes npm) | 20 LTS or newer | https://nodejs.org |
| Python | 3.10 - 3.12 (tick "Add to PATH") | https://www.python.org/downloads/windows/ |
| MongoDB | **5.0 or newer** (Community Server 7 recommended, installs as a Windows service) | https://www.mongodb.com/try/download/community  - or use Docker / Atlas, see below |
| VS Code | any | https://code.visualstudio.com |

Check: `node -v`, `npm -v`, `py --version`, and `mongosh --eval "db.runCommand({ping:1})"` (should print `ok: 1`).
No local MongoDB? Use Docker Desktop: `docker run -d --name campustwin-mongo -p 27017:27017 mongo:7`, or a free MongoDB Atlas cluster and put its connection string in `MONGO_URI`.

### 1. Open the project
```powershell
# unzip CampusTwin-AI-Complete.zip, then:
cd campustwin-ai
code .
```
Open a terminal in VS Code with **Ctrl+`**.

### 2. Configure
```powershell
copy .env.example .env
```
The defaults work for local development. (For anything shared/production: set `JWT_SECRET`, `ADMIN_PASSWORD`, `SIMULATOR_INGEST_API_KEY`.)

### 3. Install dependencies
```powershell
npm install
py -m venv ml-service\.venv
ml-service\.venv\Scripts\Activate.ps1
pip install -r ml-service\requirements.txt
```
*If PowerShell says scripts are disabled:* `Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass`, then activate again.

### 4. Create the campus + 7 days of history (MongoDB must be running)
```powershell
npm run seed
```
Expect: `Inserted 8 buildings`, `56 rooms`, `68 sensors`, ~45,700 readings, `Validation: PASSED`.

### 5. Start everything
**Easiest in VS Code:** `Ctrl+Shift+P` -> *Tasks: Run Task* -> **Start all (backend + ML + simulator + frontend)**.
Or in four terminals (the ML one needs the venv):
```powershell
npm run dev:backend                                      # http://localhost:4000
ml-service\.venv\Scripts\python.exe ml-service\run.py    # http://localhost:8000  (first start trains the models, ~15 s)
npm run dev:simulator                                    # live data every 5 s
npm run dev:frontend                                     # http://localhost:5173
```
Start the ML service **after** seeding (it trains from the seeded data). If you re-seed later, restart the backend (building IDs change).

### 6. Use it
Open **http://localhost:5173** and sign in:

| Role | Email | Password |
|---|---|---|
| Admin | `admin@campustwin.local` | `Admin@123` |
| Facility manager | `facility@campustwin.local` | `Facility@123` |
| Viewer (read-only) | `viewer@campustwin.local` | `Viewer@123` |

**Demo (3 minutes):** *What-If Simulator* -> **Start smart campus simulation**. A whole campus day replays; the system detects by itself the injected
**HVAC left on after closing (CSE labs)**, a **hostel water leak** and **unexpected high energy in the ECE block**, and shows alerts, red/yellow buildings in the
*Digital Twin*, new recommendations and refreshed forecasts. Then reduce HVAC by 10 % in the same page and compare before/after.
Afterwards `npm run seed` restores a clean dataset.

---
## Docker (optional)
```powershell
copy .env.example .env        # set JWT_SECRET (>= 32 random chars) and SIMULATOR_INGEST_API_KEY
docker compose up --build -d
docker compose --profile tools run --rm seed      # first time only
# open http://localhost:8080
```
Services: `mongo`, `backend`, `ml-service`, `simulator`, `frontend` (nginx -> backend), one-shot `seed`. **The Docker setup could not be built in the environment this project was developed in
(no Docker available) - see "Verification status".**

## Commands
| Command | What it does |
|---|---|
| `npm run seed` / `seed:validate-only` | (re)create the dataset / re-run data-quality checks |
| `npm run dev` | backend + simulator + frontend together (ML separately) |
| `npm test` | backend + simulator tests (needs MongoDB for the integration tests) |
| `cd ml-service; python -m pytest -q` | ML tests (`pip install -r requirements-dev.txt`) |
| `npm run typecheck` / `npm run build` | type-check / production build of all JS packages |
| `python -m src.train_prediction_model`, `python -m src.train_anomaly_model`, `python -m src.evaluate_models` (inside `ml-service`) | train / evaluate models from the command line |

## Troubleshooting
| Symptom | Fix |
|---|---|
| `MongooseServerSelectionError` / seed hangs | MongoDB is not running: start the *MongoDB* Windows service or the Docker container; check `MONGO_URI`. |
| Dashboard says "No live sensor data" | start the simulator (`npm run dev:simulator`) and check the backend is running. |
| Forecasts / recommendations show "ML service is not reachable" | start the ML service; it needs seeded data to train (`GET http://localhost:8000/health` shows model status). |
| `409 ... data is N hours old` from forecasts | data is stale: start the simulator or re-seed. |
| Login: "Internal server error" / CORS | use `http://localhost:5173` (both `localhost` and `127.0.0.1` are allowed by default). |
| 3D view blank | your browser/GPU needs WebGL; the rest of the page still works. |
| Port already in use | change `BACKEND_PORT` / `ML_SERVICE_PORT` / `SIMULATOR_CONTROL_PORT` in `.env` (and the matching URLs). |

## Verification status (honest summary)
**Verified by running it** (real MongoDB 8, Node 22, Python 3.12, headless Firefox): seed + validation; backend API; simulator -> ingestion -> live state -> anomaly -> alert -> recommendation chain;
ML training/forecasting/anomaly scoring/optimisation through the backend; the three demo faults; production builds of backend, simulator, frontend; **135 automated tests passing**; the web UI
rendering and logging in; the compiled backend refusing weak secrets in production.

**Not verified:** (1) the **3D scene** - the test browser had no WebGL, so only the graceful fallback was seen; (2) **Docker images/compose** - not buildable in the test environment (their steps were replayed manually);
(3) **Windows itself** - developed and tested on Linux; commands are standard Node/Python/PowerShell but untested on a Windows machine; (4) the full 3-minute **demo day through the browser UI** end to end
(its logic and the backend proxy were tested separately); (5) MongoDB 5/6 (tested on 8; `$dateToString` with timezone needs >= 5.0); (6) long-running behaviour (days), real IoT hardware / MQTT.
**Model honesty:** all ML metrics describe *simulated* data. On it, "same hour yesterday" beats the selected model in cross-validation for electricity; the UI shows this comparison. See docs/ARCHITECTURE.md section 5.
