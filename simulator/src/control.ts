import http from 'http';
import { config } from './config';
import { SimulatorEngine } from './engine';
import { SCENARIOS, ScenarioId } from './scenarios';

export interface RuntimeStats {
  startedAt: number;
  lastTickAt: number | null;
  sent: number;
  failed: number;
  lastError: string | null;
}

type Json = Record<string, unknown>;

function readJson(req: http.IncomingMessage): Promise<Json> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 10_000) reject(new Error('Body too large'));
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Malformed JSON'));
      }
    });
  });
}

function send(res: http.ServerResponse, status: number, body: Json) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

/**
 * Small HTTP control API used by the backend (which exposes it to the UI).
 * All /control/* routes require the shared `x-api-key`.
 *   GET  /health
 *   GET  /control/status
 *   POST /control/demo/start | /control/demo/stop
 *   POST /control/inject  { scenario, durationMinutes }
 *   POST /control/clear
 */
export function createControlServer(engine: SimulatorEngine, stats: RuntimeStats, onDemoStart: () => void) {
  return http.createServer(async (req, res) => {
    try {
      const url = (req.url ?? '/').split('?')[0];
      if (req.method === 'GET' && url === '/health') return send(res, 200, { status: 'ok', uptimeSeconds: Math.round((Date.now() - stats.startedAt) / 1000) });
      if (!url.startsWith('/control/')) return send(res, 404, { error: 'Not found' });
      if (req.headers['x-api-key'] !== config.apiKey) return send(res, 401, { error: 'Invalid or missing x-api-key' });

      if (req.method === 'GET' && url === '/control/status') {
        return send(res, 200, {
          ...engine.status(),
          tickMs: config.tickMs,
          demoStepMs: config.demoStepMs,
          target: config.targetApi,
          lastTickAt: stats.lastTickAt ? new Date(stats.lastTickAt).toISOString() : null,
          sent: stats.sent,
          failed: stats.failed,
          lastError: stats.lastError,
          scenarios: Object.entries(SCENARIOS).map(([id, s]) => ({ id, ...s })),
        });
      }
      if (req.method === 'POST' && url === '/control/demo/start') {
        engine.startDemo();
        onDemoStart();
        return send(res, 200, { started: true, ...engine.status() });
      }
      if (req.method === 'POST' && url === '/control/demo/stop') {
        engine.stopDemo();
        return send(res, 200, { stopped: true, ...engine.status() });
      }
      if (req.method === 'POST' && url === '/control/inject') {
        const body = await readJson(req);
        const scenario = body.scenario as ScenarioId;
        const minutes = Number(body.durationMinutes ?? 30);
        if (!(scenario in SCENARIOS)) return send(res, 400, { error: `scenario must be one of: ${Object.keys(SCENARIOS).join(', ')}` });
        if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 240) return send(res, 400, { error: 'durationMinutes must be between 1 and 240' });
        if (engine.demo.active) return send(res, 409, { error: 'Stop the demo before injecting manual faults' });
        const a = engine.inject(scenario, minutes);
        return send(res, 200, { injected: true, scenario: a.scenario, buildingCode: a.buildingCode, durationMinutes: minutes });
      }
      if (req.method === 'POST' && url === '/control/clear') {
        engine.clear('manual');
        return send(res, 200, { cleared: true });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (e) {
      send(res, 400, { error: (e as Error).message });
    }
  });
}
