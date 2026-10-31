// Generates leads.json: 40 synthetic leads (no real people; example.test is a reserved, non-routable TLD).
// Outcome mix: 28 created (26 clean + 2 that succeed after CRM retries), 6 duplicates, 4 malformed, 2 dead-lettered. Deterministic, no randomness.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const first = ['Amal', 'Bader', 'Chen', 'Dina', 'Emre', 'Farah', 'Gita', 'Hamad', 'Ines', 'Jon', 'Khalid', 'Lina', 'Marco'];
const last = ['Haddad', 'Singh', 'Okafor', 'Novak', 'Silva', 'Tanaka', 'Ibrahim', 'Rossi'];
const make = (i) => ({
  name: `${first[i % first.length]} ${last[(i * 3) % last.length]}`,
  email: `lead${i}@example.test`,
  phone: `+9689${String(1000000 + i * 137).slice(0, 7)}`,
  company: `Synthetic Co ${i}`,
  message: `Synthetic enquiry number ${i}`,
  source: 'demo-form',
});

const L = [];
const add = (lead, expect) => L.push({ lead, expect });

for (let i = 1; i <= 10; i++) add(make(i), { status: 'created', http: 201 });
add({ ...make(7), idempotency_key: undefined }, { status: 'duplicate', http: 200, dupOf: 7 });       // 11: exact replay of 7
add({ ...make(5), email: '  LEAD5@Example.TEST ' }, { status: 'duplicate', http: 200, dupOf: 5 }); // 12: case + whitespace variant
add({ name: 'Flaky One', email: 'flaky2a@example.test', phone: '+96891110001' }, { status: 'created', http: 201, attempts: 3, crmCalls: 3 }); // 13
for (let i = 11; i <= 18; i++) add(make(i), { status: 'created', http: 201 });                     // 14-21
add({ ...make(9), name: 'Different Name Same Email' }, { status: 'duplicate', http: 200, dupOf: 9 }); // 22: same email, other name
add({ name: 'No Email Person', phone: '+96891110002' }, { status: 'rejected', http: 400, field: 'email' }); // 23
add({ name: 'Down CRM', email: 'down1@example.test', phone: '+96891110003' }, { status: 'dead_lettered', http: 202, attempts: 4, crmCalls: 4, reason: 'retries_exhausted' }); // 24
for (let i = 19; i <= 22; i++) add(make(i), { status: 'created', http: 201 });                     // 25-28
add({ name: 'Bad Email', email: 'not-an-email', phone: '+96891110004' }, { status: 'rejected', http: 400, field: 'email' }); // 29
add({ ...make(27), idempotency_key: 'same-key' }, { status: 'created', http: 201 });                // 30 (first sight, with a key)
add({ ...make(28), idempotency_key: 'same-key' }, { status: 'duplicate', http: 200, dupOf: 30 });   // 31: different email, SAME idempotency key -> replay
add({ name: 'Reject Me', email: 'reject1@example.test', phone: '+96891110005' }, { status: 'dead_lettered', http: 202, attempts: 1, crmCalls: 1, reason: 'permanent_error_422' }); // 32
add({ name: 'Flaky Two', email: 'flaky2b@example.test', phone: '+96891110006' }, { status: 'created', http: 201, attempts: 3, crmCalls: 3 }); // 33
add({ name: '   ', email: 'blank-name@example.test' }, { status: 'rejected', http: 400, field: 'name' }); // 34
for (let i = 23; i <= 25; i++) add(make(i), { status: 'created', http: 201 });                     // 35-37
add({ ...make(25) }, { status: 'duplicate', http: 200, dupOf: 37 });                               // 38
add({ name: 'Bad Phone', email: 'bad-phone@example.test', phone: 'call me maybe' }, { status: 'rejected', http: 400, field: 'phone' }); // 39
add({ ...make(1), email: 'LEAD1@EXAMPLE.TEST' }, { status: 'duplicate', http: 200, dupOf: 1 });     // 40: upper-case replay of lead 1

if (L.length !== 40) throw new Error('expected 40 leads, got ' + L.length);
const clean = (o) => JSON.parse(JSON.stringify(o));
const out = L.map((x, n) => ({ n: n + 1, lead: clean(x.lead), expect: x.expect }));
const here = dirname(fileURLToPath(import.meta.url));
writeFileSync(join(here, 'leads.json'), JSON.stringify(out, null, 1));
const counts = out.reduce((a, x) => { a[x.expect.status] = (a[x.expect.status] || 0) + 1; return a; }, {});
console.log('wrote leads.json', counts);
