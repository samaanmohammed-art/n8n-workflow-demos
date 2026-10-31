// Demo B test driver: 40 synthetic leads through the RUNNING n8n workflow, against a local mock CRM that fails on cue.
// Run: node B-intake/tests/run.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSink, startCrm } from '../../lib/mock-servers.mjs';
import { post, get, requireN8n, Suite } from '../../lib/testkit.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const leads = JSON.parse(readFileSync(join(here, 'leads.json'), 'utf8'));
await requireN8n('b-state');
const sink = await startSink();
const crm = await startCrm();
const suite = new Suite('Demo B - Intake to CRM (40 synthetic leads, real n8n, mock CRM)');

// n8n saves workflow static data after it has already sent the response, so wait until the counter shows the lead.
async function settle(expected) {
  for (let i = 0; i < 50; i++) {
    const s = (await get('b-state')).json;
    if (s && s.stats && s.stats.received >= expected) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  return (await get('b-state')).json;
}

try {
  await post('b-reset', {});
  let received = 0;
  for (const t of leads) {
    const callsBefore = crm.state.calls.length;
    const r = await post('b-intake', t.lead, t.lead.idempotency_key ? { 'Idempotency-Key': t.lead.idempotency_key } : {});
    received++;
    await settle(received);
    const crmCalls = crm.state.calls.length - callsBefore;
    const j = r.json || {};
    const ex = t.expect;
    const why = [];
    if (r.status !== ex.http) why.push(`http ${r.status} != ${ex.http}`);
    if (j.status !== ex.status) why.push(`status ${j.status} != ${ex.status}`);
    if (ex.attempts !== undefined && j.attempts !== ex.attempts) why.push(`attempts ${j.attempts} != ${ex.attempts}`);
    if (ex.crmCalls !== undefined && crmCalls !== ex.crmCalls) why.push(`CRM calls ${crmCalls} != ${ex.crmCalls}`);
    if (ex.status === 'duplicate' && crmCalls !== 0) why.push(`duplicate reached the CRM (${crmCalls} calls)`);
    if (ex.status === 'rejected' && crmCalls !== 0) why.push('rejected lead reached the CRM');
    if (ex.status === 'rejected' && !(j.errors || []).some((e) => e.field === ex.field)) why.push(`no error naming field ${ex.field}`);
    if (ex.reason && j.reason !== ex.reason) why.push(`reason ${j.reason} != ${ex.reason}`);
    if (ex.status === 'dead_lettered' && j.alert_delivered !== true) why.push('alert not delivered');
    if (ex.status === 'duplicate') {
      const original = leads.find((x) => x.n === ex.dupOf);
      const stored = original && crm.state.leads.find((l) => l.email === original.lead.email.trim().toLowerCase());
      if (!stored || j.crm_id !== stored.id) why.push(`duplicate points at ${j.crm_id}, original is ${stored && stored.id}`);
    }
    suite.check(`${String(t.n).padStart(2, '0')} ${ex.status}${ex.dupOf ? ' of #' + ex.dupOf : ''} ${String(t.lead.email || '(no email)').trim().slice(0, 28)}`, why.length === 0, why.join('; '));
  }

  const s = (await get('b-state')).json;
  const expected = (st) => leads.filter((x) => x.expect.status === st).length;
  suite.check('CRM holds exactly 28 records (no duplicate ever created)', crm.state.leads.length === expected('created'), `CRM has ${crm.state.leads.length}`);
  suite.check('CRM has no repeated email', new Set(crm.state.leads.map((l) => l.email)).size === crm.state.leads.length, 'repeated email in CRM');
  suite.check('dead-letter table has exactly 2 rows', s.dead_letter.length === 2, `rows=${s.dead_letter.length}`);
  suite.check('dead-letter rows keep payload, reason, attempts', s.dead_letter.every((d) => d.payload && d.payload.email && d.reason && d.attempts >= 1), JSON.stringify(s.dead_letter).slice(0, 200));
  suite.check('2 failure alerts received by the alert webhook', sink.callsFor('/alert').length === 2, `alerts=${sink.callsFor('/alert').length}`);
  suite.check('stats: 40 received, 28 created, 6 duplicates, 4 rejected, 2 dead-lettered',
    s.stats.received === 40 && s.stats.created === 28 && s.stats.duplicates === 6 && s.stats.rejected === 4 && s.stats.dead_lettered === 2, JSON.stringify(s.stats));

  // Extra negative 1: alert endpoint down. The lead is still dead-lettered and the failed alert is recorded, not hidden.
  sink.state.ctl.alertDown = true;
  const a = await post('b-intake', { name: 'Alert Down', email: 'down2@example.test', phone: '+96891110010' });
  sink.state.ctl.alertDown = false;
  await settle(41);
  const sa = (await get('b-state')).json;
  suite.check('alert outage: lead dead-lettered and alert_delivered=false is recorded (not silent)',
    a.status === 202 && a.json.status === 'dead_lettered' && a.json.alert_delivered === false && sa.dead_letter.some((d) => d.email === 'down2@example.test' && d.alert_delivered === false), a.text.slice(0, 200));

  // Extra negative 2: a dead-lettered lead is not swallowed as a "duplicate" when resubmitted; it goes to the CRM again.
  const callsBefore = crm.state.calls.filter((c) => c.email === 'down1@example.test').length;
  const again = await post('b-intake', { name: 'Down CRM', email: 'down1@example.test', phone: '+96891110003' });
  const callsAfter = crm.state.calls.filter((c) => c.email === 'down1@example.test').length;
  suite.check('dead-lettered lead resubmitted: reaches the CRM again (not marked duplicate)', callsAfter > callsBefore && again.json && again.json.status === 'dead_lettered', again.text.slice(0, 200));

  // Extra: a 429 from the CRM is retried and then succeeds.
  const rl = await post('b-intake', { name: 'Rate Limited', email: 'rate429@example.test', phone: '+96891110011' });
  suite.check('429 from CRM is retried then created (attempts=2)', rl.json && rl.json.status === 'created' && rl.json.attempts === 2, rl.text.slice(0, 200));

  // Extra: bad bodies.
  const bad = await post('b-intake', '{not json', { 'content-type': 'application/json' });
  suite.check('invalid JSON body is refused with a 4xx (not a crash)', bad.status >= 400 && bad.status < 500, `status ${bad.status}`);
  const empty = await post('b-intake', {});
  suite.check('empty object rejected with field errors', empty.status === 400 && empty.json && empty.json.status === 'rejected' && empty.json.errors.length >= 2, empty.text.slice(0, 200));
} finally {
  await sink.close();
  await crm.close();
}
process.exit(suite.report() ? 0 : 1);
