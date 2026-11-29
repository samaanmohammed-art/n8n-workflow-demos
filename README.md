# n8n automation builds with a written test report

I build or fix one automation in your own n8n or Make account, and hand you a test table: every input, the expected result and the real result. Agencies: I can build for one of your clients under your name.

## Prices (USD)

| Job | Price | What you get |
|---|---|---|
| Fix one broken workflow | $150 fixed | The fix and a test table |
| Starter build | $250 fixed, 3 working days | One workflow with duplicate protection, retries, a failure alert and a test table |
| Bigger build | $600 to $900, quoted in writing | Scope and acceptance tests agreed before work starts |
| Care plan (optional) | $99 a month, cancel any time | Monthly re-test, failure alerts watched, 1 hour of fixes |

**Payment for the first three clients:** you pay after you run the test yourself and see it pass. If it fails the written tests, you owe nothing. Later clients pay 50% up front.

## Ask for a build

[Open an issue in this repository](https://github.com/samaanmohammed-art/n8n-workflow-demos/issues/new) and describe what should happen, which apps are involved and your budget. Issues are public, so leave out keys, passwords, customer data and private details.

## Read this before you hire

- The work is built with AI coding tools and tested by scripts.
- I have no client projects yet. The demos use a local n8n, pretend accounts and made-up data.
- Not offered: chatbot or WhatsApp bot builds, hourly billing, or scraping behind a login.

## Demos

Demos B, F and G ran on a real local n8n. The fixed workflows in D were imported into n8n and were not run against real services. All demos are n8n; there is no Make demo yet.

| Demo | What it does | Result |
|---|---|---|
| [G: Gumroad sale to Airtable](G-gumroad-airtable/README.md) | One row per sale: no duplicates, retries, alert on a failed save, refunds update the row | 59/59 checks (23 Nov 2026) against a local mock of Airtable, not a real base |
| [B: Lead intake to CRM](B-intake/README.md) | Duplicate protection, retries, dead-letter table, alert | 51/51 checks (29 Oct 2026), mock CRM |
| [D: Audit of three public n8n templates](D-audit/README.md) | Findings, fixes and checks. Fixed workflows were imported into n8n, not run against real services | 32/32 checks (29 Oct 2026) |
| [F: Telegram username lookup](F-telegram/README.md) | Sends to a username only after that person has pressed Start in your bot; otherwise says the message was not sent | 29/29 checks (29 Oct 2026), mock Telegram |

## How the tests are checked

- No AI runs inside these demos. Answers come from fixed rules.
- Demos B, F and G have planted-defect tests: switch a safeguard off and the test must fail. Demo D has a negative control (11 of 32 pass when the fixes are removed). Passing and failing runs are in `evidence/`.
- Every demo README lists its limits.

To run B, D and F yourself, see [RUNBOOK.md](RUNBOOK.md). For G, see [its run steps](G-gumroad-airtable/README.md#run-it).

Built by Mohammed, Oman (GMT+4).
