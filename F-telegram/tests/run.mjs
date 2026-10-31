// Demo F test driver: Telegram-update-shaped payloads into the RUNNING n8n; Telegram sendMessage is a local mock.
// Run: node F-telegram/tests/run.mjs
import { startSink } from '../../lib/mock-servers.mjs';
import { post, get, requireN8n, Suite } from '../../lib/testkit.mjs';

await requireN8n('f-state');
const sink = await startSink();
const suite = new Suite('Demo F - Telegram username to chat_id (real n8n, mock Telegram)');
const tgCalls = () => sink.callsFor('/mock-telegram/sendMessage');

let updateId = 1000;
const user = (id, username, first = 'Test') => ({ id, is_bot: false, first_name: first, ...(username ? { username } : {}) });
const msgUpdate = (from, text, chat = { id: from.id, type: 'private' }, id = ++updateId) => ({ update_id: id, message: { message_id: id, from, chat: { ...chat, ...(chat.type === 'private' ? { first_name: from.first_name } : {}) }, date: 1760000000, text } });

// n8n persists static data after answering, so poll /f-state until the expected condition holds.
async function state(cond) {
  for (let i = 0; i < 50; i++) {
    const s = (await get('f-state')).json;
    if (!cond || cond(s)) return s;
    await new Promise((r) => setTimeout(r, 100));
  }
  return (await get('f-state')).json;
}
const start = async (from, text = '/start', id) => {
  const body = msgUpdate(from, text, undefined, id);
  const r = await post('f-telegram', body);
  await new Promise((res) => setTimeout(res, 150));
  return r;
};
const notify = async (trader_id, sku = 'SKU-1001') => {
  const before = tgCalls().length;
  const r = await post('f-notify', { trader_id, sku });
  return { ...r, sent: tgCalls().slice(before) };
};

