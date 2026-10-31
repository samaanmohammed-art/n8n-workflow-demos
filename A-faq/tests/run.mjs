// Demo A test driver: sends 25 WhatsApp-Cloud-API-shaped messages to the RUNNING n8n and checks every reply,
// every human-handoff call (recorded by a local mock) and the exchange log.
// Run: node A-faq/tests/run.mjs   (n8n must be running with the workflows deployed; see ../../RUNBOOK.md)
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSink } from '../../lib/mock-servers.mjs';
import { post, get, requireN8n, Suite } from '../../lib/testkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cases = JSON.parse(readFileSync(join(here, 'cases.json'), 'utf8'));
const faq = JSON.parse(readFileSync(join(here, '../src/faq.json'), 'utf8'));
const faqById = Object.fromEntries(faq.map((f) => [f.id, f]));

const envelope = (value) => ({ object: 'whatsapp_business_account', entry: [{ id: '100000000000001', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550000000', phone_number_id: '200000000000001' }, ...value } }] }] });
const inbound = (waId, wamid, msg) => envelope({ contacts: [{ profile: { name: 'Test User ' + waId.slice(-3) }, wa_id: waId }], messages: [{ from: waId, id: wamid, timestamp: '1760000000', ...msg }] });

function payloadFor(c, i) {
  const waId = `96890000${String(100 + i)}`;
  const wamid = `wamid.TEST${String(i).padStart(3, '0')}`;
  if (c.name === 'garbage_payload') return { waId, wamid, body: { foo: 1, bar: [1, 2, 3] } };
  if (c.name === 'status_update') return { waId, wamid, body: envelope({ statuses: [{ id: 'wamid.OUT1', status: 'delivered', timestamp: '1760000001', recipient_id: waId }] }) };
  if (c.name === 'image_message') return { waId, wamid, body: inbound(waId, wamid, { type: 'image', image: { id: 'media-1', mime_type: 'image/jpeg' } }) };
  return { waId, wamid, body: inbound(waId, wamid, { type: 'text', text: { body: c.text } }) };
}

await requireN8n('a-log');
const sink = await startSink();
const suite = new Suite('Demo A - WhatsApp FAQ agent (25 messages, real n8n)');
let posts = 0;

async function settle(expected) {
  for (let i = 0; i < 40; i++) {
    const r = await get('a-log');
    if (r.json && r.json.count >= expected) return r.json;
    await new Promise((res) => setTimeout(res, 100));
  }
  return (await get('a-log')).json;
}

try {
  await post('a-reset', {});
  let i = 0;
  for (const c of cases) {
    i++;
    const { waId, wamid, body } = payloadFor(c, i);
    const before = sink.callsFor('/handoff').length;
    const r = await post('a-faq', body);
    posts++;
    await settle(posts);
    const handoffs = sink.callsFor('/handoff').slice(before);
    const ex = c.expect;
    const why = [];
    const j = r.json || {};
    const meta = j.demo_meta || {};

    if (ex.status === 'ignored') {
      if (r.status !== 200 || j.status !== 'ignored') why.push(`expected ignored, got ${r.status} ${r.text.slice(0, 120)}`);
      if (handoffs.length) why.push('handoff must not fire');
    } else {
      if (r.status !== 200) why.push(`http ${r.status}`);
      if (j.messaging_product !== 'whatsapp' || j.type !== 'text' || j.to !== waId || !(j.text && j.text.body)) why.push('reply is not WhatsApp-shaped / wrong recipient');
      if (!j.context || j.context.message_id !== wamid) why.push('reply does not reference the inbound message id');
      if (meta.intent !== ex.intent) why.push(`intent ${meta.intent} != ${ex.intent}`);
      if (ex.faq && meta.faq_id !== ex.faq) why.push(`faq ${meta.faq_id} != ${ex.faq}`);
      if (ex.lang && meta.language !== ex.lang) why.push(`language ${meta.language} != ${ex.lang}`);
      if (ex.intent === 'faq') {
        const want = faqById[ex.faq];
        if (j.text.body !== (meta.language === 'ar' ? want.a_ar : want.a_en)) why.push('reply text is not the FAQ answer');
      }
      const wantEsc = !!ex.esc;
      if (!!meta.escalated !== wantEsc) why.push(`escalated ${meta.escalated} != ${wantEsc}`);
      if (wantEsc) {
        if (meta.escalate_reason !== ex.esc) why.push(`reason ${meta.escalate_reason} != ${ex.esc}`);
        if (handoffs.length !== 1) why.push(`expected 1 handoff call, saw ${handoffs.length}`);
        else if (!handoffs[0].body || handoffs[0].body.wa_id !== waId || handoffs[0].body.reason !== ex.esc) why.push('handoff payload wrong');
        if (meta.handoff_delivered !== true) why.push('handoff_delivered not true');
      } else if (handoffs.length) why.push('unexpected handoff call');
    }
    suite.check(`${String(i).padStart(2, '0')} ${c.name}`, why.length === 0, why.join('; '));

    if (ex.dup) {
      const r2 = await post('a-faq', body);
      posts++;
      await settle(posts);
      const handoffs2 = sink.callsFor('/handoff').length - before;
      suite.check(`${String(i).padStart(2, '0')}b ${c.name} (same message id sent again)`, r2.status === 200 && r2.json && r2.json.status === 'duplicate_ignored' && handoffs2 === 0,
        `got ${r2.status} ${r2.text.slice(0, 120)}`);
    }
  }

  const log = await settle(posts);
  suite.check('log has one entry per webhook delivery', log.count === posts, `log.count=${log.count} posts=${posts}`);
  const dupEntries = log.entries.filter((e) => e.wamid === 'wamid.TEST022' && e.route === 'process');
  suite.check('duplicate delivery was answered exactly once', dupEntries.length === 1, `answered ${dupEntries.length} times`);
  const escalatedLogged = log.entries.filter((e) => e.escalated).length;
  suite.check('log escalation count equals handoff calls', escalatedLogged === sink.callsFor('/handoff').length, `${escalatedLogged} vs ${sink.callsFor('/handoff').length}`);

  // Negative: handoff endpoint down. The customer still gets a reply, and the failure is recorded, not hidden.
  sink.state.ctl.handoffDown = true;
  const down = await post('a-faq', inbound('96890009999', 'wamid.TESTDOWN', { type: 'text', text: { body: 'my lawyer will contact you about a refund' } }));
  posts++;
  await settle(posts);
  sink.state.ctl.handoffDown = false;
  suite.check('handoff outage: customer still answered, failure recorded (handoff_delivered=false)',
    down.status === 200 && down.json && down.json.demo_meta && down.json.demo_meta.escalated === true && down.json.demo_meta.handoff_delivered === false, down.text.slice(0, 160));
} finally {
  await sink.close();
}
process.exit(suite.report() ? 0 : 1);
