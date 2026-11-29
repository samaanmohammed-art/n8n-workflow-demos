// Generates G-gumroad-airtable/workflow.json (and planted-defect variants).
// Usage: node build.mjs | node build.mjs --plant retry-off | --plant dedup-off | --plant cents-off
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { node, webhook, code, respond, sticky, connections, workflow } from '../lib/wf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plantIdx = process.argv.indexOf('--plant');
const plant = plantIdx > -1 ? process.argv[plantIdx + 1] : null;
if (plant && !['retry-off', 'dedup-off', 'cents-off'].includes(plant)) { console.error('unknown --plant', plant); process.exit(2); }

const MAX_ATTEMPTS = plant === 'retry-off' ? 1 : 4;   // PLANTED DEFECT when retry-off: no retries
const BASE_DELAY_S = 0.25;                              // backoff 0.25, 0.5, 1.0 s (demo-sized; Airtable asks for 30 s after a 429, so use 30 s in production)
const AIRTABLE = 'http://127.0.0.1:5685/v0/appMOCKBASE000001/Sales';   // mock only; a real base id and table go here
const ALERT = 'http://127.0.0.1:5682/alert';

const validateCode = `
const sd = $getWorkflowStaticData('global');
sd.dead = sd.dead || [];
sd.stats = sd.stats || { received: 0, done: 0, created: 0, refunded_updates: 0, duplicates: 0, rejected: 0, ignored: 0, dead_lettered: 0 };
sd.stats.received++;
const req = $input.first().json;
const body = req.body;
const str = (v) => (typeof v === 'string' ? v.trim() : (typeof v === 'number' ? String(v) : ''));
const done = (route, http_code, response, extra = {}) => {
  if (route !== 'process') { sd.stats.done++; if (route === 'reject') sd.stats.rejected++; if (route === 'ignore') sd.stats.ignored++; }
  return [{ json: { route, http_code, response, ...extra } }];
};
if (!body || typeof body !== 'object' || Array.isArray(body)) return done('reject', 400, { status: 'rejected', errors: [{ field: 'body', problem: 'form fields or JSON object required' }] }, { alert_text: 'Gumroad ping REJECTED: body missing or not parseable', errors: [{ field: 'body' }] });
// Gumroad: test pings and test events carry test=true. They reuse a real sale_id, so writing them would block the real sale. Acknowledge and skip.
if (str(body.test).toLowerCase() === 'true') return done('ignore', 200, { status: 'ignored', reason: 'test ping' });
const resourceRaw = str(body.resource_name).toLowerCase();
const refundedFlag = str(body.refunded).toLowerCase() === 'true';
const resource = resourceRaw || (refundedFlag ? 'refund' : 'sale');
if (resource !== 'sale' && resource !== 'refund') return done('ignore', 200, { status: 'ignored', reason: 'resource_name ' + resource.slice(0, 40) + ' is not handled' });
const errors = [];
const saleId = str(body.sale_id);
if (!saleId) errors.push({ field: 'sale_id', problem: 'required' });
else if (!/^[A-Za-z0-9_=.\\-]{1,64}$/.test(saleId)) errors.push({ field: 'sale_id', problem: 'only letters, digits, _ = . - and at most 64 characters' });
const email = str(body.email).toLowerCase();
if (!email) errors.push({ field: 'email', problem: 'required' });
else if (email.length > 254 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(email)) errors.push({ field: 'email', problem: 'not a valid email address' });
const priceRaw = str(body.price);
if (!/^[0-9]{1,9}$/.test(priceRaw)) errors.push({ field: 'price', problem: 'required, whole number of cents' });
let saleDate = null;
if (str(body.sale_timestamp)) {
  const t = Date.parse(str(body.sale_timestamp));
  if (Number.isNaN(t)) errors.push({ field: 'sale_timestamp', problem: 'not a parseable date' }); else saleDate = new Date(t).toISOString();
}
if (errors.length) {
  return done('reject', 400, { status: 'rejected', errors }, { alert_text: 'Gumroad ping REJECTED (' + errors.map((e) => e.field).join(', ') + '); sale_id=' + (saleId || '(none)').slice(0, 40), errors });
}
// cents -> decimal, integer maths first so 1005 is 10.05 and 5 is 0.05
const amount = ${plant === 'cents-off' ? 'parseInt(priceRaw, 10)   // PLANTED DEFECT: cents written as if they were dollars' : 'Math.round(parseInt(priceRaw, 10)) / 100'};
const kind = (resource === 'refund' || refundedFlag) ? 'refund' : 'sale';
const status = kind === 'refund' ? 'Refunded' : 'Paid';
const fields = { 'Email': email, 'Sale date': saleDate || new Date().toISOString(), 'Amount': amount, 'Currency': str(body.currency).toUpperCase().slice(0, 8), 'Sale ID': saleId, 'Status': status };
if (str(body.product_id)) fields['Product ID'] = str(body.product_id).slice(0, 80);
if (str(body.product_name)) fields['Product name'] = str(body.product_name).slice(0, 200);
if (!fields.Currency) delete fields.Currency;
// Step plan: look the sale up first, then create or update. ${plant === 'dedup-off' ? 'PLANTED DEFECT: a sale ping skips the lookup and always creates.' : ''}
const step = ${plant === 'dedup-off' ? "kind === 'sale' ? 'create' : 'lookup'" : "'lookup'"};
return done('process', 200, { status: 'accepted', sale_id: saleId, kind }, { job: { saleId, kind, fields, step, attempt: 0, max_attempts: ${MAX_ATTEMPTS}, base_delay_s: ${BASE_DELAY_S}, rec_id: null, attempts_total: 0, raw: { sale_id: saleId, email, price: priceRaw, resource_name: resource, product_id: str(body.product_id), product_name: str(body.product_name), currency: str(body.currency), sale_timestamp: str(body.sale_timestamp), refunded: refundedFlag } } });
`;

