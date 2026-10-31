// Generates F-telegram/workflow.json (and planted-defect variants).
// Usage: node build.mjs | node build.mjs --plant lookup-always-succeeds
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { node, webhook, code, respond, sticky, connections, workflow } from '../lib/wf.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const plantIdx = process.argv.indexOf('--plant');
const plant = plantIdx > -1 ? process.argv[plantIdx + 1] : null;

// Local mock replaces https://api.telegram.org/bot<token>/sendMessage. No token, no real bot.
const MOCK_SEND_URL = 'http://127.0.0.1:5682/mock-telegram/sendMessage';

const stateInit = `
const sd = $getWorkflowStaticData('global');
sd.users = sd.users || {};          // telegram user id -> record
sd.byUsername = sd.byUsername || {}; // current username (lowercase) -> user id
sd.oldUsernames = sd.oldUsernames || {}; // previous username -> user id (resolves with a warning)
sd.traders = sd.traders || {};      // trader_id -> { trader_id, name, telegram_username, bound_user_id }
sd.seenUpdates = sd.seenUpdates || {};
sd.undelivered = sd.undelivered || [];
sd.stats = sd.stats || {};
`;

const handleUpdateCode = `${stateInit}
const body = $input.first().json.body;
const done = (action, extra) => [{ json: { action, send: null, ...extra } }];
if (!body || typeof body !== 'object' || typeof body.update_id !== 'number') return done('ignored_malformed', {});
if (sd.seenUpdates[body.update_id]) return done('duplicate_update', { update_id: body.update_id });
sd.seenUpdates[body.update_id] = Date.now();
const uk = Object.keys(sd.seenUpdates);
if (uk.length > 2000) { for (const k of uk.slice(0, uk.length - 2000)) delete sd.seenUpdates[k]; }

// Bot blocked / unblocked by the user
if (body.my_chat_member) {
  const m = body.my_chat_member;
  const u = sd.users[m.from && m.from.id];
  if (!u || !m.chat || m.chat.type !== 'private' || !m.new_chat_member) return done('ignored', {});
  u.blocked = m.new_chat_member.status === 'kicked';
  return done(u.blocked ? 'marked_blocked' : 'marked_unblocked', { user_id: u.user_id });
}

const msg = body.message || body.edited_message;
if (!msg || !msg.from || !msg.chat) return done('ignored_no_message', {});
if (msg.chat.type !== 'private') return done('ignored_not_private_chat', { chat_type: msg.chat.type });
if (msg.from.is_bot) return done('ignored_bot_sender', {});

const uid = String(msg.from.id);
const uname = typeof msg.from.username === 'string' && msg.from.username ? msg.from.username.toLowerCase() : null;
const text = typeof msg.text === 'string' ? msg.text.trim() : '';
const startMatch = /^\\/start(?:@\\w+)?(?:\\s+(\\S+))?$/.exec(text);
const now = new Date().toISOString();
let user = sd.users[uid];

const claimUsername = (u, name) => {
  if (!name) return;
  const prevOwner = sd.byUsername[name];
  if (prevOwner && prevOwner !== u.user_id && sd.users[prevOwner]) { sd.users[prevOwner].username = null; sd.users[prevOwner].username_lost = name; }
  delete sd.oldUsernames[name];
  sd.byUsername[name] = u.user_id;
  u.username = name;
};
const syncUsername = (u) => {
  if (u.username === uname) return null;
  const old = u.username;
  if (old) { sd.oldUsernames[old] = u.user_id; if (sd.byUsername[old] === u.user_id) delete sd.byUsername[old]; u.username_history.push({ username: old, changed_at: now }); }
  claimUsername(u, uname);
  return old ? 'username_changed' : 'username_set';
};

if (!startMatch) {
  if (!user) return done('not_registered', { send: { chat_id: msg.chat.id, text: 'Please send /start to connect this chat.' } });
  user.last_seen = now; user.blocked = false;
  const change = syncUsername(user);
  return done(change || 'seen', { user_id: user.user_id, username: user.username });
}

const payload = startMatch[1] || null;
let action;
if (!user) {
  user = { user_id: uid, chat_id: msg.chat.id, username: null, first_name: msg.from.first_name || '', registered_at: now, last_seen: now, username_history: [], blocked: false };
  sd.users[uid] = user;
  claimUsername(user, uname);
  action = uname ? 'registered' : 'registered_no_username';
} else {
  user.last_seen = now; user.blocked = false; user.chat_id = msg.chat.id;
  const change = syncUsername(user);
  action = change || 'already_registered';
}

// Deep link /start <trader_id> binds the trader record to this Telegram user id (survives username changes).
let bound = null, bindConflict = null;
if (payload && sd.traders[payload]) {
  const t = sd.traders[payload];
  if (!t.bound_user_id || t.bound_user_id === uid) { t.bound_user_id = uid; bound = t.trader_id; }
  else bindConflict = t.trader_id;
}

let reply;
if (action === 'already_registered') reply = 'You are already connected. Nothing more to do.';
else if (!user.username) reply = 'Connected, but you have no Telegram username. Set one in Settings and send /start again so we can find you.';
else reply = 'Connected. You will receive your trader notifications in this chat.';
return done(action, { user_id: uid, username: user.username, bound_trader: bound, bind_conflict: bindConflict, send: { chat_id: msg.chat.id, text: reply } });
`;

