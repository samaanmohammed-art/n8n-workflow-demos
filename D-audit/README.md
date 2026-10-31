Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (every finding read from the fetched JSON and asserted by `tests/run.mjs`; fixed workflows are NOT executed against real services)

# Demo D: workflow audit of three public n8n templates

What it shows: how a failing or risky workflow gets audited and fixed, with evidence. Three public templates were fetched from n8n's public template API (`https://api.n8n.io/api/templates/workflows/<id>`, 29 Oct 2026) and read node by node.

| Template | Author | What it does | Report | Fixed file |
|---|---|---|---|---|
| 2890 | public gallery | Form lead + coupon to SuiteCRM and Google Sheets | `reports/AUDIT-2890.md` | `fixed/template-2890.fixed.json` |
| 5418 | public gallery | Daily Finnhub news to Slack | `reports/AUDIT-5418.md` | `fixed/template-5418.fixed.json` |
| 13211 | public gallery | Domain expiry tracker with Google Sheets | `reports/AUDIT-13211.md` | `fixed/template-13211.fixed.json` |

Each report is one page: findings with severity, evidence (node and parameter), impact, the fix applied, a before/after excerpt and what was and was not proven. Totals: 8 + 7 + 7 findings listed, 18 asserted by script (the rest are documentation or not-fixed items, each marked as such in its report).

## Provenance and licence

- Sources, authors, publish dates and view counts: `original/SOURCES.json`. Originals are kept unmodified except template 13211, where a hard-coded API key was replaced by a redaction marker so no secret is stored here.
- The n8n API returns no licence field. Authors are credited and the originals are kept only as audit samples. UNVERIFIED: n8n's terms for template reuse. Check them before redistributing a fixed template commercially.
- The key found in template 13211 is publicly visible in the template; its owner should rotate it. Nothing here uses it.
- Template text and notes were treated as data. No instruction found in them was followed.

## Run it

`node D-audit/tests/run.mjs` (needs the runtime from `../RUNBOOK.md` step 1; does not need n8n running). Rebuild the fixed files with `node D-audit/fix.mjs`.

Run of 29 Oct 2026: 32/32 passed (`evidence/D-GREEN.txt`). It checks, for every finding, that the defect is in the original and not in the fixed file; runs the Slack-formatting and date-parsing Code nodes with sample inputs; checks that every node type and version used exists in the installed n8n; and imports the three fixed files into a throwaway n8n database (`n8n import:workflow`, accepted).

Negative control: `D_NEGATIVE=1 node D-audit/tests/run.mjs` feeds the originals in as the "fixed" files. Result: 11/32, 21 failures (`evidence/D-NEGATIVE-control.txt`). So the checks do fail when nothing was fixed.

## Limits

- The fixed workflows were not executed against Google Sheets, SuiteCRM, Finnhub, Slack or RDAP. They are reviewed, schema-valid starting points; run them on a staging copy.
- One open finding is documented but not fixed (a coupon race in template 2890, needs a database or concurrency 1).
- The 5418 "Wait defaults to 1 hour" finding rests on the default value read in the n8n 2.45.5 source, not on a run of the workflow.
