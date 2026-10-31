// Demo D checks. Every finding in reports/AUDIT-*.md is asserted twice: present in original/, absent in fixed/.
// Code-node logic is executed in a Node vm with sample inputs. Node types and versions are validated against the
// installed n8n-nodes-base package. Optionally imports the fixed workflows into a throwaway n8n database.
// Run: node D-audit/tests/run.mjs   (no running n8n needed)
import { readFileSync, existsSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { Suite } from '../../lib/testkit.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const rd = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));
const orig = { 2890: rd('original/template-2890.json'), 5418: rd('original/template-5418.json'), 13211: rd('original/template-13211.json') };
// D_NEGATIVE=1 feeds the ORIGINAL files in as the "fixed" ones, to prove the checks fail when nothing was fixed.
const fixed = process.env.D_NEGATIVE
  ? orig
  : { 2890: rd('fixed/template-2890.fixed.json'), 5418: rd('fixed/template-5418.fixed.json'), 13211: rd('fixed/template-13211.fixed.json') };
const N = (wf, name) => wf.nodes.find((n) => n.name === name);
const T = (wf, type) => wf.nodes.filter((n) => n.type === `n8n-nodes-base.${type}`);
const hasIncoming = (wf, name) => Object.values(wf.connections).some((c) => c.main.some((outs) => outs.some((x) => x.node === name)));
const hasOutgoing = (wf, name) => !!wf.connections[name] && wf.connections[name].main.some((o) => o.length);
const suite = new Suite('Demo D - workflow audit: defect present in ORIGINAL, absent in FIXED');

// Each entry: [id, finding, test(wf) -> true when the DEFECT IS PRESENT]
const checks = [
  // ---- 2890
  [2890, 'D1-2 client_id / client_secret typed into node parameters', (wf) => T(wf, 'httpRequest').some((n) => (((n.parameters.bodyParametersUi || {}).parameter) || []).some((p) => /client_secret/.test(p.name)))],
  [2890, 'D1-3 TLS certificate validation disabled (allowUnauthorizedCerts) on the token call', (wf) => T(wf, 'httpRequest').some((n) => n.parameters.allowUnauthorizedCerts === true)],
  [2890, 'D1-4 CRM call has no retry and no timeout', (wf) => { const n = N(wf, 'Create Lead SuiteCRM'); return !n.retryOnFail && !(n.parameters.options || {}).timeout; }],
  [2890, 'D1-5 JSON body built by string interpolation (quote in a name breaks / injects)', (wf) => { const b = N(wf, 'Create Lead SuiteCRM').parameters.jsonBody; return /"first_name": "\{\{/.test(b); }],
  [2890, 'D1-6 duplicate check is case-sensitive on raw email (no normalisation)', (wf) => { const ff = N(wf, 'Form Fields').parameters.assignments.assignments.find((a) => a.name === 'Email'); return ff.value === '={{ $json.Email }}'; }],
  [2890, 'D1-7 coupon pool empty -> workflow ends silently (no empty-output branch)', (wf) => !N(wf, 'Get Coupon').alwaysOutputData && !T(wf, 'stopAndError').length],
  [2890, 'D1-8 duplicate branch has no outgoing step (user gets no outcome)', (wf) => { const o = wf.connections['Is Duplicate?'].main; return o[0].length === 0; }],
  // ---- 5418
  [5418, 'D2-1 Wait node has empty parameters (relies on the n8n default unit)', (wf) => Object.keys(N(wf, 'Wait').parameters).length === 0],
  [5418, 'D2-2 Finnhub call: no retry and no error output', (wf) => { const n = N(wf, 'HTTP Request'); return !n.retryOnFail && !n.onError; }],
  [5418, 'D2-3 Slack post: no retry and no error output', (wf) => { const n = N(wf, 'Slack'); return !n.retryOnFail && !n.onError; }],
  [5418, 'D2-4 loop end has no failure summary (done branch goes to a NoOp)', (wf) => wf.connections['Loop Over Items'].main[0].every((c) => c.node === 'No Operation, do nothing')],
  [5418, 'D2-5 headline/url inserted into Slack mrkdwn without escaping', (wf) => !/&lt;/.test(N(wf, 'Format').parameters.jsCode)],
  // ---- 13211
  [13211, 'D3-1 API key hard-coded in a node header', (wf) => T(wf, 'httpRequest').some((n) => (n.parameters.headerParameters?.parameters || []).some((p) => /key/i.test(p.name) && !String(p.value).startsWith('=')))],
  [13211, 'D3-2 "expiry" computed from SOA expire seconds (wrong data source)', (wf) => /SOA\[0\]\.expire/.test(N(wf, 'Convert Expiry Timestamp to Date').parameters.jsCode)],
  [13211, 'D3-3 three nodes continue on error and nothing reports the failures', (wf) => wf.nodes.filter((n) => n.onError === 'continueRegularOutput').length >= 3 && wf.connections['Loop Through Each Domain'].main[0].length === 0],
  [13211, 'D3-4 "Days Left" column is written empty', (wf) => N(wf, 'Write Expiry Data to Sheet').parameters.columns.value['Days Left'] === '='],
  [13211, 'D3-5 only a manual trigger although the note says it checks automatically', (wf) => T(wf, 'manualTrigger').length === 1 && T(wf, 'scheduleTrigger').length === 0],
  [13211, 'D3-6 Set node contains an assignment with an empty name', (wf) => N(wf, 'Set Sheet Configuration').parameters.assignments.assignments.some((a) => a.name === '')],
];
for (const [id, finding, defectPresent] of checks) {
  let inOrig, inFixed;
  try { inOrig = !!defectPresent(orig[id]); } catch (e) { inOrig = 'ERR ' + e.message; }
  try { inFixed = !!defectPresent(fixed[id]); } catch (e) { inFixed = false; }
  suite.check(`${finding} [orig=${inOrig ? 'DEFECT' : 'ok'} fixed=${inFixed ? 'DEFECT' : 'ok'}]`, inOrig === true && inFixed === false, `orig=${inOrig} fixed=${inFixed}`);
}

// ---- run Code-node logic with sample inputs
const run = (code, ctx) => new Function('$input', '$', '$getWorkflowStaticData', code)(ctx.$input, ctx.$, ctx.sd ? () => ctx.sd : () => ({}));
const items = [{ json: { related: 'AAPL', url: 'https://news.test/a?x=1', headline: 'Big <!channel> news & more | pipe >' } }];
const slackCtx = { $input: { first: () => items[0], all: () => items }, $: () => ({ first: () => ({ json: { ticker: 'AAPL' } }) }) };
const safe = (fn, fallback) => { try { return fn(); } catch (e) { return fallback === undefined ? 'ERR ' + e.message : fallback; } };
const origOut = safe(() => run(N(orig[5418], 'Format').parameters.jsCode, slackCtx).output);
const fixedOut = safe(() => run(N(fixed[5418], 'Format').parameters.jsCode, slackCtx).output);
suite.check('D2-5 run: original posts a raw <!channel> mention and unescaped < > into Slack text', /<!channel>/.test(origOut), origOut);
suite.check('D2-5 run: fixed escapes it (&lt;!channel&gt;), keeps a valid <url|text> link', /&lt;!channel&gt;/.test(fixedOut) && !/<!channel>/.test(fixedOut) && /<https:\/\/news\.test\/a\?x=1\|/.test(fixedOut), fixedOut);
const noNews = safe(() => run(N(fixed[5418], 'Format').parameters.jsCode, { ...slackCtx, $input: { first: () => ({ json: {} }), all: () => [{ json: {} }] } }).output);
suite.check('D2 run: fixed Format still says "No news found" for an empty result', /No news found/.test(noNews), noNews);

const soaCtx = { $input: { first: () => ({ json: { result: { records: { SOA: [{ expire: 1209600 }] } } } }) }, $: () => ({}) };
const soaOut = run(N(orig[13211], 'Convert Expiry Timestamp to Date').parameters.jsCode, soaCtx)[0].json.expireDate;
const [dd, mm, yy] = soaOut.split('-').map(Number);
const daysAhead = Math.round((new Date(yy, mm - 1, dd).getTime() - Date.now()) / 86400000);
suite.check('D3-2 run: original reports a date ~14 days ahead for any domain whose SOA expire is 1209600 (a common default), not the registration expiry', daysAhead >= 13 && daysAhead <= 15, `days ahead = ${daysAhead}`);

const rdapSample = { objectClassName: 'domain', ldhName: 'example.test', events: [{ eventAction: 'registration', eventDate: '2020-03-15T10:00:00Z' }, { eventAction: 'expiration', eventDate: '2031-03-15T10:00:00Z' }] };
const mkCtx = (json, sd) => ({ $input: { first: () => ({ json }) }, $: () => ({ item: { json: { Websites: 'Example.TEST ' } } }), sd });
const fixedCode = safe(() => N(fixed[13211], 'Read RDAP expiration event').parameters.jsCode, '');
const okOut = safe(() => run(fixedCode, mkCtx(rdapSample, {}))[0].json, {});
suite.check('D3-2 run: fixed reads the RDAP "expiration" event (RFC 9083 sample) -> 15-03-2031, March, daysLeft > 0',
  okOut.skip === false && okOut.expireDate === '15-03-2031' && okOut.expiryMonth === 'March' && okOut.daysLeft > 0 && okOut.domain === 'example.test', JSON.stringify(okOut));
const sd1 = {};
const badOut = safe(() => run(fixedCode, mkCtx({ errorCode: 404, title: 'Not Found' }, sd1))[0].json, {});
suite.check('D3-3 run: fixed turns a response without an expiration event into skip + recorded failure (no crash, no silent write)',
  badOut.skip === true && (sd1.failedDomains || []).includes('example.test'), JSON.stringify(badOut) + JSON.stringify(sd1));

// ---- secrets
const allText = Object.values(orig).concat(Object.values(fixed)).map((w) => JSON.stringify(w)).join('\n');
suite.check('no API-key-like literal remains in any shipped file (x-rapidapi-key value redacted / removed)', !/"x-rapidapi-key",\s*"value":\s*"[A-Za-z0-9]{30,}"/.test(allText), 'literal key found');

// ---- node type + version validation against the installed n8n
const nodesJson = join(root, '../.runtime/node_modules/n8n-nodes-base/dist/types/nodes.json');
if (existsSync(nodesJson)) {
  const known = new Map();   // nodes.json lists one entry per version group, so merge them
  for (const n of JSON.parse(readFileSync(nodesJson, 'utf8'))) known.set(`n8n-nodes-base.${n.name}`, (known.get(`n8n-nodes-base.${n.name}`) || []).concat(n.version));
  for (const [id, wf] of Object.entries(fixed)) {
    const bad = wf.nodes.filter((n) => !known.has(n.type) || !known.get(n.type).includes(n.typeVersion)).map((n) => `${n.name}:${n.type}@${n.typeVersion}`);
    suite.check(`fixed ${id}: every node type + version exists in installed n8n-nodes-base`, bad.length === 0, bad.join(', '));
    const dangling = Object.entries(wf.connections).flatMap(([src, c]) => [src, ...c.main.flat().map((x) => x.node)]).filter((n) => !wf.nodes.some((x) => x.name === n));
    suite.check(`fixed ${id}: every connection points at an existing node`, dangling.length === 0, dangling.join(', '));
  }
} else {
  suite.check('node type validation (NOT RUN: n8n runtime not installed, see RUNBOOK step 1)', false, 'run RUNBOOK step 1 first');
}

// ---- import into a throwaway n8n database (proves n8n itself accepts the files)
const n8nBin = join(root, '../.runtime/node_modules/n8n/bin/n8n');
if (existsSync(n8nBin)) {
  const tmp = join(root, '.tmp-import');
  rmSync(tmp, { recursive: true, force: true }); mkdirSync(tmp, { recursive: true });
  const r = spawnSync(process.execPath, [n8nBin, 'import:workflow', '--separate', `--input=${join(root, 'fixed')}`], { env: { ...process.env, N8N_USER_FOLDER: tmp, N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false' }, encoding: 'utf8', timeout: 180000 });
  const out = (r.stdout || '') + (r.stderr || '');
  suite.check('n8n import:workflow accepts all 3 fixed files (throwaway DB)', r.status === 0 && /Successfully imported 3 workflows/i.test(out), out.slice(-300));
  rmSync(tmp, { recursive: true, force: true });
} else {
  suite.check('n8n import (NOT RUN: n8n runtime not installed)', false, 'run RUNBOOK step 1 first');
}

process.exit(suite.report() ? 0 : 1);