const createCall = plant === 'dedup-off'
  ? `// PLANTED DEFECT: plain create, no upsert.
  method = 'POST'; url = '${AIRTABLE}'; body = { records: [{ fields: job.fields }], typecast: true };`
  : `method = 'PATCH'; url = '${AIRTABLE}'; body = { performUpsert: { fieldsToMergeOn: ['Sale ID'] }, records: [{ fields: job.fields }], typecast: true };`;

const prepareCode = `
const j = $input.first().json.job;
const job = { ...j, attempt: (j.attempt || 0) + 1, attempts_total: (j.attempts_total || 0) + 1 };
let method = 'GET', url, body = null;
if (job.step === 'lookup') {
  url = '${AIRTABLE}?maxRecords=2&filterByFormula=' + encodeURIComponent("{Sale ID}='" + job.saleId + "'");
} else if (job.step === 'create') {
  // Create = upsert merged on Sale ID, so two copies of one ping arriving at the same moment still end as one row.
  ${createCall}
} else {
  method = 'PATCH'; url = '${AIRTABLE}'; body = { records: [{ id: job.rec_id, fields: { Status: 'Refunded' } }] };
}
return [{ json: { job, req: { method, url, body } } }];
`;

const classifyCode = `
const prev = $('Prepare attempt').item.json;
const job = prev.job;
const res = $input.first().json;
const status = typeof res.statusCode === 'number' ? res.statusCode : null;
const base = { job, last_status: status, last_error: res.error ? String(res.error.message || res.error).slice(0, 200) : (status >= 400 && res.body && res.body.error ? JSON.stringify(res.body.error).slice(0, 200) : null) };
if (status === 200) return [{ json: { ...base, decision: 'success', airtable: res.body } }];
const retryable = status === null || status === 429 || status >= 500;
if (retryable && job.attempt < job.max_attempts) return [{ json: { ...base, decision: 'retry', delay_s: job.base_delay_s * Math.pow(2, job.attempt - 1) } }];
return [{ json: { ...base, decision: 'dead', reason: retryable ? 'retries_exhausted' : 'permanent_error_' + status } }];
`;

const advanceCode = `
// A call succeeded. Decide whether another Airtable call is needed or the ping is finished.
const sd = $getWorkflowStaticData('global');
const r = $input.first().json;
const job = { ...r.job, attempt: 0 };
const recs = (r.airtable && Array.isArray(r.airtable.records)) ? r.airtable.records : [];
const finish = (outcome, stat) => { sd.stats[stat] = (sd.stats[stat] || 0) + 1; sd.stats.done = (sd.stats.done || 0) + 1; return [{ json: { more: false, outcome, sale_id: job.saleId, attempts: job.attempts_total } }]; };
if (job.step === 'lookup') {
  const hit = recs[0];
  if (!hit) return [{ json: { more: true, job: { ...job, step: 'create' } } }];
  if (job.kind === 'sale') return finish('duplicate_sale_ignored', 'duplicates');
  if (hit.fields && hit.fields.Status === 'Refunded') return finish('duplicate_refund_ignored', 'duplicates');
  return [{ json: { more: true, job: { ...job, step: 'update', rec_id: hit.id } } }];
}
if (job.step === 'create') return finish('created', 'created');
return finish('refund_applied', 'refunded_updates');
`;

