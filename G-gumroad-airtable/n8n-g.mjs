// Local n8n lifecycle for Demo G only (the shared lib/n8n.mjs is hard-wired to demos A, B, F and is left untouched).
//   node G-gumroad-airtable/n8n-g.mjs deploy [path/to/other.json]   stop n8n, import + publish the workflow, start n8n, wait until healthy
//   node G-gumroad-airtable/n8n-g.mjs stop | status
// Own port (5683, task-runner broker 5684) and own data folder (.runtime/n8n-data-g, gitignored), so it can run next to the other demos.
// n8n binary: demos/.runtime/node_modules/n8n (RUNBOOK install) if present, else the globally installed n8n, else N8N_BIN.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, openSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const demos = resolve(here, '..');
const globalRoot = () => { const r = spawnSync('npm', ['root', '-g'], { encoding: 'utf8', shell: true }); return (r.stdout || '').trim(); };
const candidates = [process.env.N8N_BIN, join(demos, '.runtime/node_modules/n8n/bin/n8n'), join(globalRoot() || '.', 'n8n/bin/n8n'), process.env.APPDATA && join(process.env.APPDATA, 'npm/node_modules/n8n/bin/n8n')].filter(Boolean);
const BIN = candidates.find((p) => existsSync(p));
if (!BIN) { console.error('no n8n found. Install per RUNBOOK.md step 1, or set N8N_BIN. Looked in:\n  ' + candidates.join('\n  ')); process.exit(1); }
const DATA = join(demos, '.runtime/n8n-data-g');
const PID = join(DATA, 'n8n.pid');
const LOG = join(DATA, 'n8n.log');
const PORT = 5683;
const BASE = `http://127.0.0.1:${PORT}`;
const WF_ID = 'demoGgumroad000001';

const env = {
  ...process.env,
  N8N_USER_FOLDER: DATA, N8N_PORT: String(PORT), N8N_LISTEN_ADDRESS: '127.0.0.1',
  N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_PERSONALIZATION_ENABLED: 'false',
  N8N_TEMPLATES_ENABLED: 'false', N8N_HIRING_BANNER_ENABLED: 'false', N8N_SECURE_COOKIE: 'false',
  N8N_RUNNERS_BROKER_PORT: '5684',
  EXECUTIONS_DATA_SAVE_ON_ERROR: 'all', EXECUTIONS_DATA_SAVE_ON_SUCCESS: 'all',
};
const cli = (args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8', timeout: 240000 });
const healthy = async () => { try { return (await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };
const webhooksReady = async () => { try { return (await fetch(`${BASE}/webhook/g-state`, { signal: AbortSignal.timeout(5000) })).status === 200; } catch { return false; } };

export async function stop() {
  if (existsSync(PID)) {
    const pid = Number(readFileSync(PID, 'utf8'));
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    else { try { process.kill(-pid); } catch { /* already gone */ } }
    rmSync(PID, { force: true });
  }
  for (let i = 0; i < 30 && await healthy(); i++) await new Promise((r) => setTimeout(r, 500));
  if (await healthy()) throw new Error(`something still answers on ${BASE} after stop`);
}

export async function start() {
  mkdirSync(DATA, { recursive: true });
  const out = openSync(LOG, 'a');
  const child = spawn(process.execPath, [BIN, 'start'], { env, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  writeFileSync(PID, String(child.pid));
  child.unref();
  for (let i = 0; i < 180; i++) {
    if (await healthy() && await webhooksReady()) { console.log('n8n (Demo G) is up on', BASE, 'n8n binary:', BIN, 'log:', LOG); return; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`n8n did not become healthy with the webhook registered within 180 s; see ${LOG}`);
}

export async function deploy(file) {
  await stop();
  rmSync(join(DATA, '.n8n'), { recursive: true, force: true });   // fresh database every deploy (same reason as lib/n8n.mjs)
  mkdirSync(DATA, { recursive: true });
  const path = file ? resolve(file) : join(here, 'workflow.json');
  const imp = cli(['import:workflow', `--input=${path}`]);
  if (imp.status !== 0) throw new Error(`import failed for ${path}: ${(imp.stdout + imp.stderr).slice(-400)}`);
  const pub = cli(['publish:workflow', `--id=${WF_ID}`]);
  if (pub.status !== 0) throw new Error(`publish failed: ${(pub.stdout + pub.stderr).slice(-400)}`);
  console.log('imported + published', path);
  await start();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, arg] = process.argv.slice(2);
  if (cmd === 'deploy') await deploy(arg);
  else if (cmd === 'stop') { await stop(); console.log('stopped'); }
  else if (cmd === 'status') console.log((await healthy()) ? `n8n (Demo G) healthy on ${BASE}` : 'n8n (Demo G) not running');
  else { console.error('usage: node G-gumroad-airtable/n8n-g.mjs deploy [file] | stop | status'); process.exit(2); }
}
