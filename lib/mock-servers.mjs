// Local mock servers used by the demo tests. Everything listens on 127.0.0.1 only.
//   sink  (port 5682): records handoff / alert / mock-telegram calls
//   crm   (port 5681): simulated flaky CRM, behaviour chosen by the lead's email local part
import http from 'node:http';
import { fileURLToPath } from 'node:url';

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      try { resolve(raw ? JSON.parse(raw) : null); } catch { resolve({ _unparsed: raw }); }
    });
  });
}

function send(res, code, obj) {
  const s = JSON.stringify(obj);
  res.writeHead(code, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(s) });
  res.end(s);
}

export function startSink(port = 5682) {
  const state = { calls: [], ctl: { alertDown: false, handoffDown: false }, nextMessageId: 1 };
  const server = http.createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method === 'POST' && (path === '/handoff' || path === '/alert' || path === '/mock-telegram/sendMessage')) {
      const body = await readBody(req);
      const rec = { path, body, ts: Date.now() };
      if (path === '/alert' && state.ctl.alertDown) { rec.status = 503; state.calls.push(rec); return send(res, 503, { error: 'alert endpoint down (simulated)' }); }
      if (path === '/handoff' && state.ctl.handoffDown) { rec.status = 503; state.calls.push(rec); return send(res, 503, { error: 'handoff endpoint down (simulated)' }); }
      if (path === '/mock-telegram/sendMessage') {
        const chat = body && body.chat_id;
        if (chat === 666) { rec.status = 403; state.calls.push(rec); return send(res, 403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }); }
        if (typeof chat !== 'number') { rec.status = 400; state.calls.push(rec); return send(res, 400, { ok: false, error_code: 400, description: 'Bad Request: chat not found' }); }
        rec.status = 200; state.calls.push(rec);
        return send(res, 200, { ok: true, result: { message_id: state.nextMessageId++, chat: { id: chat }, text: body.text } });
      }
      rec.status = 200; state.calls.push(rec);
      return send(res, 200, { ok: true });
    }
    send(res, 404, { error: 'not found' });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ state, close: () => new Promise((r) => server.close(r)) , callsFor: (p) => state.calls.filter((c) => c.path === p), reset: () => { state.calls.length = 0; state.ctl.alertDown = false; state.ctl.handoffDown = false; } }));
  });
}

export function startCrm(port = 5681) {
  const state = { leads: [], byKey: new Map(), attempts: new Map(), calls: [] };
  const server = http.createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'POST' || path !== '/crm/leads') return send(res, 404, { error: 'not found' });
    const body = await readBody(req);
    const key = req.headers['idempotency-key'] || null;
    const email = body && typeof body.email === 'string' ? body.email : '';
    const local = email.split('@')[0];
    const n = (state.attempts.get(email) || 0) + 1;
    state.attempts.set(email, n);
    state.calls.push({ email, key, n });
    if (local.startsWith('down')) return send(res, 503, { error: 'CRM unavailable (simulated)' });
    if (local.startsWith('reject')) return send(res, 422, { error: 'CRM rejected the lead: invalid phone (simulated permanent error)' });
    if (local.startsWith('flaky2') && n <= 2) return send(res, 503, { error: 'CRM temporarily unavailable (simulated)' });
    if (local.startsWith('rate429') && n <= 1) return send(res, 429, { error: 'rate limited (simulated)' });
    if (key && state.byKey.has(key)) return send(res, 200, { id: state.byKey.get(key), idempotent_replay: true });
    const id = 'crm-' + (state.leads.length + 1);
    state.leads.push({ id, email, name: body.name, key });
    if (key) state.byKey.set(key, id);
    send(res, 201, { id });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ state, close: () => new Promise((r) => server.close(r)), reset: () => { state.leads.length = 0; state.byKey.clear(); state.attempts.clear(); state.calls.length = 0; } }));
  });
}