const updateResultCode = `
const h = $('Handle update').item.json;
const r = $input.first().json;
let sent = null;
if (h.send) sent = !r.error && typeof r.statusCode === 'number' && r.statusCode >= 200 && r.statusCode < 300;
return [{ json: { ok: true, action: h.action, user_id: h.user_id || null, username: h.username || null, bound_trader: h.bound_trader || null, bind_conflict: h.bind_conflict || null, reply_sent: sent } }];
`;

const lookupCode = `${stateInit}
const body = $input.first().json.body || {};
const fail = (code, status, message, extra) => {
  if (code !== 'unknown_trader') sd.undelivered.push({ ts: new Date().toISOString(), trader_id: body.trader_id, status, reason: message });
  if (sd.undelivered.length > 200) sd.undelivered = sd.undelivered.slice(-200);
  return [{ json: { send: null, http_code: code, response: { status, message, trader_id: body.trader_id || null, delivered: false, ...extra } } }];
};
if (typeof body.trader_id !== 'string' || !body.trader_id) return [{ json: { send: null, http_code: 400, response: { status: 'bad_request', message: 'trader_id (string) is required', delivered: false } } }];
const text = typeof body.text === 'string' && body.text ? body.text.slice(0, 1000) : (typeof body.sku === 'string' && body.sku ? 'New SKU assigned to you: ' + body.sku.slice(0, 100) : null);
if (!text) return [{ json: { send: null, http_code: 400, response: { status: 'bad_request', message: 'text or sku is required', delivered: false } } }];
const t = sd.traders[body.trader_id];
if (!t) return fail(404, 'unknown_trader', 'No trader record with this id.');

let user = null, matchedBy = null, warning = null;
if (t.bound_user_id && sd.users[t.bound_user_id]) { user = sd.users[t.bound_user_id]; matchedBy = 'bound_user_id'; }
if (!user) {
  const raw = String(t.telegram_username || '').trim().replace(/^https?:\\/\\/t\\.me\\//i, '').replace(/^@/, '').toLowerCase();
  if (!raw) return fail(422, 'no_username_on_record', 'This trader has no Telegram username on record. Add one, or send them the bot link with ?start=' + t.trader_id + '.');
  if (!/^[a-z][a-z0-9_]{4,31}$/.test(raw)) return fail(422, 'invalid_username_on_record', 'Username on record is not a valid Telegram username: ' + raw, { username: raw });
  const id = sd.byUsername[raw] || sd.oldUsernames[raw];
  ${plant === 'lookup-always-succeeds' ? `// PLANTED DEFECT: when the username is unknown, fall back to the first registered user instead of failing
  const fallback = Object.values(sd.users)[0];
  user = (id && sd.users[id]) || fallback || null;
  if (!user) return fail(409, 'needs_start', 'Nobody has started the bot yet.', { username: raw });
  matchedBy = 'username';` : `if (!id || !sd.users[id]) return fail(409, 'needs_start', 'Message NOT sent. @' + raw + ' has not started the bot yet. Ask them to open the bot in Telegram and press Start (send /start).', { username: raw });
  user = sd.users[id];
  matchedBy = sd.byUsername[raw] ? 'username' : 'previous_username';
  if (matchedBy === 'previous_username') warning = 'Record uses @' + raw + ' but this person is now @' + (user.username || 'unknown') + '. Update the trader record.';`}
}
if (user.blocked) return fail(409, 'blocked_bot', 'Message NOT sent. This user blocked the bot. Ask them to unblock it and send /start.', { chat_id: user.chat_id });
return [{ json: { trader_id: t.trader_id, user_id: user.user_id, matched_by: matchedBy, warning, send: { chat_id: user.chat_id, text } } }];
`;

