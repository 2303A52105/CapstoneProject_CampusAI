# Phase 2 — Seed Data

This document describes the synthetic campus dataset generated for CampusTwin AI,
how it was built, and how to run/verify it. It does not change anything from
Phase 1 — no schemas, architecture, or collections were redesigned.

## What gets created

Running the seed script populates six collections that Phase 2 owns:

| Collection | Count | Notes |
|---|---|---|
| `Building` | 8 | Administration, CSE/Engineering, ECE, Mechanical, Library, Auditorium, Cafeteria, Hostel |
| `Room` | 56 | Classrooms, labs, offices, hostel rooms, common areas, etc. |
| `Sensor` | 68 | energy_meter, hvac, lighting, temperature, humidity, occupancy, co2, water_flow, water_tank_level, solar_inverter |
| `SensorReading` | 45,696 | 7 days, 15-minute resolution, per sensor |
| `EnergyConsumption` | 1,344 | Hourly rollup per building (8 buildings × 168 hours) |
| `WaterConsumption` | 336 | Hourly rollup for the 2 buildings with water sensors (Hostel, Cafeteria) |

`User`, `Anomaly`, `Recommendation`, `Prediction`, `Simulation`, and `Alert`
are **not** touched by this seed — those belong to later phases (auth,
anomaly-detection service, recommendation engine).

## Why 15-minute resolution, not 5-second

The simulator (Phase 4) will tick every few seconds in real time. Generating
7 days of history at that resolution would mean ~750k+ documents per sensor
and take a long time to seed on every fresh install. 15-minute intervals
(672 samples/sensor, 45,696 total) still capture every pattern the ML/anomaly
phases need — diurnal cycles, weekday/weekend shifts, ramp-up/down, injected
anomalies — while staying fast to seed and easy to work with in development.

## How the data is causally generated (not random)

Everything derives from a small number of shared building-level quantities
computed per 15-minute tick, in this order:

1. **Outdoor climate** (`lib/climate.ts`) — a shared daily temperature curve
   (~24.5°C pre-dawn to ~34.5°C mid-afternoon, Chennai-like), humidity
   (inversely related to temperature), and solar irradiance (bell curve,
   zero at night), with a small day-to-day "weather" offset so no two days
   are identical.
2. **Occupancy** (`lib/occupancy.ts`) — each building has an
   `occupancyPattern` (academic / lab_heavy / library / residential /
   foodservice / event_venue). This produces a 0–1 **presence** fraction
   used directly for the occupancy sensor readings.
3. **Activity** (`lib/occupancy.ts`, `activityFraction`) — for every pattern
   except `residential` this equals presence. For the **hostel**, presence
   and activity diverge sharply: students are physically present (and
   sleeping) at night, but not using lights or water then. `activityFraction`
   gives a separate curve (low overnight, peaks during the morning/evening
   routine windows) that actually drives lighting/water/equipment demand,
   while the occupancy *sensor* still reports the (correctly high) headcount.
4. **Energy derivation** (`lib/energyModel.ts`) — HVAC power scales with
   both activity and how far outdoor temperature is from a 24°C setpoint;
   lighting scales with activity and gets a daylight discount; equipment
   (labs/workshops/kitchen) scales with activity; total building power =
   baseload + HVAC + lighting + equipment; solar generation scales with
   irradiance and installed capacity (only Admin and Library have solar).
5. **Water** — flow rate scales with activity for buildings with a water
   profile (Hostel, Cafeteria); tank level (Hostel only) drains proportional
   to cumulative flow and "refills" once below 25%, mimicking an automatic pump.

Every sensor in a building samples from these same shared quantities (with
small independent noise per sensor), which is what keeps e.g. a building's
main energy meter, its HVAC sub-meter, and its occupancy sensor consistent
with each other.

## Injected anomalies

Four events are injected as **genuine value overrides**, not a flag field —
there is no `isAnomaly` boolean anywhere. The anomaly-detection model
(Phase 6) is meant to find these the same way it would find a real one.

| Event | Building | What happens |
|---|---|---|
| HVAC left on overnight | CSE (Computer Lab 2) | HVAC forced to ~55% of rated capacity for 3 hours at 1–4 AM despite the building being empty |
| Water leak | Hostel | Water flow jumps to ~2.4× normal for 3 hours overnight |
| Unexplained night load | Mechanical Block | Total electricity draw ~1.9× normal for ~1.5 hours late at night |
| HVAC/temperature fault | ECE | HVAC runs harder but room temperature stays ~8°C above normal for 2 hours — a "fault", not effective cooling |

All four together affect ~90 of the 45,696 readings (~0.2% of the dataset) —
a small, controlled fraction, concentrated in a few sensors/windows so the
rest of the week is clean baseline data.

## Assumptions made (flagged for visibility)

