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

// Manual use: node lib/mock-servers.mjs  (keeps both mocks running until Ctrl+C)
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await startSink(); await startCrm();
  console.log('mock sink on 127.0.0.1:5682, mock CRM on 127.0.0.1:5681 (Ctrl+C to stop)');
}
