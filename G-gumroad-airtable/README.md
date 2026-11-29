Date: 23 Nov 2026 | Status: CURRENT | Owner: Claude | Trust: V for the test numbers (from `evidence/G-GREEN.txt` and the RED files, produced by `tests/run.mjs` against a local n8n 2.26.6 and local mocks); V for the Gumroad field names (`evidence/G-docs-extract.txt`); U for every Airtable API detail (written from memory, no Airtable docs read and no Airtable account used)

# Demo G: Gumroad sale ping to Airtable, duplicate-proof, with retries, dead-letter and alert

An n8n workflow: `POST /webhook/g-ping` receives a Gumroad Ping, checks it, and writes one row per sale to an Airtable table (`Email, Sale date, Amount, Currency, Product ID, Product name, Sale ID, Status`).

## Not tested live (read this first)

- No real Gumroad account, product, sale or Ping URL was used. Every ping in the tests is a synthetic form-encoded POST (`example.test` addresses).
- No real Airtable base, token or table was used. Airtable is a local mock (`lib/mock-servers.mjs`, port 5685) written from memory of Airtable's REST API. If a real Airtable behaves differently (query syntax, error codes, upsert), the workflow could fail where the mock passes. The mock refuses unknown field names with 422 but cannot prove the real table has those 8 columns with matching types (Amount as Number, Sale date as Date with time, Status as text or single select with `Paid` / `Refunded`; the workflow sends `typecast: true`).
- The alert target is a local mock webhook. No email, Slack or SMS goes anywhere.
- The credential in the workflow is a literal placeholder (`patMOCK_NOT_A_REAL_KEY`). A real deployment needs an n8n credential, the real base id and table name (both set in `build.mjs`, `AIRTABLE`).
- Ran on n8n 2.26.6 (the machine's global install). RUNBOOK's pinned 2.45.5 under `.runtime` was not installed (about 10-30 minutes, not needed for this demo); the other demos' shared `lib/n8n.mjs` was left untouched.

## What I verified in Gumroad's docs (23 Nov 2026) and what I did not

`https://gumroad.com/ping` and `/api` render in the browser, so a plain fetch returns only the title. The text was read from the pages' own JS bundles; extract in `evidence/G-docs-extract.txt`.

| Fact | Status | Quote or note |
|---|---|---|
| Body is form-encoded, any 2xx acknowledges | V | "The payload is x-www-form-urlencoded. Return any 2xx status to acknowledge it; nothing in your response body is read." |
| Field names `sale_id, sale_timestamp, order_number, seller_id, product_id, product_name, email, price, currency, refunded, test, resource_name, retry_count` | V | in the parameter table |
| `price` is cents | V | "The price paid, in USD cents" |
| `currency` does not change the unit | V | "The currency the product is listed in. Price and the other amount fields are always USD cents, whatever this value is" |
| `resource_name` is `sale` or `refund`; refund reuses the sale's id | V | "`sale` for a purchase, `refund` when the same purchase is later refunded"; "A refund carries the same `sale_id` as the sale it reverses." |
| At-least-once delivery, order not guaranteed | V | "The same ping can arrive more than once, so deduplicate." / "A refund ping can reach you before the sale ping it refers to." |
| 5 second limit, acknowledge first | V | "Your endpoint has 5 seconds to respond. Acknowledge first and do your work afterwards." |
| Retries | V | 1 min, 3 min, 10 min, 1 h; "Only 499, 500, 502, 503 and 504 are retried." A 4xx is not retried, so a rejected ping is gone. |
| `test` | V | "true if you bought your own product, or for a test ping or test event" |
| Signing (`X-Gumroad-Signature`, HMAC-SHA256) exists, off by default | V | **not implemented in this demo** (needs the raw request bytes) |
| Format of `sale_timestamp` | U | not stated; the workflow accepts anything `Date.parse` reads and writes ISO 8601 |
| Refund ping's `price` equals the sale's | U | not stated; a refund of a known sale never touches Amount |
| Airtable: filterByFormula lookup, create, PATCH update, upsert (`performUpsert.fieldsToMergeOn`), 429 and 5xx on overload | U | from memory, mock only |

## What it does

| Step | Behaviour |
|---|---|
| Acknowledge first | Validation runs, then Gumroad gets its answer, then the Airtable work happens. Test measures an acknowledgement under 1.5 s while Airtable is down (Gumroad allows 5 s). Consequence: a failure after the acknowledgement cannot be reported to Gumroad, so dead-letter plus alert is the only safety net, and it is tested. |
| Validate | Needs `sale_id` (letters, digits, `_ = . -`, 64 max; this also blocks quote characters from reaching the Airtable lookup formula), a valid `email`, `price` as whole cents, and a parseable `sale_timestamp` if present. Bad ping: HTTP 400 naming the fields, one alert, nothing sent to Airtable. Note Gumroad does not retry a 4xx, so the alert is how you learn of it. |
| Ignore | `test=true` pings and `resource_name` other than sale or refund (for example `dispute`) get 200 `ignored` and are not written. A test ping reuses a real `sale_id`, and writing it would block the real sale. |
| Cents to decimal | `price` / 100 with integer maths first (1005 -> 10.05, 5 -> 0.05, 0 -> 0). |
| Duplicate-proof | Look the `Sale ID` up first. Found and sale ping: nothing written. Not found: create via an Airtable upsert merged on `Sale ID`, so two copies arriving in the same instant still end as one row (first version used lookup then plain create and produced 3 rows from 3 simultaneous pings; test 56 caught it). |
| Refund | Row exists: PATCH `Status` to `Refunded`, Amount untouched. Row missing: create it as `Refunded`. Refund replayed: no second PATCH. Sale ping arriving after its refund: no new row, status stays `Refunded`. |
| Retry | Network error, timeout, 429 and 5xx: up to 4 attempts, waiting 0.25 s, 0.5 s, 1 s (demo-sized; Airtable asks for about 30 s after a 429, so use that in production). Other 4xx (for example 422) are permanent: no retry. |
| Dead-letter + alert | After the last attempt (or a permanent error) the sale (normalised payload, step, reason, attempts, last status) goes to the dead-letter list, an alert is POSTed to the alert webhook, and `alert_delivered` true or false is recorded on the row. A dead-lettered ping is not marked as seen, so replaying the stored payload writes the row once Airtable is back. |

Dead-letter list and counters live in n8n workflow static data (n8n's own SQLite). Read them at `GET /webhook/g-state`; `POST /webhook/g-reset` clears them and exists for tests only.

## Honest limits

- **Amount is always USD.** Per the docs, `price` is USD cents even when `currency` says EUR. The workflow writes the product's `currency` into `Currency` as the brief asked, so a EUR-listed product shows `Amount 5.00, Currency EUR` while the 5.00 is dollars. Decision for Mohammed: hard-set `Currency` to `USD`, or add a "Listed currency" column. Not changed without a decision.
- **Status only has `Paid` and `Refunded`.** Partial refunds, disputes and subscription cancellations are not modelled.
- **Static-data caveat:** n8n saves static data when a run ends, and parallel runs can overwrite each other's counters or dead-letter entries. The duplicate protection does not depend on it (it lives in Airtable), but the dead-letter list can lose an entry if two sales dead-letter at the same instant. For production, put the dead-letter list in a real table (Postgres, or a second Airtable table plus the alert) instead.
- **Upsert vs a concurrent refund:** if a refund creates the row in the instant between a sale ping's lookup and its upsert, the upsert could set Status back to `Paid`. Not reproduced and not tested; the window is milliseconds.
- Signature checking is not implemented. Without it anyone who learns the webhook URL can post fake sales; Gumroad itself says the URL is the only credential until signing is switched on.
- Gumroad's own retries (after a 5xx from n8n) also pass through the dedup, but a ping Gumroad stops retrying can still be missed. Gumroad's advice is to reconcile against its API periodically; this demo does not.

## Tests

`tests/run.mjs`: 59 checks, 59 pass. Groups: happy path, cents to decimal, duplicate replay, refunds, retry with backoff, Airtable down with dead-letter and alert, permanent error, bad input, ignored pings, extra Gumroad fields and JSON body, simultaneous duplicates, table-wide checks.

Planted defects (RED), each built by `node G-gumroad-airtable/build.mjs --plant <name>`:

| Plant | What it breaks | Result | File |
|---|---|---|---|
| none (real workflow) | | 59/59 | `evidence/G-GREEN.txt`, `evidence/G-GREEN-restored.txt` (after the RED runs) |
| `dedup-off` | no lookup, plain create | 50/59 (replay, refund-before-sale, simultaneous pings, 429 call pattern fail) | `evidence/G-RED-dedup-off.txt` |
| `retry-off` | 1 attempt, no retry | 51/59 (429 and 5xx recovery fail, dead-letter attempt count fails) | `evidence/G-RED-retry-off.txt` |
| `cents-off` | cents written as dollars | 51/59 (every amount check fails) | `evidence/G-RED-cents-off.txt` |

## Run it

```
cd docs/lanes/agency/demos
node G-gumroad-airtable/build.mjs                     # regenerate workflow.json
node G-gumroad-airtable/n8n-g.mjs deploy              # own n8n on 127.0.0.1:5683 (about 45 s)
node G-gumroad-airtable/tests/run.mjs                 # expect 59/59, exit 0
# RED runs
node G-gumroad-airtable/build.mjs --plant dedup-off   # or retry-off, cents-off
node G-gumroad-airtable/n8n-g.mjs deploy G-gumroad-airtable/tests/planted/dedup-off.json
node G-gumroad-airtable/tests/run.mjs                 # expect failures, exit 1
node G-gumroad-airtable/n8n-g.mjs deploy              # restore
node G-gumroad-airtable/n8n-g.mjs stop
```

The runtime falls back to the globally installed n8n when `.runtime` (RUNBOOK step 1) is absent; set `N8N_BIN` to force one. The n8n data folder is `.runtime/n8n-data-g` (gitignored). Mocks use ports 5682 (alert) and 5685 (Airtable).
