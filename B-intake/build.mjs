// Generates B-intake/workflow.json (and planted-defect variants).
// Usage: node build.mjs | node build.mjs --plant retry-off | node build.mjs --plant dedup-off
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { node, webhook, code, respond, sticky, connections, workflow } from '../lib/wf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plantIdx = process.argv.indexOf('--plant');
const plant = plantIdx > -1 ? process.argv[plantIdx + 1] : null;

const MAX_ATTEMPTS = plant === 'retry-off' ? 1 : 4;   // PLANTED DEFECT when retry-off: no retries
const BASE_DELAY_S = 0.25;                              // backoff: 0.25, 0.5, 1.0 s (demo-sized; use 5-30 s in production)

const validateCode = `
const sd = $getWorkflowStaticData('global');
sd.ledger = sd.ledger || { keys: {}, emails: {} };
sd.stats = sd.stats || { received: 0, created: 0, duplicates: 0, rejected: 0, dead_lettered: 0 };
sd.stats.received++;
const req = $input.first().json;
const body = req.body;
const headers = req.headers || {};
const reject = (errors) => { sd.stats.rejected++; return [{ json: { route: 'respond', http_code: 400, response: { status: 'rejected', errors } } }]; };
if (!body || typeof body !== 'object' || Array.isArray(body)) return reject([{ field: 'body', problem: 'JSON object required' }]);
const errors = [];
const name = typeof body.name === 'string' ? body.name.trim() : '';
if (!name) errors.push({ field: 'name', problem: 'required, non-empty string' });
else if (name.length > 120) errors.push({ field: 'name', problem: 'max 120 characters' });
const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
if (!email) errors.push({ field: 'email', problem: 'required' });
else if (email.length > 254 || !/^[^\\s@]+@[^\\s@]+\\.[^\\s@]{2,}$/.test(email)) errors.push({ field: 'email', problem: 'not a valid email address' });
if (body.phone != null && (typeof body.phone !== 'string' || !/^\\+?[0-9 ()-]{6,20}$/.test(body.phone))) errors.push({ field: 'phone', problem: 'digits, spaces, ( ) - and optional leading +, 6-20 chars' });
if (body.message != null && (typeof body.message !== 'string' || body.message.length > 2000)) errors.push({ field: 'message', problem: 'string up to 2000 characters' });
if (errors.length) return reject(errors);
const idem = (headers['idempotency-key'] || body.idempotency_key || '').toString().trim().slice(0, 100);
const key = idem || ('email:' + email);
${plant === 'dedup-off' ? '// PLANTED DEFECT: duplicate check removed' : `const hit = sd.ledger.keys[key] || sd.ledger.emails[email];
if (hit) {
  sd.stats.duplicates++;
  return [{ json: { route: 'respond', http_code: 200, response: { status: 'duplicate', crm_id: hit.crm_id, message: 'already created; nothing sent to the CRM' } } }];
}`}
const lead = { name, email, phone: body.phone || null, company: typeof body.company === 'string' ? body.company.slice(0, 120) : null, message: body.message || null, source: typeof body.source === 'string' ? body.source.slice(0, 60) : 'webhook' };
return [{ json: { route: 'send', lead, key, email, attempt: 0, max_attempts: ${MAX_ATTEMPTS}, base_delay_s: ${BASE_DELAY_S} } }];
`;

const prepareCode = `
const p = $input.first().json;
return [{ json: { lead: p.lead, key: p.key, email: p.email, attempt: (p.attempt || 0) + 1, max_attempts: p.max_attempts, base_delay_s: p.base_delay_s } }];
`;