try {
  const seed = await post('f-seed', { traders: [
    { trader_id: 'T1', name: 'Alice', telegram_username: '@Alice_Trader' },
    { trader_id: 'T2', name: 'Bob', telegram_username: 'bob_trader' },
    { trader_id: 'T3', name: 'Carol (never starts the bot)', telegram_username: '@carol_fx' },
    { trader_id: 'T4', name: 'No username on record', telegram_username: '' },
    { trader_id: 'T5', name: 'Dave (blocks the bot)', telegram_username: '@dave_blocked' },
    { trader_id: 'T6', name: 'Frank (deep-link bound)', telegram_username: '@frank_t' },
    { trader_id: 'T7', name: 'Gina (t.me URL form)', telegram_username: 'https://t.me/Gina_Trader' },
    { trader_id: 'T8', name: 'Invalid handle', telegram_username: '@x' },
    { trader_id: 'T9', name: 'Alice again (UPPER case record)', telegram_username: '@ALICE_TRADER' },
  ] });
  suite.check('01 seed: 9 traders loaded', seed.json && seed.json.seeded === 9, seed.text);

  // The core bug being fixed: sending before the user pressed Start must fail LOUDLY.
  const early = await notify('T1');
  suite.check('02 notify before the user ever started the bot -> 409 needs_start, nothing sent',
    early.status === 409 && early.json.status === 'needs_start' && early.json.delivered === false && /\/start/.test(early.json.message) && early.sent.length === 0, early.text);

  const alice = user(1001, 'Alice_Trader', 'Alice');
  const r1 = await start(alice);
  suite.check('03 Alice /start -> registered, welcome sent to her chat 1001',
    r1.json && r1.json.action === 'registered' && r1.json.reply_sent === true && tgCalls().at(-1).body.chat_id === 1001, r1.text);
  const bob = user(1002, 'bob_trader', 'Bob');
  const rb = await start(bob);
  const gina = user(1007, 'gina_trader', 'Gina');
  await start(gina);
  const dave = user(666, 'dave_blocked', 'Dave');
  await start(dave);
  const frank = user(1006, 'frank_t', 'Frank');
  const rf = await start(frank, '/start T6');
  const nameless = user(1099, null, 'Nameless');
  const rn = await start(nameless);
  suite.check('04 Bob, Gina, Dave, Frank, Nameless all /start (multi-user)', rb.json.action === 'registered', rb.text);
  suite.check('05 deep link "/start T6" binds trader T6 to Frank\'s Telegram user id', rf.json.bound_trader === 'T6', rf.text);
  suite.check('06 user without a Telegram username: registered, told to set one (not silently stored)',
    rn.json.action === 'registered_no_username' && /username/i.test(tgCalls().at(-1).body.text), rn.text + ' / ' + JSON.stringify(tgCalls().at(-1)));

  const n1 = await notify('T1', 'SKU-AAA');
  suite.check('07 notify T1 -> sent to chat 1001 only, text carries the SKU',
    n1.status === 200 && n1.json.status === 'sent' && n1.sent.length === 1 && n1.sent[0].body.chat_id === 1001 && /SKU-AAA/.test(n1.sent[0].body.text), n1.text);
  const n2 = await notify('T2', 'SKU-BBB');
  suite.check('08 notify T2 -> chat 1002 (multi-user routing is per trader, not "last/first user")',
    n2.json.status === 'sent' && n2.sent.length === 1 && n2.sent[0].body.chat_id === 1002, n2.text);
  const n7 = await notify('T7', 'SKU-GGG');
  suite.check('09 record written as https://t.me/Gina_Trader still resolves -> chat 1007',
    n7.json.status === 'sent' && n7.sent[0].body.chat_id === 1007, n7.text);
  const n9 = await notify('T9', 'SKU-AAA2');
  suite.check('10 record "@ALICE_TRADER" matches Alice case-insensitively -> chat 1001',
    n9.json.status === 'sent' && n9.sent[0].body.chat_id === 1001, n9.text);

  // User who never started the bot (other users exist, so a lookup that "always succeeds" would misdeliver).
  const n3 = await notify('T3', 'SKU-CCC');
  suite.check('11 Carol never started: 409 needs_start naming @carol_fx and "/start"; NOTHING sent to anyone',
    n3.status === 409 && n3.json.status === 'needs_start' && n3.json.delivered === false && /carol_fx/.test(n3.json.message) && /\/start/.test(n3.json.message) && n3.sent.length === 0, n3.text + ' sent=' + n3.sent.length);
  const n4 = await notify('T4');
  suite.check('12 trader with empty username on record -> 422 no_username_on_record', n4.status === 422 && n4.json.status === 'no_username_on_record' && n4.sent.length === 0, n4.text);
  const n8 = await notify('T8');
  suite.check('13 invalid handle "@x" on record -> 422 invalid_username_on_record', n8.status === 422 && n8.json.status === 'invalid_username_on_record' && n8.sent.length === 0, n8.text);
  const n99 = await notify('T99');
  suite.check('14 unknown trader id -> 404 unknown_trader', n99.status === 404 && n99.json.status === 'unknown_trader' && n99.sent.length === 0, n99.text);
  const nbad = await post('f-notify', {});
  suite.check('15 request without trader_id -> 400 bad_request', nbad.status === 400 && nbad.json.status === 'bad_request', nbad.text);

  // Duplicate /start
  const before = (await state()).user_count;
  const firstId = ++updateId;
  const first = await post('f-telegram', msgUpdate(alice, '/start', undefined, firstId));
  const replay = await post('f-telegram', msgUpdate(alice, '/start', undefined, firstId));
  const afterDup = await state();
  suite.check('16 duplicate /start, NEW update_id: already_registered, still ONE row per user',
    first.json.action === 'already_registered' && afterDup.users.filter((u) => u.user_id === '1001').length === 1 && afterDup.user_count === before, first.text + ' users=' + afterDup.user_count);
  suite.check('17 Telegram redelivers the SAME update_id: duplicate_update, no second reply',
    replay.json.action === 'duplicate_update' && replay.json.reply_sent === null, replay.text);

  const grp = await post('f-telegram', msgUpdate(user(1050, 'groupie', 'Groupie'), '/start', { id: -100123, type: 'supergroup' }));
  suite.check('18 /start inside a group is ignored (bots cannot DM from a group registration)', grp.json.action === 'ignored_not_private_chat' && (await state()).users.every((u) => u.user_id !== '1050'), grp.text);
  const stranger = await start(user(1060, 'stranger_x', 'Stranger'), 'hello there');
  suite.check('19 text from someone who never pressed Start: not registered, asked to /start', stranger.json.action === 'not_registered' && /\/start/.test(tgCalls().at(-1).body.text), stranger.text);
  const junk = await post('f-telegram', { hello: 'world' });
  suite.check('20 junk payload ignored without error', junk.status === 200 && junk.json.action === 'ignored_malformed', junk.text);

  // Username change
  const bobRenamed = user(1002, 'bob_pro', 'Bob');
  const ch = await start(bobRenamed, 'hi');
  suite.check('21 Bob changes his Telegram username: detected from his next message', ch.json.action === 'username_changed' && ch.json.username === 'bob_pro', ch.text);
  const n2b = await notify('T2', 'SKU-BBB2');
  suite.check('22 record still says bob_trader: delivery still reaches Bob (chat 1002) with a "record is stale" warning',
    n2b.json.status === 'sent' && n2b.sent[0].body.chat_id === 1002 && n2b.json.matched_by === 'previous_username' && /bob_pro/.test(n2b.json.warning || ''), n2b.text);

  // Bound trader survives rename + handle recycling
  await start(user(1006, 'frank_new', 'Frank'), 'hi');
  await start(user(1008, 'frank_t', 'Heidi'));
  const n6 = await notify('T6', 'SKU-FFF');
  suite.check('23 Frank (deep-link bound) renamed; Heidi took @frank_t: T6 still goes to FRANK (1006), not Heidi (1008)',
    n6.json.status === 'sent' && n6.sent.length === 1 && n6.sent[0].body.chat_id === 1006 && n6.json.matched_by === 'bound_user_id', n6.text);

  // KNOWN LIMIT characterisation (documented in README): an UNBOUND record whose handle is recycled follows the handle.
  await start(user(1005, 'bob_trader', 'Eve'));
  const n2c = await notify('T2', 'SKU-BBB3');
  suite.check('24 KNOWN LIMIT: unbound T2 + handle @bob_trader taken by Eve -> goes to Eve (1005). Fix = bind via deep link',
    n2c.json.status === 'sent' && n2c.sent[0].body.chat_id === 1005, n2c.text);

  // Blocked bot
  const n5 = await notify('T5', 'SKU-DDD');
  suite.check('25 Telegram answers 403 (user blocked bot): 409 blocked_bot, delivered=false, reason shown',
    n5.status === 409 && n5.json.status === 'blocked_bot' && n5.json.delivered === false && /blocked/i.test(n5.json.message) && n5.sent.length === 1, n5.text);
  const n5b = await notify('T5', 'SKU-DDD2');
  suite.check('26 next notify to the blocked user short-circuits: no Telegram call, same clear status', n5b.json.status === 'blocked_bot' && n5b.sent.length === 0, n5b.text);
  const kicked = await post('f-telegram', { update_id: ++updateId, my_chat_member: { from: gina, chat: { id: 1007, type: 'private' }, new_chat_member: { status: 'kicked' } } });
  await new Promise((res) => setTimeout(res, 150));
  const n7b = await notify('T7', 'SKU-GGG2');
  suite.check('27 my_chat_member "kicked" update marks Gina blocked -> no Telegram call, blocked_bot', kicked.json.action === 'marked_blocked' && n7b.json.status === 'blocked_bot' && n7b.sent.length === 0, kicked.text + ' / ' + n7b.text);

  const fin = await state();
  suite.check('28 every refused notification is listed in the undelivered log (not silent)', fin.undelivered.length >= 7 && fin.undelivered.some((u) => u.status === 'needs_start'), JSON.stringify(fin.undelivered.map((u) => u.status)));
  suite.check('29 exactly one user row per Telegram user id', new Set(fin.users.map((u) => u.user_id)).size === fin.users.length, 'duplicate user rows');
} finally {
  await sink.close();
}
process.exit(suite.report() ? 0 : 1);
