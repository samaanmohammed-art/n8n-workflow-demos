// Generates A-faq/workflow.json (and planted-defect variants) from src/engine.js + src/faq.json.
// Usage: node build.mjs                      -> workflow.json
//        node build.mjs --plant threshold-off -> tests/planted/threshold-off.json
//        node build.mjs --plant dedup-off     -> tests/planted/dedup-off.json
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { node, webhook, code, respond, sticky, connections, workflow } from '../lib/wf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plantIdx = process.argv.indexOf('--plant');
const plant = plantIdx > -1 ? process.argv[plantIdx + 1] : null;

let engine = readFileSync(join(here, 'src/engine.js'), 'utf8');
const faq = readFileSync(join(here, 'src/faq.json'), 'utf8');

if (plant === 'threshold-off') {
  // PLANTED DEFECT: never escalate on low confidence - always answer with the best guess.
  engine = engine.replace('MIN_CONFIDENCE: 0.6,', 'MIN_CONFIDENCE: 0,').replace('MIN_MARGIN: 0.08,', 'MIN_MARGIN: -1,');
  if (!engine.includes('MIN_CONFIDENCE: 0,')) throw new Error('plant failed');
}

const parseCode = `
// Parse a WhatsApp Cloud API webhook payload. Drops non-message events, flags non-text and duplicates.
const sd = $getWorkflowStaticData('global');
sd.seen = sd.seen || {};
const body = $input.first().json.body;
const nowIso = new Date().toISOString();
const ignore = (reason) => [{ json: { route: 'ignored', reason, received_at: nowIso } }];
if (!body || typeof body !== 'object' || body.object !== 'whatsapp_business_account' || !Array.isArray(body.entry)) return ignore('not_a_whatsapp_payload');
const value = (((body.entry[0] || {}).changes || [])[0] || {}).value;
if (!value || typeof value !== 'object') return ignore('no_value');
const msg = Array.isArray(value.messages) ? value.messages[0] : null;
if (!msg) return ignore(Array.isArray(value.statuses) ? 'status_update' : 'no_message');
if (typeof msg.from !== 'string' || typeof msg.id !== 'string') return ignore('malformed_message');
const contact = Array.isArray(value.contacts) ? value.contacts[0] : null;
const base = { wa_id: msg.from, wamid: msg.id, name: contact && contact.profile ? String(contact.profile.name || '') : '', type: msg.type || 'unknown', received_at: nowIso };
${plant === 'dedup-off' ? '// PLANTED DEFECT: duplicate-delivery check removed' : `if (sd.seen[msg.id]) return [{ json: { ...base, route: 'duplicate' } }];
sd.seen[msg.id] = Date.now();
const keys = Object.keys(sd.seen);
if (keys.length > 1000) { for (const k of keys.slice(0, keys.length - 1000)) delete sd.seen[k]; }`}
if (msg.type !== 'text') return [{ json: { ...base, route: 'nontext' } }];
const text = msg.text && typeof msg.text.body === 'string' ? msg.text.body : '';
return [{ json: { ...base, route: 'process', text } }];
`;

const retrieveCode = `${engine}
const FAQ = ${faq};
const index = buildIndex(FAQ);
const byId = {};
for (const e of FAQ) byId[e.id] = e;
const item = $input.first().json;
if (item.route === 'ignored' || item.route === 'duplicate') return [{ json: item }];
let decision;
if (item.route === 'nontext') {
  decision = { language: 'en', intent: 'empty', faq_id: null, confidence: 0, escalate: false, escalate_reason: null, reply_key: 'need_text' };
} else {
  decision = decide(index, byId, item.text);
}
return [{ json: { ...item, ...decision, reply_text: replyText(decision, byId), decided_by: 'rules+keyword-scoring' } }];
`;

const composeCode = `
const item = $input.first().json;
if (item.route === 'ignored') return [{ json: { ...item, escalate: false, response: { status: 'ignored', reason: item.reason } } }];
if (item.route === 'duplicate') return [{ json: { ...item, escalate: false, intent: 'duplicate', response: { status: 'duplicate_ignored', wamid: item.wamid } } }];
const response = {
  messaging_product: 'whatsapp',
  recipient_type: 'individual',
  to: item.wa_id,
  type: 'text',
  context: { message_id: item.wamid },
  text: { preview_url: false, body: item.reply_text },
  demo_meta: { note: 'demo_meta is not part of the WhatsApp API; it is here for the test table', intent: item.intent, faq_id: item.faq_id, confidence: Math.round(item.confidence * 100) / 100, language: item.language, escalated: !!item.escalate, escalate_reason: item.escalate_reason, decided_by: item.decided_by },
};
return [{ json: { ...item, response } }];
`;