const finishNotifyCode = `
const sd = $getWorkflowStaticData('global');
const l = $('Look up trader').item.json;
const r = $input.first().json;
const status = typeof r.statusCode === 'number' ? r.statusCode : null;
const tgDesc = r.body && r.body.description ? String(r.body.description).slice(0, 200) : (r.error ? String(r.error.message || r.error).slice(0, 200) : null);
if (status !== null && status >= 200 && status < 300) {
  return [{ json: { http_code: 200, response: { status: 'sent', delivered: true, trader_id: l.trader_id, chat_id: l.send.chat_id, matched_by: l.matched_by, warning: l.warning || null } } }];
}
sd.undelivered = sd.undelivered || [];
let st = 'send_failed', msg = 'Telegram refused the message: ' + tgDesc;
if (status === 403) {
  st = 'blocked_bot'; msg = 'Message NOT sent. Telegram says the user blocked the bot (' + tgDesc + '). Ask them to unblock it and send /start.';
  if (sd.users[l.user_id]) sd.users[l.user_id].blocked = true;
}
sd.undelivered.push({ ts: new Date().toISOString(), trader_id: l.trader_id, status: st, reason: msg });
return [{ json: { http_code: st === 'blocked_bot' ? 409 : 502, response: { status: st, delivered: false, trader_id: l.trader_id, chat_id: l.send.chat_id, message: msg } } }];
`;

const sendNode = (name, position) => node(name, 'httpRequest', 4.2, {
  method: 'POST', url: MOCK_SEND_URL, sendBody: true, specifyBody: 'json',
  jsonBody: '={{ JSON.stringify({ chat_id: $json.send.chat_id, text: $json.send.text }) }}',
  options: { timeout: 3000, response: { response: { fullResponse: true, neverError: true, responseFormat: 'json' } } },
}, position, { onError: 'continueRegularOutput', notes: 'MOCK. In production this is https://api.telegram.org/bot<TOKEN>/sendMessage with the token held in an n8n credential, never in the workflow.' });

