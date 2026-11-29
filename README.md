# n8n workflow demos

Five n8n workflows, each tested on a real local n8n (2.45.5). No client work is shown here: these are tested examples of how I build and report.

| Demo | What it does | Result (30 Oct 2026) |
|---|---|---|
| [A-faq](A-faq/README.md) | WhatsApp-shaped FAQ agent, English and Arabic, hands over to a human | 33/33 checks; 34 of 40 unseen messages answered correctly, the other 6 handed to a human |
| [B-intake](B-intake/README.md) | Lead intake to a CRM table: duplicate-proof, retries, dead-letter table, alert | 51/51 checks |
| [D-audit](D-audit/README.md) | Audits of three public n8n templates: findings, fixes, tests | 32/32 checks |
| [F-telegram](F-telegram/README.md) | Telegram username to chat_id lookup | 29/29 checks |
| [G-gumroad-airtable](G-gumroad-airtable/README.md) | Gumroad sale ping to one Airtable row per sale: no duplicates, retries, alert on failed save, refunds update the row | 59/59 checks (23 Nov 2026), run against a local mock of Airtable, not a real base |

## Read this first

- No AI runs in these demos. Answers come from deterministic rules. An LLM step is an optional swap-in and is disabled.
- Inbound messages are simulated (payloads shaped like the real webhooks). There is no live WhatsApp number or Telegram bot.
- Businesses, prices and addresses in the demos are fictional.
- Every README lists its limits.
- Demos A, B, F and G have planted-defect tests: switch a safeguard off and the test must fail. Demo D has a negative control (11 of 32 pass when the fixes are removed). See `evidence/` for the passing and failing runs.

To run them yourself, see [RUNBOOK.md](RUNBOOK.md).

Built by Mohammed, Oman (GMT+4).