// Mock Airtable (port 5685), used by Demo G. Models only what the demo calls:
//   GET   /v0/:base/Sales?filterByFormula={Sale ID}='X'   list matching rows
//   POST  /v0/:base/Sales      {records:[{fields}]}        create rows
//   PATCH /v0/:base/Sales      {records:[{id, fields}]}    update rows; with performUpsert.fieldsToMergeOn=['Sale ID'] it creates-or-updates by Sale ID
// Failure control for tests: ctl.queue = [429, 503, ...] answers the next requests with those codes (one per request; 0 lets one request through),
// ctl.down = true answers every request with 503. Unknown field names get 422, like Airtable's UNKNOWN_FIELD_NAME.
// Behaviour is written from memory of Airtable's public REST API, not checked against a live base (see Demo G README).
const AT_FIELDS = new Set(['Email', 'Sale date', 'Amount', 'Currency', 'Product ID', 'Product name', 'Sale ID', 'Status']);
export function startAirtable(port = 5685) {
  const state = { records: [], calls: [], ctl: { queue: [], down: false }, nextId: 1 };
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const m = /^\/v0\/([^/]+)\/Sales$/.exec(u.pathname);
    if (!m) return send(res, 404, { error: { type: 'NOT_FOUND' } });
    const body = req.method === 'GET' ? null : await readBody(req);
    const rec = { method: req.method, auth: req.headers.authorization || null, query: u.search, body, ts: Date.now(), status: 0 };
    state.calls.push(rec);
    const fin = (code, obj) => { rec.status = code; return send(res, code, obj); };
    if (!rec.auth || !/^Bearer \S+/.test(rec.auth)) return fin(401, { error: { type: 'AUTHENTICATION_REQUIRED' } });
    if (state.ctl.queue.length && state.ctl.queue[0] === 0) state.ctl.queue.shift();   // 0 = let this request through
    else if (state.ctl.queue.length) { const code = state.ctl.queue.shift(); return fin(code, { error: { type: code === 429 ? 'RATE_LIMIT_REACHED' : 'SERVER_ERROR', message: 'simulated' } }); }
    if (state.ctl.down) return fin(503, { error: { type: 'SERVICE_UNAVAILABLE', message: 'Airtable down (simulated)' } });
    if (req.method === 'GET') {
      const f = /^\{Sale ID\}='([^']*)'$/.exec(u.searchParams.get('filterByFormula') || '');
      if (!f) return fin(422, { error: { type: 'INVALID_FILTER_BY_FORMULA' } });
      const hits = state.records.filter((r) => r.fields['Sale ID'] === f[1]).slice(0, Number(u.searchParams.get('maxRecords')) || 100);
      return fin(200, { records: hits });
    }
    const items = body && Array.isArray(body.records) ? body.records : null;
    if (!items || !items.length || items.length > 10) return fin(422, { error: { type: 'INVALID_REQUEST_BODY' } });
    for (const it of items) for (const k of Object.keys(it.fields || {})) if (!AT_FIELDS.has(k)) return fin(422, { error: { type: 'UNKNOWN_FIELD_NAME', message: `Unknown field name: "${k}"` } });
    if (req.method === 'POST') {
      const out = items.map((it) => { const r = { id: 'rec' + String(state.nextId++).padStart(6, '0'), createdTime: new Date().toISOString(), fields: { ...it.fields } }; state.records.push(r); return r; });
      return fin(200, { records: out });
    }
    if (req.method === 'PATCH' && body.performUpsert) {   // upsert: merge on the named field, create when no row matches (single-threaded here, so atomic)
      const on = body.performUpsert.fieldsToMergeOn;
      if (!Array.isArray(on) || on.length !== 1 || on[0] !== 'Sale ID') return fin(422, { error: { type: 'INVALID_REQUEST_BODY', message: 'fieldsToMergeOn must be ["Sale ID"] in this mock' } });
      const out = [], createdRecords = [], updatedRecords = [];
      for (const it of items) {
        let r = state.records.find((x) => x.fields['Sale ID'] === it.fields['Sale ID']);
        if (r) { Object.assign(r.fields, it.fields); updatedRecords.push(r.id); }
        else { r = { id: 'rec' + String(state.nextId++).padStart(6, '0'), createdTime: new Date().toISOString(), fields: { ...it.fields } }; state.records.push(r); createdRecords.push(r.id); }
        out.push(r);
      }
      return fin(200, { records: out, createdRecords, updatedRecords });
    }
    if (req.method === 'PATCH') {
      const out = [];
      for (const it of items) {
        const r = state.records.find((x) => x.id === it.id);
        if (!r) return fin(404, { error: { type: 'ROW_DOES_NOT_EXIST' } });
        Object.assign(r.fields, it.fields); out.push(r);
      }
      return fin(200, { records: out });
    }
    return fin(405, { error: { type: 'METHOD_NOT_ALLOWED' } });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve({ state, close: () => new Promise((r) => server.close(r)), callsBy: (method) => state.calls.filter((c) => c.method === method), reset: () => { state.records.length = 0; state.calls.length = 0; state.ctl.queue.length = 0; state.ctl.down = false; state.nextId = 1; } }));
  });
}

// Manual use: node lib/mock-servers.mjs  (keeps both mocks running until Ctrl+C)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startSink(); await startCrm();
  console.log('mock sink on 127.0.0.1:5682, mock CRM on 127.0.0.1:5681 (Ctrl+C to stop)');
}