const logCode = `
const composed = $('Compose reply').item.json;
const sd = $getWorkflowStaticData('global');
sd.log = sd.log || [];
let handoffDelivered = null;
if (composed.escalate) {
  const h = $input.first().json;
  handoffDelivered = !h.error && typeof h.statusCode === 'number' && h.statusCode >= 200 && h.statusCode < 300;
}
const response = composed.response;
if (response.demo_meta) response.demo_meta.handoff_delivered = handoffDelivered;
sd.log.push({
  ts: new Date().toISOString(), route: composed.route, wamid: composed.wamid || null, wa_id: composed.wa_id || null,
  in_text: composed.text ? String(composed.text).slice(0, 200) : null, intent: composed.intent || composed.reason || null,
  faq_id: composed.faq_id || null, confidence: composed.confidence || 0, language: composed.language || null,
  escalated: !!composed.escalate, escalate_reason: composed.escalate_reason || null, handoff_delivered: handoffDelivered,
  reply: response.text ? response.text.body.slice(0, 200) : null,
});
if (sd.log.length > 500) sd.log = sd.log.slice(-500);
return [{ json: { response } }];
`;

const handoffBody = `={{ JSON.stringify({
  text: 'Handoff needed (' + $json.escalate_reason + ') from WhatsApp ' + $json.wa_id + ': ' + String($json.text || '').slice(0, 300),
  channel: 'whatsapp', wa_id: $json.wa_id, name: $json.name, wamid: $json.wamid,
  reason: $json.escalate_reason, language: $json.language, confidence: $json.confidence,
  suggested_faq: $json.faq_id, received_at: $json.received_at
}) }}`;

const nodes = [
  webhook('WhatsApp inbound webhook', 'a-faq', 'POST', [0, 300]),
  code('Parse inbound', parseCode, [240, 300]),
  code('Retrieve (rules + keyword scoring)', retrieveCode, [480, 300]),
  node('OPTIONAL swap-in - LLM rerank (DISABLED)', 'httpRequest', 4.2, {
    method: 'POST', url: 'http://127.0.0.1:11434/api/generate', sendBody: true, specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ model: "llama3", stream: false, prompt: "Pick the best FAQ id for: " + $json.text }) }}',
    options: { timeout: 8000 },
  }, [720, 300], { disabled: true, notes: 'DISABLED. Not used by any test. Example slot for a local or hosted LLM. Disabled nodes pass their input through, so the flow is unchanged.' }),
  code('Compose reply', composeCode, [960, 300]),
  node('Escalate?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'loose', leftValue: '' }, combinator: 'and',
      conditions: [{ id: 'esc-1', operator: { type: 'boolean', operation: 'true', singleValue: true }, leftValue: '={{ $json.escalate }}', rightValue: '' }] },
    options: {},
  }, [1200, 300]),
  node('POST human handoff webhook', 'httpRequest', 4.2, {
    method: 'POST', url: 'http://127.0.0.1:5682/handoff', sendBody: true, specifyBody: 'json', jsonBody: handoffBody,
    options: { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
  }, [1440, 200], { retryOnFail: true, maxTries: 3, waitBetweenTries: 500, onError: 'continueRegularOutput' }),
  code('Write log', logCode, [1680, 300]),
  respond('Respond to WhatsApp webhook', '={{ $json.response }}', [1920, 300]),
  webhook('Log viewer webhook', 'a-log', 'GET', [0, 700]),
  code('Read log', `const sd = $getWorkflowStaticData('global'); const log = sd.log || []; return [{ json: { count: log.length, entries: log } }];`, [240, 700]),
  respond('Respond log', '={{ $json }}', [480, 700]),
  webhook('Test reset webhook', 'a-reset', 'POST', [0, 900]),
  code('Clear state', `const sd = $getWorkflowStaticData('global'); sd.log = []; sd.seen = {}; return [{ json: { reset: true } }];`, [240, 900]),
  respond('Respond reset', '={{ $json }}', [480, 900]),
  sticky('Note - what this is', '## Demo A: WhatsApp-shaped FAQ agent\nDeterministic keyword scoring over a 20-entry FAQ (fictional gym). No LLM runs. The grey LLM node is DISABLED and optional.\nInbound is a simulated WhatsApp Cloud API payload; the reply is returned as the outbound message JSON, nothing is sent to WhatsApp.', [0, 40], 520, 200),
];

const conns = connections([
  ['WhatsApp inbound webhook', 'Parse inbound'],
  ['Parse inbound', 'Retrieve (rules + keyword scoring)'],
  ['Retrieve (rules + keyword scoring)', 'OPTIONAL swap-in - LLM rerank (DISABLED)'],
  ['OPTIONAL swap-in - LLM rerank (DISABLED)', 'Compose reply'],
  ['Compose reply', 'Escalate?'],
  ['Escalate?', 'POST human handoff webhook', 0],
  ['Escalate?', 'Write log', 1],
  ['POST human handoff webhook', 'Write log'],
  ['Write log', 'Respond to WhatsApp webhook'],
  ['Log viewer webhook', 'Read log'],
  ['Read log', 'Respond log'],
  ['Test reset webhook', 'Clear state'],
  ['Clear state', 'Respond reset'],
]);

const wf = workflow('demoAfaq0000001', plant ? `Demo A FAQ agent (PLANTED ${plant})` : 'Demo A - WhatsApp FAQ agent', nodes, conns);
const out = plant ? join(here, 'tests/planted', `${plant}.json`) : join(here, 'workflow.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(wf, null, 2));
console.log('wrote', out);
