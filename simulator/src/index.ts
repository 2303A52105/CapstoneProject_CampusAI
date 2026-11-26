import { config } from './config'; // must be first: loads .env before the model reads CAMPUS_UTC_OFFSET_MINUTES
import { SimulatorEngine } from './engine';
import { postReadings } from './client';
import { createControlServer, RuntimeStats } from './control';

const engine = new SimulatorEngine();
const stats: RuntimeStats = { startedAt: Date.now(), lastTickAt: null, sent: 0, failed: 0, lastError: null };
let timer: NodeJS.Timeout | null = null;
let stopping = false;
let lastLoggedError = 0;

async function step() {
  const now = new Date();
  const inDemo = engine.demo.active;
  const records = inDemo ? engine.demoStep(now, config.demoStepMs) : engine.tick(now, config.tickMs / 60_000);
  if (records && records.length) {
    const r = await postReadings(records);
    stats.lastTickAt = Date.now();
    if (r.ok) {
      stats.sent += r.accepted;
      stats.lastError = null;
    } else {
      stats.failed += records.length;
      stats.lastError = r.error ?? 'unknown error';
      // log at most once per 30 s so a stopped backend does not flood the console
      if (Date.now() - lastLoggedError > 30_000) {
        console.warn(`[simulator] could not deliver readings to ${config.targetApi}: ${stats.lastError}`);
        lastLoggedError = Date.now();
      }
    }
    if (inDemo) {
      const s = engine.status();
      console.log(`[simulator] demo ${s.demo.virtualTime} (${s.demo.progressPct}%) events: ${s.demo.events.filter((e) => e.state === 'active').map((e) => e.scenario).join(',') || '-'}`);
    }
  } else if (inDemo && !engine.demo.active) {
    console.log('[simulator] demo day finished - back to live mode');
  }
  schedule();
}

function schedule() {
  if (stopping) return;
  timer = setTimeout(step, engine.demo.active ? config.demoStepMs : config.tickMs);
}

const server = createControlServer(engine, stats, () => {
  if (timer) clearTimeout(timer);
  console.log('[simulator] demo day started');
  void step();
});

server.listen(config.controlPort, () => {
  console.log(`[simulator] CampusTwin IoT simulator started`);
  console.log(`[simulator]   sending live readings to ${config.targetApi} every ${config.tickMs} ms`);
  console.log(`[simulator]   control API on http://localhost:${config.controlPort}`);
});
void step();

function shutdown() {
  stopping = true;
  if (timer) clearTimeout(timer);
  server.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
