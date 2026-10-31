// Local n8n lifecycle for the demos. Isolated data folder, loopback only, port 5679, no telemetry.
//   node lib/n8n.mjs deploy                      stop n8n, import + publish the 4 demo workflows, start n8n, wait until healthy
//   node lib/n8n.mjs deploy A=path/to/other.json same, but replace one demo (A, B or F) with another workflow file (used for the planted-defect runs)
//   node lib/n8n.mjs stop | status
// There is deliberately no bare "start": n8n 2.45 only registers webhooks of a published workflow when a publish event is pending,
// so a restart without re-importing leaves every webhook at 404. deploy always re-imports + publishes, then starts.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const demos = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BIN = join(demos, '.runtime/node_modules/n8n/bin/n8n');
const DATA = join(demos, '.n8n-data');
const PID = join(DATA, 'n8n.pid');
const LOG = join(DATA, 'n8n.log');
const PORT = 5679;
const BASE = `http://127.0.0.1:${PORT}`;
const WORKFLOWS = { A: ['A-faq/workflow.json', 'demoAfaq0000001'], B: ['B-intake/workflow.json', 'demoBintake000001'], F: ['F-telegram/workflow.json', 'demoFtelegram0001'] };

const env = {
  ...process.env,
  N8N_USER_FOLDER: DATA,
  N8N_PORT: String(PORT),
  N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_DIAGNOSTICS_ENABLED: 'false',
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
  N8N_TEMPLATES_ENABLED: 'false',
  N8N_HIRING_BANNER_ENABLED: 'false',
  N8N_SECURE_COOKIE: 'false',
  N8N_RUNNERS_BROKER_PORT: '5680',   // n8n's task-runner broker defaults to 5679, which is the port this runbook gives the editor/webhooks
  EXECUTIONS_DATA_SAVE_ON_ERROR: 'all',
  EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'all',
};

const cli = (args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 240000 });

const READY_PATHS = ['a-log', 'b-state', 'f-state'];
async function webhooksReady() {
  try {
    const rs = await Promise.all(READY_PATHS.map((p) => fetch(`${BASE}/webhook/${p}`, { signal: AbortSignal.timeout(5000) })));
    return rs.every((r) => r.status === 200);
  } catch { return false; }
}

async function healthy() {
  try { return (await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; }
}

export async function stop() {
  if (existsSync(PID)) {
    const pid = Number(readFileSync(PID, 'utf8'));
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    else { try { process.kill(-pid); } catch { /* already gone */ } }
    rmSync(PID, { force: true });
  }
  for (let i = 0; i < 30 && await healthy(); i++) await new Promise((r) => setTimeout(r, 500));
  if (await healthy()) throw new Error(`something still answers on ${BASE} after stop (another n8n? check port ${PORT})`);
}

export async function start() {
  if (await healthy()) { console.log('n8n already running on', BASE); return; }
  mkdirSync(DATA, { recursive: true });
  const out = openSync(LOG, 'a');
  const child = spawn(process.execPath, [BIN, 'start'], { env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  writeFileSync(PID, String(child.pid));
  child.unref();
  for (let i = 0; i < 180; i++) {
    if (await healthy() && await webhooksReady()) { console.log('n8n is up on', BASE, 'with all demo webhooks registered (log:', LOG + ')'); return; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`n8n did not become healthy with webhooks registered within 180 s; see ${LOG}`);
}

export async function deploy(overrides = {}) {
  await stop();
  rmSync(join(DATA, '.n8n'), { recursive: true, force: true });   // fresh database every deploy: re-importing over an old one left stale publish rows and 404 webhooks
  mkdirSync(DATA, { recursive: true });
  for (const [key, [file, id]] of Object.entries(WORKFLOWS)) {
    const path = overrides[key] ? resolve(overrides[key]) : join(demos, file);
    const imp = cli(['import:workflow', `--input=${path}`]);
    if (imp.status !== 0) throw new Error(`import failed for ${path}: ${(imp.stdout + imp.stderr).slice(-400)}`);
    const pub = cli(['publish:workflow', `--id=${id}`]);
    if (pub.status !== 0) throw new Error(`publish failed for ${id}: ${(pub.stdout + pub.stderr).slice(-400)}`);
    console.log(`imported + published ${key}: ${path}`);
  }
  await start();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'deploy') {
    const overrides = Object.fromEntries(rest.map((a) => a.split('=')));
    await deploy(overrides);
  } else if (cmd === 'stop') { await stop(); console.log('stopped'); }
  else if (cmd === 'status') console.log((await healthy()) ? `n8n healthy on ${BASE}` : 'n8n not running');
  else { console.error('usage: node lib/n8n.mjs deploy [A=file] [B=file] [F=file] | stop | status'); process.exit(2); }
}
