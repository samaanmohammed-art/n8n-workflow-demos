// Shared test helpers: HTTP calls against the running n8n and a pass-table printer.
export const N8N = process.env.N8N_BASE || 'http://127.0.0.1:5679';
const TIMEOUT_MS = 30000;

export async function call(method, path, body, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${N8N}/webhook/${path}`, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
      signal: ctl.signal,
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* leave json null; the raw text is returned */ }
    return { status: res.status, json, text };
  } finally { clearTimeout(t); }
}

export const post = (path, body, headers) => call('POST', path, body, headers);
export const get = (path) => call('GET', path);

// n8n registers webhooks a little after it starts listening, so retry for up to 60 s before giving up.
export async function requireN8n(path) {
  let last = '';
  for (let i = 0; i < 30; i++) {
    try {
      const r = await get(path);
      if (r.status !== 404) return;
      last = `webhook ${path} not registered (is the workflow imported and published? see RUNBOOK.md)`;
    } catch (e) {
      last = `cannot reach n8n at ${N8N}: ${e.message}`;
    }
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`${last}. Start it first: node lib/n8n.mjs deploy (RUNBOOK.md step 2).`);
}

export class Suite {
  constructor(title) { this.title = title; this.rows = []; }
  check(name, ok, detail = '') { this.rows.push({ name, ok: !!ok, detail: ok ? '' : String(detail) }); return !!ok; }
  report() {
    const w = Math.max(...this.rows.map((r) => r.name.length), 10);
    console.log(`\n${this.title}`);
    console.log(`${'#'.padEnd(4)}${'CHECK'.padEnd(w + 2)}RESULT`);
    this.rows.forEach((r, i) => console.log(`${String(i + 1).padEnd(4)}${r.name.padEnd(w + 2)}${r.ok ? 'PASS' : 'FAIL  ' + r.detail}`));
    const pass = this.rows.filter((r) => r.ok).length;
    console.log(`\n${this.title}: ${pass}/${this.rows.length} passed${pass === this.rows.length ? '' : '  <-- FAILURES'}`);
    return pass === this.rows.length;
  }
}