const nodes = [
  webhook('Telegram update webhook', 'f-telegram', 'POST', [0, 200]),
  code('Handle update', handleUpdateCode, [240, 200]),
  node('Send reply?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'loose' }, combinator: 'and',
      conditions: [{ id: 'u-send', leftValue: '={{ $json.send }}', rightValue: '', operator: { type: 'object', operation: 'notEmpty', singleValue: true } }] }, options: {},
  }, [480, 200]),
  sendNode('MOCK Telegram sendMessage (reply)', [720, 100]),
  code('Update result', updateResultCode, [960, 200]),
  respond('Respond update', '={{ $json }}', [1200, 200]),
  code('Update result (nothing to send)', `const h = $input.first().json; return [{ json: { ok: true, action: h.action, user_id: h.user_id || null, username: h.username || null, reply_sent: null } }];`, [720, 320]),

  webhook('Notify trader webhook', 'f-notify', 'POST', [0, 600]),
  code('Look up trader', lookupCode, [240, 600]),
  node('Found a chat?', 'if', 2.2, {
    conditions: { options: { version: 2, caseSensitive: true, typeValidation: 'loose' }, combinator: 'and',
      conditions: [{ id: 'n-send', leftValue: '={{ $json.send }}', rightValue: '', operator: { type: 'object', operation: 'notEmpty', singleValue: true } }] }, options: {},
  }, [480, 600]),
  sendNode('MOCK Telegram sendMessage (notify)', [720, 520]),
  code('Finish notify', finishNotifyCode, [960, 520]),
  respond('Respond notify', '={{ $json.response }}', [1200, 600], '={{ $json.http_code }}'),
  respond('Respond notify (no chat)', '={{ $json.response }}', [720, 720], '={{ $json.http_code }}'),

  webhook('Seed traders webhook', 'f-seed', 'POST', [0, 1000]),
  code('Seed traders', `${stateInit}
const b = $input.first().json.body || {};
if (!Array.isArray(b.traders)) return [{ json: { seeded: 0, error: 'traders array required' } }];
sd.traders = {}; sd.users = {}; sd.byUsername = {}; sd.oldUsernames = {}; sd.seenUpdates = {}; sd.undelivered = [];
for (const t of b.traders) { if (t && typeof t.trader_id === 'string') sd.traders[t.trader_id] = { trader_id: t.trader_id, name: t.name || '', telegram_username: t.telegram_username == null ? '' : String(t.telegram_username), bound_user_id: null }; }
return [{ json: { seeded: Object.keys(sd.traders).length } }];`, [240, 1000]),
  respond('Respond seed', '={{ $json }}', [480, 1000]),

  webhook('State viewer webhook', 'f-state', 'GET', [0, 1200]),
  code('Read state', `${stateInit}
return [{ json: { users: Object.values(sd.users), user_count: Object.keys(sd.users).length, traders: Object.values(sd.traders), undelivered: sd.undelivered } }];`, [240, 1200]),
  respond('Respond state', '={{ $json }}', [480, 1200]),
  sticky('Note - what this is', '## Demo F: Telegram username to chat_id\nBots cannot message a @username. The user must press Start; this workflow stores username -> chat_id (keyed on the immutable Telegram user id), then looks the trader up and sends.\nThe Telegram API is replaced by a local MOCK. No bot token exists anywhere in this demo. The traders table is a seeded stand-in for Airtable/Sheets.', [0, -140], 640, 180),
];

const conns = connections([
  ['Telegram update webhook', 'Handle update'],
  ['Handle update', 'Send reply?'],
  ['Send reply?', 'MOCK Telegram sendMessage (reply)', 0],
  ['Send reply?', 'Update result (nothing to send)', 1],
  ['MOCK Telegram sendMessage (reply)', 'Update result'],
  ['Update result', 'Respond update'],
  ['Update result (nothing to send)', 'Respond update'],
  ['Notify trader webhook', 'Look up trader'],
  ['Look up trader', 'Found a chat?'],
  ['Found a chat?', 'MOCK Telegram sendMessage (notify)', 0],
  ['Found a chat?', 'Respond notify (no chat)', 1],
  ['MOCK Telegram sendMessage (notify)', 'Finish notify'],
  ['Finish notify', 'Respond notify'],
  ['Seed traders webhook', 'Seed traders'],
  ['Seed traders', 'Respond seed'],
  ['State viewer webhook', 'Read state'],
  ['Read state', 'Respond state'],
]);

const wf = workflow('demoFtelegram0001', plant ? `Demo F Telegram (PLANTED ${plant})` : 'Demo F - Telegram username to chat ID', nodes, conns);
const out = plant ? join(here, 'tests/planted', `${plant}.json`) : join(here, 'workflow.json');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(wf, null, 2));
console.log('wrote', out);