const classifyCode = `
const prev = $('Prepare attempt').item.json;
const res = $input.first().json;
const status = typeof res.statusCode === 'number' ? res.statusCode : null;
const base = { lead: prev.lead, key: prev.key, email: prev.email, attempt: prev.attempt, max_attempts: prev.max_attempts, base_delay_s: prev.base_delay_s, last_status: status, last_error: res.error ? String(res.error.message || res.error).slice(0, 200) : null };
if (status === 201 || status === 200) {
  const id = res.body && res.body.id ? String(res.body.id) : null;
  if (!id) return [{ json: { ...base, decision: 'dead', reason: 'crm_response_missing_id' } }];
  return [{ json: { ...base, decision: 'success', crm_id: id } }];
}
if (status === 409 && res.body && res.body.id) return [{ json: { ...base, decision: 'success', crm_id: String(res.body.id) } }];
const retryable = status === null || status === 429 || status >= 500;
if (retryable && prev.attempt < prev.max_attempts) return [{ json: { ...base, decision: 'retry', delay_s: prev.base_delay_s * Math.pow(2, prev.attempt - 1) } }];
return [{ json: { ...base, decision: 'dead', reason: retryable ? 'retries_exhausted' : 'permanent_error_' + status } }];
`;

const successCode = `
const sd = $getWorkflowStaticData('global');
const r = $input.first().json;
sd.ledger = sd.ledger || { keys: {}, emails: {} };
sd.stats = sd.stats || {};
sd.ledger.keys[r.key] = { crm_id: r.crm_id };
sd.ledger.emails[r.email] = { crm_id: r.crm_id };
sd.stats.created = (sd.stats.created || 0) + 1;
return [{ json: { http_code: 201, response: { status: 'created', crm_id: r.crm_id, attempts: r.attempt } } }];
`;

const deadCode = `
const sd = $getWorkflowStaticData('global');
const r = $input.first().json;
sd.dead = sd.dead || [];
sd.stats = sd.stats || {};
const entry = { id: 'dl-' + (sd.dead.length + 1), ts: new Date().toISOString(), key: r.key, email: r.email, reason: r.reason, attempts: r.attempt, last_status: r.last_status, last_error: r.last_error, payload: r.lead, alert_delivered: null };
sd.dead.push(entry);
sd.stats.dead_lettered = (sd.stats.dead_lettered || 0) + 1;
return [{ json: { ...r, dead_id: entry.id } }];
`;

const finishDeadCode = `
const sd = $getWorkflowStaticData('global');
const d = $('Dead-letter').item.json;
const a = $input.first().json;
const delivered = !a.error && typeof a.statusCode === 'number' && a.statusCode >= 200 && a.statusCode < 300;
const entry = (sd.dead || []).find((e) => e.id === d.dead_id);
if (entry) entry.alert_delivered = delivered;
return [{ json: { http_code: 202, response: { status: 'dead_lettered', dead_letter_id: d.dead_id, reason: d.reason, attempts: d.attempt, alert_delivered: delivered, message: 'stored in the dead-letter table; resubmit the same lead to retry' } } }];
`;

const alertBody = `={{ JSON.stringify({
  text: 'CRM sync FAILED for ' + $json.email + ' (' + $json.reason + ') after ' + $json.attempt + ' attempt(s). Dead-letter id ' + $json.dead_id,
  dead_letter_id: $json.dead_id, email: $json.email, reason: $json.reason, attempts: $json.attempt, last_status: $json.last_status
}) }}`;

const switchRule = (value) => ({
  conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
    conditions: [{ id: `rule-${value}`, leftValue: '={{ $json.decision }}', rightValue: value, operator: { type: 'string', operation: 'equals' } }] },
  renameOutput: true, outputKey: value,
});