- **Sensor-to-room coverage is partial by design.** Not all 56 rooms have a
  dedicated sensor (that would need 500+ sensors for full coverage). Each
  building has 1–2 representative occupancy/temperature sensors in its
  busiest rooms, matching how a real retrofit deployment would actually be
  metered.
- **A building's main energy/HVAC/lighting sensor represents the whole
  building; a second "sub-meter" sensor (where present, e.g. CSE Computer
  Lab 2) is scaled as a fixed ~30% share of the building total**, not an
  independent measurement. This is realistic (a sub-meter is a fraction of
  the main meter) but is a simplification versus fully independent metering.
- **Water and solar are only modelled where it made sense**: water sensors
  on Hostel and Cafeteria only (the two buildings with meaningful domestic
  water use); solar only on Administration and Library (chosen as the
  rooftop-solar buildings — the schema's `hasSolar` flag drives this, not a
  new field).
- **`avgOccupancy` in `EnergyConsumption` rollups is the average of that
  building's occupancy sensor value(s)**, not literally every person on
  campus — since occupancy sensors only cover a sample of rooms per building
  (see above), this is a proxy for occupancy level, not a hard headcount.
- **A root-level `package.json`/`tsconfig.json` was added** (previously none
  existed anywhere in the repo). This isn't a schema or architecture change —
  it's the minimum tooling needed to run a TypeScript seed script that
  imports the existing Mongoose models. `mongoose` and `dotenv` are shared
  there so both `backend/src/models` and `database/seed` resolve them
  through Node's normal (upward) module resolution. Backend's own
  `package.json` in Phase 3 can supersede this once the API service exists.

## Environment variables used

From `.env` (or `.env.example` if no `.env` exists yet — a warning is printed):

- `MONGO_URI` — defaults to `mongodb://localhost:27017/campustwin`
- `ELECTRICITY_RATE_INR_PER_KWH` — defaults to 8, used for `costInr` in energy rollups
- `WATER_RATE_INR_PER_KL` — read but not yet used in Phase 2 (water cost isn't part of the current schema's `WaterConsumption` fields)
- `GRID_CO2_KG_PER_KWH` — read but not used until Phase 6/7 (recommendation engine)

No secrets are hardcoded; nothing in `.env.example` was changed.

## Running the seed

```bash
# from the repo root
npm install        # first time only — installs mongoose, dotenv, tsx, typescript
npm run seed
```

The script:
1. Connects to MongoDB (`MONGO_URI`).
2. Clears only the 6 collections it owns (see table above) — safe to re-run.
3. Inserts buildings → rooms → sensors, preserving references throughout.
4. Generates all 45,696 readings in memory, then inserts them in batches of 5,000.
5. Aggregates the same in-memory readings into hourly `EnergyConsumption` /
   `WaterConsumption` rollups (so rollups can never contradict the readings
   they're derived from).
6. Runs the data-quality validation suite (see below) and prints a pass/fail summary.
7. Disconnects and exits (exit code 0 if validation passed, 1 if not).

Because the seed clears its owned collections before inserting, running it
multiple times **replaces** the dataset rather than duplicating it.

## Verifying the seeded data

```bash
npm run seed:validate-only
```

Runs the same validation suite against whatever is currently in the
database, without re-seeding. Checks include: building/room/sensor counts
match the campus definition (and meet the 30-room/50-sensor minimums);
every room/sensor/reading references a document that actually exists;
sensor readings span the intended ~7 days; no negative values anywhere;
injected anomalies are a small minority of the dataset (<2%); and
consumption rollups exist.

You can also spot-check directly in `mongosh`:

```js
use campustwin
db.buildings.find({}, { name: 1, code: 1, currentStatus: 1 })
db.sensorreadings.countDocuments()
db.energyconsumptions.find({ building: ObjectId("...") }).sort({ hourStart: -1 }).limit(5)
```

---
## Changes made to the seed in the integrated release
Found while integrating and testing against a real MongoDB (Phase 2 itself had only been dry-run):
* **Timezone fix:** hours are now bucketed in **UTC** (rollup keys) and diurnal behaviour uses an explicit **campus clock** (`CAMPUS_UTC_OFFSET_MINUTES`, default IST). Previously machine-local time was used, which on an IST machine put rollup buckets 30 minutes off from the backend's.
* The per-tick logic was extracted into `generateTick()` so the live simulator reuses the exact same causal model.
* Auditorium events are on a fixed weekly calendar (Wed afternoon seminar, Sat evening function) instead of fixed day-indices.
* Rollup `costInr` is the cost of **grid** energy (consumption minus solar). Solar sensors carry `metadata.ratedKw`.
* The seed also clears **derived** collections (Anomaly, Recommendation, Prediction, Alert) because re-seeding creates new building IDs and would orphan them.
* The "<2 % outliers" validation (which actually counted CO2 ppm and headcounts) was replaced by per-category range checks and a robust hour-of-day outlier-rate check.
* The seed does not create users; the backend creates the admin (and demo users) on first start.
