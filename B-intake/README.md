Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (numbers from `evidence/B-GREEN.txt` and the RED files, produced by `tests/run.mjs` against a running n8n 2.45.5)

# Demo B: lead intake to CRM with dedup, retries, dead-letter table and failure alert

An n8n workflow: `POST /webhook/b-intake` receives a lead, validates it, refuses duplicates, sends it to a CRM with retries and exponential backoff, and on final failure stores it in a dead-letter table and fires an alert webhook.

## What it does

| Step | Behaviour |
|---|---|
| Validate | `name` (1-120 chars), `email` (syntax, lower-cased, trimmed), optional `phone` (6-20 digits and `+ ( ) -`), `message` up to 2000. Bad input gets HTTP 400 with one error per field. |
| Deduplicate | Key is the `Idempotency-Key` header (or `idempotency_key` in the body), else the normalised email. A lead whose key OR email was already created returns HTTP 200 `duplicate` with the original CRM id. Nothing reaches the CRM. |
| Send | `POST` to the CRM with an `Idempotency-Key` header, 3 s timeout. |
| Retry | Network error, timeout, 429 and 5xx are retried, up to 4 attempts, waiting 0.25 s, 0.5 s, 1 s (demo-sized; use seconds or minutes in production). Other 4xx are permanent: no retry. |
| Dead-letter | After the last attempt (or a permanent error) the lead, reason, attempts and last status go to a dead-letter table, an alert is POSTed, and the caller gets HTTP 202 `dead_lettered`. The alert result is recorded on the row (`alert_delivered` true or false). A dead-lettered lead is not marked as seen, so resubmitting it tries the CRM again. |

The dead-letter table and the dedup ledger live in n8n workflow static data (n8n's own SQLite file). They are read at `GET /webhook/b-state`. `POST /webhook/b-reset` clears them and exists for the tests only.

## What is simulated

- The CRM is a local mock (`lib/mock-servers.mjs`, port 5681). Its behaviour is set by the lead's email: `flaky2*` fails twice with 503 then works, `down*` always 503, `reject*` always 422, `rate429*` answers 429 once. It also honours the `Idempotency-Key` header. A real CRM must do the same, or dedup must be done by a lookup on email first. This is an assumption, not something verified against any real CRM.
- The alert target is a local mock (port 5682). No email or Slack is sent.
- Leads are synthetic (`example.test` addresses, `Synthetic Co` companies). No real person's data.

## Run it

`../RUNBOOK.md`, then `node B-intake/tests/run.mjs`. Rebuild with `node B-intake/build.mjs`. Regenerate the leads with `node B-intake/tests/make-leads.mjs`.

## Result: 40 synthetic leads, real n8n, 51 checks

Run of 29 Oct 2026: 51/51 passed. The 40 leads were built to produce: 28 created (26 clean, 2 that succeed after two CRM failures), 6 duplicates (exact replay, upper-case and padded email, same email with another name, same idempotency key with another email, another upper-case replay), 4 malformed (missing email, bad email, blank name, bad phone), 2 dead-lettered (CRM down: 4 attempts; CRM rejects: 1 attempt).

Checked per lead: HTTP code, status, number of attempts, number of calls the mock CRM actually saw (flaky = 3, down = 4, rejected = 1, duplicate = 0), duplicate points at the original CRM id, rejected names the bad field, alert delivered. Checked at the end: the CRM holds exactly 28 records and no repeated email, the dead-letter table has exactly 2 rows with payload and reason, exactly 2 alerts arrived, counters read 40/28/6/4/2.

Extra negative cases: alert endpoint down (lead still dead-lettered, `alert_delivered=false` recorded), resubmitting a dead-lettered lead reaches the CRM again, a 429 is retried and then created, invalid JSON gets a 4xx, an empty object gets field errors.

## Proof the tests can fail

| Planted defect | Result | What failed |
|---|---|---|
| Retries removed (1 attempt) | 43/51 | both flaky leads dead-lettered, CRM had 26 records not 28, 4 dead-letter rows not 2, 429 case dead-lettered |
| Duplicate check removed | 44/51 | all 6 duplicates reached the CRM and answered 201 |

With the duplicate check removed the CRM still held 28 records, because the mock CRM dedups on the idempotency key; the workflow-level checks are what caught it. Evidence: `evidence/B-RED-retry-off.txt`, `evidence/B-RED-dedup-off.txt`.

## Limits

- State is in n8n static data, saved after each execution. The tests send one lead at a time and wait for the counter to move. Two leads with the same email arriving at the same moment could both pass the duplicate check. A real job would put the ledger in a database with a unique constraint.
- Retry waits happen inside the execution with the n8n Wait node. Very long backoffs would need a different design.
- No dead-letter replay workflow is included: replay is "resubmit the lead".
- Phone and email validation is syntactic only. No MX check, no real-number check.