const nodes = [
  webhook('Lead intake webhook', 'b-intake', 'POST', [0, 300]),
  code('Validate and dedupe', validateCode, [240, 300]),
  node('Valid and new?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'strict' }, combinator: 'and',
      conditions: [{ id: 'route-send', leftValue: '={{ $json.route }}', rightValue: 'send', operator: { type: 'string', operation: 'equals' } }] }, options: {},
  }, [480, 300]),
  respond('Respond (rejected or duplicate)', '={{ $json.response }}', [720, 520], '={{ $json.http_code }}'),
  code('Prepare attempt', prepareCode, [720, 200]),
  node('POST lead to CRM', 'httpRequest', 4.2, {
    method: 'POST', url: 'http://127.0.0.1:5681/crm/leads', sendHeaders: true,
    headerParameters: { parameters: [{ name: 'Idempotency-Key', value: '={{ $json.key }}' }] },
    sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify($json.lead) }}',
    options: { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
  }, [960, 200], { onError: 'continueRegularOutput' }),
  code('Classify result', classifyCode, [1200, 200]),
  node('Success / retry / dead?', 'switch', 3.2, { rules: { values: [switchRule('success'), switchRule('retry'), switchRule('dead')] }, options: {} }, [1440, 200]),
  node('Backoff wait', 'wait', 1.1, { resume: 'timeInterval', amount: '={{ $json.delay_s }}', unit: 'seconds' }, [1680, 420]),
  code('Record success', successCode, [1680, 100]),
  respond('Respond created', '={{ $json.response }}', [1920, 100], '={{ $json.http_code }}'),
  code('Dead-letter', deadCode, [1680, 640]),
  node('POST failure alert webhook', 'httpRequest', 4.2, {
    method: 'POST', url: 'http://127.0.0.1:5682/alert', sendBody: true, specifyBody: 'json', jsonBody: alertBody,
    options: { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
  }, [1920, 640], { onError: 'continueRegularOutput' }),
  code('Finish dead-letter', finishDeadCode, [2160, 640]),
  respond('Respond dead-lettered', '={{ $json.response }}', [2400, 640], '={{ $json.http_code }}'),
  webhook('State viewer webhook', 'b-state', 'GET', [0, 900]),
  code('Read state', `const sd = $getWorkflowStaticData('global'); return [{ json: { stats: sd.stats || {}, ledger_size: Object.keys((sd.ledger || {}).keys || {}).length, dead_letter: sd.dead || [] } }];`, [240, 900]),
  respond('Respond state', '={{ $json }}', [480, 900]),
  webhook('Test reset webhook', 'b-reset', 'POST', [0, 1100]),
  code('Clear state', `const sd = $getWorkflowStaticData('global'); sd.ledger = { keys: {}, emails: {} }; sd.dead = []; sd.stats = { received: 0, created: 0, duplicates: 0, rejected: 0, dead_lettered: 0 }; return [{ json: { reset: true } }];`, [240, 1100]),
  respond('Respond reset', '={{ $json }}', [480, 1100]),
  sticky('Note - what this is', '## Demo B: lead intake to CRM\nValidate, dedupe (idempotency key or email), POST to a CRM with retries and exponential backoff, dead-letter table + failure alert.\nThe CRM is a local mock (tests/mock servers). The dead-letter table lives in n8n workflow static data (n8n internal SQLite). Backoff here is 0.25 s base so tests run fast.', [0, 40], 560, 200),
];

const conns = connections([
  ['Lead intake webhook', 'Validate and dedupe'],
  ['Validate and dedupe', 'Valid and new?'],
  ['Valid and new?', 'Prepare attempt', 0],
  ['Valid and new?', 'Respond (rejected or duplicate)', 1],
  ['Prepare attempt', 'POST lead to CRM'],
  ['POST lead to CRM', 'Classify result'],
  ['Classify result', 'Success / retry / dead?'],
  ['Success / retry / dead?', 'Record success', 0],
  ['Success / retry / dead?', 'Backoff wait', 1],
  ['Success / retry / dead?', 'Dead-letter', 2],
  ['Backoff wait', 'Prepare attempt'],
  ['Record success', 'Respond created'],
  ['Dead-letter', 'POST failure alert webhook'],
  ['POST failure alert webhook', 'Finish dead-letter'],
  ['Finish dead-letter', 'Respond dead-lettered'],
  ['State viewer webhook', 'Read state'],
  ['Read state', 'Respond state'],
  ['Test reset webhook', 'Clear state'],
  ['Clear state', 'Respond reset'],
]);

const wf = workflow('demoBintake000001', plant ? `Demo B intake (PLANTED ${plant})` : 'Demo B - Intake to CRM', nodes, conns);
const out = plant ? join(here, 'tests/planted', `${plant}.json`) : join(here, 'workflow.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(wf, null, 2));
console.log('wrote', out);
