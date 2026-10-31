// Builds D-audit/fixed/*.json from D-audit/original/*.json by applying the fixes listed in reports/AUDIT-*.md.
// Deterministic: re-running produces identical output. Run: node D-audit/fix.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const load = (id) => JSON.parse(readFileSync(join(here, 'original', `template-${id}.json`), 'utf8'));
const save = (id, wf) => { mkdirSync(join(here, 'fixed'), { recursive: true }); writeFileSync(join(here, 'fixed', `template-${id}.fixed.json`), JSON.stringify(wf, null, 2)); };
const byName = (wf, name) => { const n = wf.nodes.find((x) => x.name === name); if (!n) throw new Error('node not found: ' + name); return n; };
const drop = (wf, names) => {
  wf.nodes = wf.nodes.filter((n) => !names.includes(n.name));
  for (const n of names) delete wf.connections[n];
  for (const src of Object.keys(wf.connections)) wf.connections[src].main = wf.connections[src].main.map((outs) => outs.filter((c) => !names.includes(c.node)));
};
const link = (wf, from, to, out = 0) => {
  wf.connections[from] = wf.connections[from] || { main: [] };
  while (wf.connections[from].main.length <= out) wf.connections[from].main.push([]);
  wf.connections[from].main[out].push({ node: to, type: 'main', index: 0 });
};
const unlink = (wf, from, out) => { wf.connections[from].main[out] = []; };
let uid = 0;
const add = (wf, name, type, typeVersion, parameters, position, extra = {}) => {
  wf.nodes.push({ parameters, id: `fix-${++uid}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name, type: `n8n-nodes-base.${type}`, typeVersion, position, ...extra });
  return name;
};
const ifNode = (id, leftValue, operation, type = 'string', rightValue = '') => ({
  conditions: { options: { version: 2, leftValue: '', caseSensitive: true, typeValidation: 'loose' }, combinator: 'and',
    conditions: [{ id, leftValue, rightValue, operator: { type, operation, ...(rightValue === '' ? { singleValue: true } : {}) } }] }, options: {},
});

// ---------------------------------------------------------------- 2890: lead + coupon -> SuiteCRM
{
  const wf = load(2890);
  wf.name = 'FIXED - ' + wf.name;
  drop(wf, ['Token SuiteCRM']);   // Webhook + Respond OK/KO are the author's documented optional external-form entry: left as is

  const ff = byName(wf, 'Form Fields');
  for (const a of ff.parameters.assignments.assignments) a.value = a.name === 'Email' ? '={{ String($json.Email).trim().toLowerCase() }}' : `={{ String($json.${a.name}).trim() }}`;

  const dup = byName(wf, 'Is Duplicate?');
  dup.parameters = ifNode('dup-1', "={{ String($json.EMAIL || '').trim().toLowerCase() }}", 'equals', 'string', "={{ $('Form Fields').item.json.Email }}");
  byName(wf, 'Duplicate Lead?').alwaysOutputData = true;

  const coupon = byName(wf, 'Get Coupon');
  coupon.alwaysOutputData = true;
  add(wf, 'Coupon available?', 'if', 2.2, ifNode('cp-1', '={{ $json.COUPON }}', 'notEmpty'), [1280, 520]);
  add(wf, 'Stop: no coupons left', 'stopAndError', 1, { errorType: 'errorMessage', errorMessage: 'No unassigned coupon left in the sheet. Lead was NOT created in SuiteCRM. Add coupons and resubmit.' }, [1520, 620]);
  add(wf, 'Duplicate lead - ignored', 'noOp', 1, {}, [1280, 300]);

  const create = byName(wf, 'Create Lead SuiteCRM');
  create.parameters = {
    method: 'POST', url: 'https://SUITECRMURL/Api/V8/module',
    authentication: 'genericCredentialType', genericAuthType: 'oAuth2Api',
    sendHeaders: true, headerParameters: { parameters: [{ name: 'Content-Type', value: 'application/vnd.api+json' }] },
    sendBody: true, specifyBody: 'json',
    jsonBody: "={{ JSON.stringify({ data: { type: 'Leads', attributes: { first_name: $('Form Fields').item.json.Name, last_name: $('Form Fields').item.json.Surname, email1: $('Form Fields').item.json.Email, phone_mobile: $('Form Fields').item.json.Phone, coupon_c: $('Get Coupon').item.json.COUPON } } }) }}",
    options: { timeout: 15000, response: { response: { responseFormat: 'json' } } },
  };
  create.credentials = { oAuth2Api: { id: 'suitecrm-oauth2', name: 'SuiteCRM OAuth2 client credentials (create this credential)' } };
  create.retryOnFail = true; create.maxTries = 3; create.waitBetweenTries = 2000;

  unlink(wf, 'Get Coupon', 0);
  link(wf, 'Get Coupon', 'Coupon available?');
  link(wf, 'Coupon available?', 'Create Lead SuiteCRM', 0);
  link(wf, 'Coupon available?', 'Stop: no coupons left', 1);
  link(wf, 'Is Duplicate?', 'Duplicate lead - ignored', 0);
  save(2890, wf);
}

// ---------------------------------------------------------------- 5418: FinnHub -> Slack
{
  const wf = load(5418);
  wf.name = 'FIXED - ' + wf.name;

  byName(wf, 'Wait').parameters = { amount: 5, unit: 'seconds' };

  const http = byName(wf, 'HTTP Request');
  http.retryOnFail = true; http.maxTries = 3; http.waitBetweenTries = 2000; http.onError = 'continueErrorOutput';
  http.parameters.options = { timeout: 15000 };

  const slack = byName(wf, 'Slack');
  slack.retryOnFail = true; slack.maxTries = 3; slack.waitBetweenTries = 2000; slack.onError = 'continueErrorOutput';

  byName(wf, 'Prep Tickers').parameters.jsCode = byName(wf, 'Prep Tickers').parameters.jsCode.replace('let output = [];', "$getWorkflowStaticData('global').failedTickers = [];\nlet output = [];");

  byName(wf, 'Format').parameters.jsCode = `const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const safeUrl = (u) => (/^https?:\\/\\//i.test(String(u)) ? String(u).replace(/[<>|\\s]/g, (c) => encodeURIComponent(c)) : '');
const first = $input.first().json;
const ticker = first.related ? first.related : $('Loop Over Items').first().json.ticker;
let msg = '*' + esc(ticker) + '* - Daily Market News :newspaper: \\n\\n';
if (first.related) {
  let count = 0;
  for (const item of $input.all()) {
    if (count++ >= 5) break;
    const url = safeUrl(item.json.url);
    msg += url ? '- <' + url + '|' + esc(item.json.headline) + '>\\n' : '- ' + esc(item.json.headline) + '\\n';
  }
} else {
  msg += 'No news found for this ticker';
}
return { output: msg };`;

  add(wf, 'Record failed ticker', 'code', 2, { jsCode: "const sd = $getWorkflowStaticData('global');\nsd.failedTickers = sd.failedTickers || [];\nconst t = $input.first().json.ticker || $('Loop Over Items').first().json.ticker;\nsd.failedTickers.push(t);\nreturn [{ json: { failed_ticker: t } }];" }, [900, 700]);
  add(wf, 'List failed tickers', 'code', 2, { jsCode: "const failed = $getWorkflowStaticData('global').failedTickers || [];\nreturn [{ json: { failed, count: failed.length } }];" }, [900, 100]);
  add(wf, 'Any failures?', 'if', 2.2, ifNode('fail-1', '={{ $json.count }}', 'gt', 'number', 0), [1100, 100]);
  add(wf, 'Fail run loudly', 'stopAndError', 1, { errorType: 'errorMessage', errorMessage: '=Daily market news incomplete. Failed tickers: {{ $json.failed.join(", ") }}' }, [1300, 0]);

  unlink(wf, 'Loop Over Items', 0);
  link(wf, 'Loop Over Items', 'List failed tickers', 0);
  link(wf, 'List failed tickers', 'Any failures?');
  link(wf, 'Any failures?', 'Fail run loudly', 0);
  link(wf, 'Any failures?', 'No Operation, do nothing', 1);
  link(wf, 'HTTP Request', 'Record failed ticker', 1);
  link(wf, 'Slack', 'Record failed ticker', 1);
  link(wf, 'Record failed ticker', 'Wait');
  save(5418, wf);
}

// ---------------------------------------------------------------- 13211: domain expiry
{
  const wf = load(13211);
  wf.name = 'FIXED - Track domain expiry dates (RDAP) with Google Sheets';
  wf.settings = { executionOrder: 'v1' };
  wf.active = false;

  const http = byName(wf, 'Fetch DNS Records via WHOIS API');
  http.name = 'Fetch RDAP record';
  wf.connections['Fetch RDAP record'] = wf.connections['Fetch DNS Records via WHOIS API']; delete wf.connections['Fetch DNS Records via WHOIS API'];
  for (const src of Object.keys(wf.connections)) for (const outs of wf.connections[src].main) for (const c of outs) if (c.node === 'Fetch DNS Records via WHOIS API') c.node = 'Fetch RDAP record';
  http.parameters = { method: 'GET', url: "={{ 'https://rdap.org/domain/' + encodeURIComponent(String($json.Websites || '').trim().toLowerCase()) }}", options: { timeout: 20000, redirect: { redirect: { followRedirects: true, maxRedirects: 5 } } } };
  http.retryOnFail = true; http.maxTries = 3; http.waitBetweenTries = 3000; http.onError = 'continueErrorOutput';

  const conv = byName(wf, 'Convert Expiry Timestamp to Date');
  conv.name = 'Read RDAP expiration event';
  wf.connections['Read RDAP expiration event'] = wf.connections['Convert Expiry Timestamp to Date']; delete wf.connections['Convert Expiry Timestamp to Date'];
  for (const src of Object.keys(wf.connections)) for (const outs of wf.connections[src].main) for (const c of outs) if (c.node === 'Convert Expiry Timestamp to Date') c.node = 'Read RDAP expiration event';
  conv.onError = undefined; delete conv.onError;
  conv.parameters.jsCode = `// RDAP (RFC 9083): registration expiry is the event with eventAction "expiration".
const domain = String($('Loop Through Each Domain').item.json.Websites || '').trim().toLowerCase();
const events = Array.isArray($input.first().json.events) ? $input.first().json.events : [];
const exp = events.find((e) => e && e.eventAction === 'expiration' && typeof e.eventDate === 'string');
const d = exp ? new Date(exp.eventDate) : null;
if (!d || Number.isNaN(d.getTime())) {
  const sd = $getWorkflowStaticData('global');
  sd.failedDomains = sd.failedDomains || [];
  sd.failedDomains.push(domain);
  return [{ json: { skip: true, domain, reason: 'no expiration event in RDAP response' } }];
}
const pad = (n) => String(n).padStart(2, '0');
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const daysLeft = Math.ceil((d.getTime() - Date.now()) / 86400000);
return [{ json: { skip: false, domain, expireDate: pad(d.getUTCDate()) + '-' + pad(d.getUTCMonth() + 1) + '-' + d.getUTCFullYear(), expiryMonth: months[d.getUTCMonth()], expiryYear: String(d.getUTCFullYear()), daysLeft } }];`;

  const write = byName(wf, 'Write Expiry Data to Sheet');
  write.onError = 'continueErrorOutput'; write.retryOnFail = true; write.maxTries = 3; write.waitBetweenTries = 3000;
  const v = write.parameters.columns.value;
  v.Websites = "={{ $json.domain }}";
  v['Days Left'] = '={{ $json.daysLeft }}';
  v['Expiry Year'] = '={{ $json.expiryYear }}';
  v['Expiry Month'] = '={{ $json.expiryMonth }}';
  v['Domain Expiry'] = '={{ $json.expireDate }}';

  // RDAP lookups do not need an API key: remove the hard-coded one with the old node. Empty assignment in the Set node removed.
  const cfg = byName(wf, 'Set Sheet Configuration');
  cfg.parameters.assignments.assignments = cfg.parameters.assignments.assignments.filter((a) => a.name !== '');

  add(wf, 'Skipped?', 'if', 2.2, ifNode('skip-1', '={{ $json.skip }}', 'true', 'boolean'), [1560, 300]);
  add(wf, 'Record failed domain', 'code', 2, { jsCode: "const sd = $getWorkflowStaticData('global');\nsd.failedDomains = sd.failedDomains || [];\nconst d = String($input.first().json.Websites || $('Loop Through Each Domain').first().json.Websites || 'unknown').trim().toLowerCase();\nsd.failedDomains.push(d);\nreturn [{ json: { failed_domain: d } }];" }, [1560, 600]);
  add(wf, 'Reset failures', 'code', 2, { jsCode: "const sd = $getWorkflowStaticData('global');\nsd.failedDomains = [];\nsd.expiring = [];\nreturn $input.all();" }, [480, 300]);
  add(wf, 'Collect expiring', 'code', 2, { jsCode: "const sd = $getWorkflowStaticData('global');\nsd.expiring = sd.expiring || [];\nconst r = $('Read RDAP expiration event').item.json;\nif (r.daysLeft <= 30) sd.expiring.push({ domain: r.domain, daysLeft: r.daysLeft, expires: r.expireDate });\nreturn $input.all();" }, [1900, 300]);
  add(wf, 'Final report', 'code', 2, { jsCode: "const sd = $getWorkflowStaticData('global');\nreturn [{ json: { failed_domains: sd.failedDomains || [], expiring_within_30_days: sd.expiring || [] } }];" }, [900, 100]);
  add(wf, 'Run weekly', 'scheduleTrigger', 1.2, { rule: { interval: [{ field: 'weeks', weeksInterval: 1, triggerAtDay: [1], triggerAtHour: 7 }] } }, [0, 500]);
  add(wf, 'Any failed domains?', 'if', 2.2, ifNode('fd-1', '={{ $json.failed_domains.length }}', 'gt', 'number', 0), [1100, 100]);
  add(wf, 'Fail run loudly', 'stopAndError', 1, { errorType: 'errorMessage', errorMessage: '=Domain expiry check incomplete. Failed: {{ $json.failed_domains.join(", ") }}' }, [1300, 0]);

  // wiring: trigger -> config -> reset -> read sheet ; loop done -> report ; per-domain chain with skip/failed branches
  link(wf, 'Run weekly', 'Set Sheet Configuration');
  unlink(wf, 'Set Sheet Configuration', 0);
  link(wf, 'Set Sheet Configuration', 'Reset failures');
  link(wf, 'Reset failures', 'Read All Domains from Sheet');
  link(wf, 'Loop Through Each Domain', 'Final report', 0);
  link(wf, 'Final report', 'Any failed domains?');
  link(wf, 'Any failed domains?', 'Fail run loudly', 0);
  unlink(wf, 'Fetch RDAP record', 0);
  link(wf, 'Fetch RDAP record', 'Read RDAP expiration event', 0);
  link(wf, 'Fetch RDAP record', 'Record failed domain', 1);
  unlink(wf, 'Read RDAP expiration event', 0);
  link(wf, 'Read RDAP expiration event', 'Skipped?');
  link(wf, 'Skipped?', 'Pause Before Next Domain', 0);
  link(wf, 'Skipped?', 'Write Expiry Data to Sheet', 1);
  unlink(wf, 'Write Expiry Data to Sheet', 0);
  link(wf, 'Write Expiry Data to Sheet', 'Collect expiring', 0);
  link(wf, 'Write Expiry Data to Sheet', 'Record failed domain', 1);
  link(wf, 'Collect expiring', 'Pause Before Next Domain');
  link(wf, 'Record failed domain', 'Pause Before Next Domain');
  byName(wf, 'Pause Before Next Domain').parameters = { amount: 2, unit: 'seconds' };
  save(13211, wf);
}
console.log('wrote fixed/*.json');