const deadCode = `
const sd = $getWorkflowStaticData('global');
const r = $input.first().json;
sd.dead = sd.dead || [];
const entry = { id: 'dl-' + (sd.dead.length + 1), ts: new Date().toISOString(), sale_id: r.job.saleId, kind: r.job.kind, step: r.job.step, reason: r.reason, attempts: r.job.attempt, last_status: r.last_status, last_error: r.last_error, payload: r.job.raw, alert_delivered: null };
sd.dead.push(entry);
sd.stats.dead_lettered = (sd.stats.dead_lettered || 0) + 1;
return [{ json: { ...entry, dead_id: entry.id } }];
`;

const finishDeadCode = `
const sd = $getWorkflowStaticData('global');
const d = $('Dead-letter').item.json;
const a = $input.first().json;
const delivered = !a.error && typeof a.statusCode === 'number' && a.statusCode >= 200 && a.statusCode < 300;
const entry = (sd.dead || []).find((e) => e.id === d.dead_id);
if (entry) entry.alert_delivered = delivered;
sd.stats.done = (sd.stats.done || 0) + 1;
return [{ json: { dead_id: d.dead_id, alert_delivered: delivered } }];
`;

const finishRejectCode = `
// stats.done was already counted at validation; nothing else to record for a rejected ping.
return [{ json: { alerted: true } }];
`;

const deadAlertBody = `={{ JSON.stringify({
  text: 'Gumroad sale NOT written to Airtable: sale ' + $json.sale_id + ' (' + $json.reason + ') after ' + $json.attempts + ' attempt(s), step ' + $json.step + '. Dead-letter id ' + $json.dead_id,
  kind: 'dead_letter', dead_letter_id: $json.dead_id, sale_id: $json.sale_id, reason: $json.reason, attempts: $json.attempts, last_status: $json.last_status
}) }}`;

const rejectAlertBody = `={{ JSON.stringify({ text: $('Validate').item.json.alert_text, kind: 'rejected_ping', errors: $('Validate').item.json.errors }) }}`;

const switchRule = (value) => ({
  conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
    conditions: [{ id: `rule-${value}`, leftValue: '={{ $json.decision }}', rightValue: value, operator: { type: 'string', operation: 'equals' } }] },
  renameOutput: true, outputKey: value,
});
const routeRule = (value) => ({
  conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
    conditions: [{ id: `route-${value}`, leftValue: '={{ $json.route }}', rightValue: value, operator: { type: 'string', operation: 'equals' } }] },
  renameOutput: true, outputKey: value,
});
const httpOpts = { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } };

const nodes = [
  webhook('Gumroad ping webhook', 'g-ping', 'POST', [0, 300]),
  code('Validate', validateCode, [240, 300]),
  respond('Acknowledge', '={{ $json.response }}', [480, 300], '={{ $json.http_code }}'),
  node('Route', 'switch', 3.2, { rules: { values: [routeRule('process'), routeRule('reject')] }, options: {} }, [720, 300]),
  code('Prepare attempt', prepareCode, [960, 120]),
  node('Is lookup?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
      conditions: [{ id: 'is-get', leftValue: '={{ $json.req.method }}', rightValue: 'GET', operator: { type: 'string', operation: 'equals' } }] }, options: {},
  }, [1080, 120]),
  node('Airtable lookup (GET)', 'httpRequest', 4.2, {
    method: 'GET', url: '={{ $json.req.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer patMOCK_NOT_A_REAL_KEY' }] },
    options: httpOpts,
  }, [1260, 60], { onError: 'continueRegularOutput' }),
  node('Airtable write (POST/PATCH)', 'httpRequest', 4.2, {
    method: '={{ $json.req.method }}', url: '={{ $json.req.url }}', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'Authorization', value: 'Bearer patMOCK_NOT_A_REAL_KEY' }] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.req.body) }}',
    options: httpOpts,
  }, [1260, 200], { onError: 'continueRegularOutput' }),
  code('Classify result', classifyCode, [1440, 120]),
  node('Success / retry / dead?', 'switch', 3.2, { rules: { values: [switchRule('success'), switchRule('retry'), switchRule('dead')] }, options: {} }, [1680, 120]),
  code('Advance', advanceCode, [1920, 20]),
  node('More calls needed?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
      conditions: [{ id: 'more', leftValue: '={{ $json.more }}', rightValue: true, operator: { type: 'boolean', operation: 'equals' } }] }, options: {},
  }, [2160, 20]),
  node('Backoff wait', 'wait', 1.1, { resume: 'timeInterval', amount: '={{ $json.delay_s }}', unit: 'seconds' }, [1920, 260]),
  code('Retry carrier', `const r = $input.first().json; return [{ json: { job: r.job } }];`, [2160, 260]),
  code('Dead-letter', deadCode, [1920, 460]),
  node('POST dead-letter alert', 'httpRequest', 4.2, {
    method: 'POST', url: ALERT, sendBody: true, specifyBody: 'json', jsonBody: deadAlertBody, options: httpOpts,
  }, [2160, 460], { onError: 'continueRegularOutput' }),
  code('Finish dead-letter', finishDeadCode, [2400, 460]),
  node('POST rejected-ping alert', 'httpRequest', 4.2, {
    method: 'POST', url: ALERT, sendBody: true, specifyBody: 'json', jsonBody: rejectAlertBody, options: httpOpts,
  }, [960, 560], { onError: 'continueRegularOutput' }),
  code('Finish rejected', finishRejectCode, [1200, 560]),
  webhook('State viewer webhook', 'g-state', 'GET', [0, 900]),
  code('Read state', `const sd = $getWorkflowStaticData('global'); return [{ json: { stats: sd.stats || {}, dead_letter: sd.dead || [] } }];`, [240, 900]),
  respond('Respond state', '={{ $json }}', [480, 900]),
  webhook('Test reset webhook', 'g-reset', 'POST', [0, 1100]),
  code('Clear state', `const sd = $getWorkflowStaticData('global'); sd.dead = []; sd.stats = { received: 0, done: 0, created: 0, refunded_updates: 0, duplicates: 0, rejected: 0, ignored: 0, dead_lettered: 0 }; return [{ json: { reset: true } }];`, [240, 1100]),
  respond('Respond reset', '={{ $json }}', [480, 1100]),
  sticky('Note - what this is', '## Demo G: Gumroad ping to Airtable\nAcknowledge Gumroad first (it allows 5 s), then validate, look the Sale ID up in Airtable, create the row or apply a refund, retry 429/5xx with backoff, dead-letter + alert when Airtable stays down.\nAirtable and the alert target are local mocks. Backoff here is 0.25 s base so tests run fast. The dead-letter list lives in n8n workflow static data.', [0, 20], 560, 200),
];

const conns = connections([
  ['Gumroad ping webhook', 'Validate'],
  ['Validate', 'Acknowledge'],
  ['Acknowledge', 'Route'],
  ['Route', 'Prepare attempt', 0],
  ['Route', 'POST rejected-ping alert', 1],
  ['POST rejected-ping alert', 'Finish rejected'],
  ['Prepare attempt', 'Is lookup?'],
  ['Is lookup?', 'Airtable lookup (GET)', 0],
  ['Is lookup?', 'Airtable write (POST/PATCH)', 1],
  ['Airtable lookup (GET)', 'Classify result'],
  ['Airtable write (POST/PATCH)', 'Classify result'],
  ['Classify result', 'Success / retry / dead?'],
  ['Success / retry / dead?', 'Advance', 0],
  ['Success / retry / dead?', 'Backoff wait', 1],
  ['Success / retry / dead?', 'Dead-letter', 2],
  ['Advance', 'More calls needed?'],
  ['More calls needed?', 'Prepare attempt', 0],
  ['Backoff wait', 'Retry carrier'],
  ['Retry carrier', 'Prepare attempt'],
  ['Dead-letter', 'POST dead-letter alert'],
  ['POST dead-letter alert', 'Finish dead-letter'],
  ['State viewer webhook', 'Read state'],
  ['Read state', 'Respond state'],
  ['Test reset webhook', 'Clear state'],
  ['Clear state', 'Respond reset'],
]);

const wf = workflow('demoGgumroad000001', plant ? `Demo G gumroad (PLANTED ${plant})` : 'Demo G - Gumroad ping to Airtable', nodes, conns);
const out = plant ? join(here, 'tests/planted', `${plant}.json`) : join(here, 'workflow.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(wf, null, 2));
console.log('wrote', out);
