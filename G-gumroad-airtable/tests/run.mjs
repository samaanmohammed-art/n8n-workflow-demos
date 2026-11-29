// Demo G test driver: synthetic Gumroad pings (form-encoded, as Gumroad sends them) through the RUNNING n8n workflow,
// against a mock Airtable and a mock alert endpoint. Nothing here touches a real Gumroad or Airtable account.
// Run: node G-gumroad-airtable/tests/run.mjs        (n8n for Demo G must be up: node G-gumroad-airtable/n8n-g.mjs deploy)
process.env.N8N_BASE = process.env.N8N_BASE || 'http://127.0.0.1:5683';
const { startSink, startAirtable } = await import('../../lib/mock-servers.mjs');
const { get, post, requireN8n, Suite, N8N } = await import('../../lib/testkit.mjs');

await requireN8n('g-state');
const sink = await startSink();
const at = await startAirtable();
const suite = new Suite('Demo G - Gumroad ping to Airtable (synthetic pings, real n8n, mock Airtable + mock alert)');

// Gumroad posts application/x-www-form-urlencoded and only checks for a 2xx.
async function ping(fields, { raw } = {}) {
  const body = raw !== undefined ? raw : new URLSearchParams(fields).toString();
  const t0 = Date.now();
  const res = await fetch(`${N8N}/webhook/g-ping`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let json = null; try { json = text ? JSON.parse(text) : null; } catch { /* keep null */ }
  return { status: res.status, json, text, ms: Date.now() - t0 };
}
const sale = (id, over = {}) => ({
  seller_id: 'seller_MOCK', product_id: 'prod_MOCK01', product_name: 'Synthetic Kit', email: 'Buyer@Example.test', price: '1999', currency: 'usd',
  sale_id: id, sale_timestamp: '2026-11-20T10:15:30Z', order_number: '123456', refunded: 'false', test: 'false', resource_name: 'sale',
  short_product_id: 'abc', 'url_params[source_url]': 'https%3A%2F%2Fexample.test', ...over,
});
const refund = (id, over = {}) => sale(id, { resource_name: 'refund', refunded: 'true', ...over });

// n8n saves workflow static data after the run ends, so wait until the done counter shows the ping.
let target = 0;
async function settle(n = 1) {
  target += n;
  for (let i = 0; i < 150; i++) {
    const s = (await get('g-state')).json;
    if (s && s.stats && s.stats.done >= target) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  return (await get('g-state')).json;
}
// A create is a plain POST or an upsert PATCH (performUpsert); an update is a PATCH without performUpsert.
const isCreate = (c) => c.status === 200 && (c.method === 'POST' || (c.method === 'PATCH' && c.body && c.body.performUpsert));
const isUpdate = (c) => c.status === 200 && c.method === 'PATCH' && c.body && !c.body.performUpsert;
const creates = () => at.state.calls.filter(isCreate).length;
const updates = () => at.state.calls.filter(isUpdate).length;
const rowsFor = (id) => at.state.records.filter((r) => r.fields['Sale ID'] === id);
const alerts = () => sink.callsFor('/alert');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  await post('g-reset', {});

  // 1. Happy path
  {
    const r = await ping(sale('FO8TXN-MOCK01aa=='));
    suite.check('happy path: ping acknowledged 200 accepted', r.status === 200 && r.json && r.json.status === 'accepted', r.text);
    await settle();
    const rows = rowsFor('FO8TXN-MOCK01aa==');
    const f = rows[0] && rows[0].fields;
    suite.check('happy path: exactly one row written', rows.length === 1, `rows=${rows.length}`);
    suite.check('happy path: all 8 fields correct (email lower-cased, amount 19.99, currency USD, status Paid)',
      f && f.Email === 'buyer@example.test' && f['Sale date'] === '2026-11-20T10:15:30.000Z' && f.Amount === 19.99 && f.Currency === 'USD' && f['Product ID'] === 'prod_MOCK01' && f['Product name'] === 'Synthetic Kit' && f['Sale ID'] === 'FO8TXN-MOCK01aa==' && f.Status === 'Paid', JSON.stringify(f));
    suite.check('happy path: no fields outside the 8 agreed columns', f && Object.keys(f).sort().join('|') === ['Amount', 'Currency', 'Email', 'Product ID', 'Product name', 'Sale ID', 'Sale date', 'Status'].sort().join('|'), JSON.stringify(f && Object.keys(f)));
    suite.check('happy path: Airtable calls were lookup GET then create (upsert), with a bearer token', at.state.calls.length === 2 && at.state.calls[0].method === 'GET' && isCreate(at.state.calls[1]) && at.state.calls.every((c) => c.auth && c.auth.startsWith('Bearer ')), JSON.stringify(at.state.calls.map((c) => c.method + ':' + c.status)));
    suite.check('happy path: no alert sent', alerts().length === 0, `alerts=${alerts().length}`);
  }

  // 2. Cents to decimal
  {
    const cases = [['1005', 10.05], ['5', 0.05], ['100', 1], ['0', 0], ['29', 0.29], ['123456789', 1234567.89]];
    for (const [cents, dec] of cases) {
      const id = `AMT-${cents}`;
      await ping(sale(id, { price: cents })); await settle();
      const f = rowsFor(id)[0] && rowsFor(id)[0].fields;
      suite.check(`cents ${cents} -> Amount ${dec}`, f && f.Amount === dec, JSON.stringify(f && f.Amount));
    }
    await ping(sale('AMT-EUR', { currency: 'eur', price: '500' })); await settle();
    const f = rowsFor('AMT-EUR')[0].fields;
    suite.check('currency eur, price 500 -> Amount 5 and Currency EUR (Gumroad says price is always USD cents; see README)', f.Amount === 5 && f.Currency === 'EUR', JSON.stringify(f));
  }

  // 3. Duplicate replay
  {
    const id = 'DUP-1';
    const posts0 = creates();
    for (let i = 0; i < 3; i++) { const r = await ping(sale(id, { retry_count: i ? String(i) : '' })); await settle(); if (r.status !== 200) suite.check('replay answered 200', false, r.text); }
    suite.check('replay x3 of one sale: still exactly one row', rowsFor(id).length === 1, `rows=${rowsFor(id).length}`);
    suite.check('replay x3: Airtable saw exactly one create', creates() - posts0 === 1, `creates=${creates() - posts0}`);
    const s = (await get('g-state')).json;
    suite.check('replay x3: stats count 2 duplicates for this sale', s.stats.duplicates === 2, JSON.stringify(s.stats));
  }

  // 4. Refunds
  {
    const patches = updates;
    await ping(sale('REF-1')); await settle();
    const p0 = patches();
    const r = await ping(refund('REF-1')); await settle();
    suite.check('refund of a known sale: acknowledged', r.status === 200, r.text);
    suite.check('refund of a known sale: same row now Refunded, amount untouched, one row', rowsFor('REF-1').length === 1 && rowsFor('REF-1')[0].fields.Status === 'Refunded' && rowsFor('REF-1')[0].fields.Amount === 19.99, JSON.stringify(rowsFor('REF-1')));
    suite.check('refund of a known sale: exactly one PATCH, no new create', patches() - p0 === 1, `patches=${patches() - p0}`);
    await ping(refund('REF-1')); await settle();
    suite.check('refund replayed: no second PATCH, still one row', patches() - p0 === 1 && rowsFor('REF-1').length === 1, `patches=${patches() - p0}`);

    await ping(refund('REF-2', { email: 'late@example.test' })); await settle();
    suite.check('refund for a sale not in the table: row created as Refunded', rowsFor('REF-2').length === 1 && rowsFor('REF-2')[0].fields.Status === 'Refunded' && rowsFor('REF-2')[0].fields.Email === 'late@example.test', JSON.stringify(rowsFor('REF-2')));

  }
  {
    // refund arrives BEFORE its sale (Gumroad: ordering is not guaranteed)
    await ping(refund('REF-4')); await settle();
    const before = creates();
    await ping(sale('REF-4')); await settle();
    suite.check('refund before sale: late sale ping does not create a second row', rowsFor('REF-4').length === 1 && creates() === before, `rows=${rowsFor('REF-4').length}`);
    suite.check('refund before sale: status stays Refunded (sale ping does not flip it back to Paid)', rowsFor('REF-4')[0].fields.Status === 'Refunded', rowsFor('REF-4')[0].fields.Status);
    await ping(sale('REF-5', { refunded: 'true' })); await settle();
    suite.check('sale ping that already says refunded=true: created as Refunded', rowsFor('REF-5').length === 1 && rowsFor('REF-5')[0].fields.Status === 'Refunded', JSON.stringify(rowsFor('REF-5')));
    // refund PATCH hits a 503 once, lookup passes
    await ping(sale('REF-6')); await settle();
    at.state.ctl.queue.push(0, 503);
    const r = await ping(refund('REF-6')); await settle();
    suite.check('refund PATCH answered 503 once: retried, row ends Refunded, no dead-letter', rowsFor('REF-6')[0].fields.Status === 'Refunded' && (await get('g-state')).json.dead_letter.length === 0 && r.status === 200, JSON.stringify(rowsFor('REF-6')));
  }

  // 5. Retry with backoff
  {
    const callsBefore = at.state.calls.length;
    at.state.ctl.queue.push(429);
    const t0 = Date.now();
    await ping(sale('RETRY-429')); await settle();
    const mine = at.state.calls.slice(callsBefore);
    suite.check('Airtable 429 then success: row written once', rowsFor('RETRY-429').length === 1 && rowsFor('RETRY-429')[0].fields.Status === 'Paid', JSON.stringify(rowsFor('RETRY-429')));
    suite.check('Airtable 429: calls were GET 429, GET 200, upsert PATCH 200', mine.map((c) => c.method + c.status).join(',') === 'GET429,GET200,PATCH200', mine.map((c) => c.method + c.status).join(','));
    suite.check('Airtable 429: waited before retrying (backoff, not a hot loop)', mine.length >= 2 && mine[1].ts - mine[0].ts >= 200, `gap=${mine[1] && mine[0] ? mine[1].ts - mine[0].ts : 'n/a'} ms`);

    const c2 = at.state.calls.length;
    at.state.ctl.queue.push(503, 503, 500);
    await ping(sale('RETRY-5XX')); await settle();
    const m2 = at.state.calls.slice(c2);
    suite.check('Airtable 503, 503, 500 then success: written once, backoff grows', rowsFor('RETRY-5XX').length === 1 && m2.length >= 5 && (m2[2].ts - m2[1].ts) > (m2[1].ts - m2[0].ts), `calls=${m2.map((c) => c.method + c.status).join(',')} gaps=${m2.slice(1).map((c, i) => c.ts - m2[i].ts).join('/')}`);
    suite.check('transient failures that recover: nothing dead-lettered, no alert', (await get('g-state')).json.dead_letter.length === 0 && alerts().length === 0, `dead=${(await get('g-state')).json.dead_letter.length} alerts=${alerts().length}`);
  }

  // 6. Airtable down: acknowledge first, dead-letter, alert
  {
    at.state.ctl.down = true;
    const c0 = at.state.calls.length;
    const t0 = Date.now();
    const r = await ping(sale('DEAD-1', { email: 'dead1@example.test' }));
    const ackMs = Date.now() - t0;
    suite.check('Airtable down: Gumroad still gets its 2xx fast (under 1.5 s; Gumroad allows 5 s)', r.status === 200 && ackMs < 1500, `status=${r.status} ack=${ackMs} ms`);
    const s = await settle();
    const d = s.dead_letter.find((x) => x.sale_id === 'DEAD-1');
    suite.check('Airtable down: dead-letter row kept with payload, reason, attempts', d && d.reason === 'retries_exhausted' && d.attempts === 4 && d.last_status === 503 && d.payload && d.payload.email === 'dead1@example.test' && d.payload.sale_id === 'DEAD-1', JSON.stringify(d));
    suite.check('Airtable down: exactly 4 attempts were made', at.state.calls.length - c0 === 4, `calls=${at.state.calls.length - c0}`);
    const a = alerts().filter((x) => x.body && x.body.sale_id === 'DEAD-1');
    suite.check('Airtable down: one alert received, naming the sale and the reason', a.length === 1 && a[0].body.kind === 'dead_letter' && a[0].body.reason === 'retries_exhausted' && /DEAD-1/.test(a[0].body.text), JSON.stringify(a.map((x) => x.body)));
    suite.check('Airtable down: alert delivery recorded true on the dead-letter row', d && d.alert_delivered === true, JSON.stringify(d));
    suite.check('Airtable down: no row exists (nothing half-written)', rowsFor('DEAD-1').length === 0, `rows=${rowsFor('DEAD-1').length}`);

    // alert endpoint also down: still dead-lettered, failure of the alert is recorded, not hidden
    sink.state.ctl.alertDown = true;
    await ping(sale('DEAD-2')); const s2 = await settle();
    sink.state.ctl.alertDown = false;
    const d2 = s2.dead_letter.find((x) => x.sale_id === 'DEAD-2');
    suite.check('alert endpoint down too: still dead-lettered and alert_delivered=false is recorded (not silent)', d2 && d2.alert_delivered === false, JSON.stringify(d2));

    // recovery: same ping replayed after Airtable is back is NOT treated as seen
    at.state.ctl.down = false;
    await ping(sale('DEAD-1', { email: 'dead1@example.test' })); await settle();
    suite.check('after recovery: replaying the dead-lettered ping writes the row', rowsFor('DEAD-1').length === 1 && rowsFor('DEAD-1')[0].fields.Status === 'Paid', `rows=${rowsFor('DEAD-1').length}`);
  }

  // 7. Permanent Airtable error: no retry, dead-letter + alert
  {
    // 401 is not queued by the mock, so use a 422 by sending a field the table does not have is impossible from outside;
    // instead use 401/403-class: queue 422 on the lookup.
    const c0 = at.state.calls.length, a0 = alerts().length;
    at.state.ctl.queue.push(422);
    await ping(sale('PERM-1')); const s = await settle();
    const d = s.dead_letter.find((x) => x.sale_id === 'PERM-1');
    suite.check('permanent 422 from Airtable: not retried (1 call), dead-lettered as permanent_error_422', at.state.calls.length - c0 === 1 && d && d.reason === 'permanent_error_422', `calls=${at.state.calls.length - c0} ${JSON.stringify(d)}`);
    suite.check('permanent 422: alert sent', alerts().length - a0 === 1, `alerts=${alerts().length - a0}`);
  }

  // 8. Bad input
  {
    const bads = [
      ['no sale_id', sale('x', { sale_id: '' }), 'sale_id'],
      ['sale_id missing entirely', (() => { const o = sale('x'); delete o.sale_id; return o; })(), 'sale_id'],
      ['bad email (no @)', sale('BAD-1', { email: 'not-an-email' }), 'email'],
      ['bad email (no TLD)', sale('BAD-2', { email: 'a@b' }), 'email'],
      ['email missing', sale('BAD-3', { email: '' }), 'email'],
      ['price not a number', sale('BAD-4', { price: 'abc' }), 'price'],
      ['price with decimals (Gumroad sends whole cents)', sale('BAD-5', { price: '4.99' }), 'price'],
      ['sale_id with a quote (formula injection attempt)', sale("x'),1=1,('"), 'sale_id'],
      ['unparseable sale_timestamp', sale('BAD-6', { sale_timestamp: 'yesterday-ish' }), 'sale_timestamp'],
    ];
    for (const [label, fields, field] of bads) {
      const c0 = at.state.calls.length, a0 = alerts().length;
      const r = await ping(fields); await settle();
      const ok = r.status === 400 && r.json && r.json.status === 'rejected' && r.json.errors.some((e) => e.field === field) && at.state.calls.length === c0 && alerts().length - a0 === 1;
      suite.check(`bad input (${label}): 400 naming ${field}, 1 alert, Airtable untouched`, ok, `status=${r.status} calls=${at.state.calls.length - c0} alerts=${alerts().length - a0} ${r.text.slice(0, 120)}`);
    }
    const c0 = at.state.calls.length, a0 = alerts().length;
    const empty = await ping(null, { raw: '' }); await settle();
    suite.check('bad input (empty body): 4xx, 1 alert, Airtable untouched', empty.status >= 400 && empty.status < 500 && at.state.calls.length === c0 && alerts().length - a0 === 1, `status=${empty.status} alerts=${alerts().length - a0}`);
    const s = (await get('g-state')).json;
    suite.check('stats count the 10 rejected pings', s.stats.rejected === 10, JSON.stringify(s.stats));
  }

  // 9. Pings that are acknowledged but deliberately not written
  {
    const c0 = at.state.calls.length, a0 = alerts().length;
    const t = await ping(sale('TEST-1', { test: 'true' })); await settle();
    suite.check('test ping (test=true): 200 ignored, nothing written, no alert', t.status === 200 && t.json.status === 'ignored' && at.state.calls.length === c0 && alerts().length === a0 && rowsFor('TEST-1').length === 0, t.text);
    const d = await ping(sale('DISP-1', { resource_name: 'dispute' })); await settle();
    suite.check('resource_name=dispute: 200 ignored (not handled), nothing written', d.status === 200 && d.json.status === 'ignored' && rowsFor('DISP-1').length === 0 && at.state.calls.length === c0, d.text);
  }

  // 10. Gumroad extras and JSON
  {
    const r = await ping(sale('EXTRA-1', { 'variants[Size]': 'large', 'custom_fields[name]': 'x y', affiliate: 'aff@example.test', quantity: '2', license_key: 'KEY-1', is_gift_receiver_purchase: 'false' })); await settle();
    suite.check('extra Gumroad fields (variants, custom_fields, affiliate, license_key) are accepted and do not leak into the row', r.status === 200 && rowsFor('EXTRA-1').length === 1 && Object.keys(rowsFor('EXTRA-1')[0].fields).length === 8, JSON.stringify(rowsFor('EXTRA-1')));
    const t = Date.now();
    const j = await post('g-ping', sale('JSON-1')); await settle();
    suite.check('a JSON body (not Gumroad format) also works and writes the row', j.status === 200 && rowsFor('JSON-1').length === 1, j.text);
  }

  // 11. Concurrent identical pings (at-least-once delivery can deliver two copies at the same moment)
  {
    const before = at.state.records.length;
    await Promise.all([ping(sale('CONC-1')), ping(sale('CONC-1')), ping(sale('CONC-1'))]);
    await sleep(3500);
    const sNow = (await get('g-state')).json;
    target = sNow.stats.done;   // resync: parallel runs can overwrite each other's counter updates (see README limits)
    suite.check('3 identical pings at the same instant: exactly one row (Airtable lookup race)', rowsFor('CONC-1').length === 1, `rows=${rowsFor('CONC-1').length}`);
  }

  // Totals
  {
    const s = (await get('g-state')).json;
    const ids = at.state.records.map((r) => r.fields['Sale ID']);
    suite.check('no Sale ID appears twice in the whole table', new Set(ids).size === ids.length, `rows=${ids.length} unique=${new Set(ids).size}`);
    suite.check('no Airtable call ever went out without the bearer token', at.state.calls.every((c) => c.auth && c.auth.startsWith('Bearer ')), 'missing auth');
    suite.check('every Airtable write used only the 8 agreed field names (mock answers 422 UNKNOWN_FIELD_NAME on any other; only the one queued 422 is allowed)', at.state.calls.filter((c) => c.status === 422).length === 1, `422s=${at.state.calls.filter((c) => c.status === 422).length}`);
  }
} finally {
  await sink.close();
  await at.close();
}
process.exit(suite.report() ? 0 : 1);
