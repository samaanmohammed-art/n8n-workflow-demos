Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (every finding read from the template JSON and asserted by `D-audit/tests/run.mjs`)

# Audit 1 of 3: "Drive-to-store lead generation (with coupon) with Google Sheets and SuiteCRM"

Source: n8n template 2890, published 12 Feb 2025, 3,137 views at fetch time (api.n8n.io, 29 Oct 2026). Original: `original/template-2890.json` (unchanged). Fixed: `fixed/template-2890.fixed.json`. Licence: the n8n API returns no licence field; the author is credited and the original is kept only as an audit sample (UNVERIFIED: check n8n's template terms before any commercial redistribution).

What it does: a landing-page form submits name, email and phone; the flow checks a Google Sheet for the email, takes the first unused coupon, creates a Lead in SuiteCRM and writes the lead back to the sheet.

## Findings

| ID | Severity | Evidence in the JSON | Impact | Fix applied |
|---|---|---|---|---|
| D1-2 | HIGH | `Token SuiteCRM` has `client_id` and `client_secret` as plain body parameters (placeholders `CLIENTID`, `CLIENTSECRET`; the sticky note tells you to type the real values in). | Real secrets end up in the workflow JSON, in exports and in shared copies. | Token node removed. `Create Lead` now uses an n8n OAuth2 (client credentials) credential, which also caches the token instead of requesting one per lead. |
| D1-3 | HIGH | `Token SuiteCRM` sets `allowUnauthorizedCerts: true`. | The client secret is sent with TLS certificate checks switched off. | Removed with the node. |
| D1-4 | HIGH | `Create Lead SuiteCRM` has no `retryOnFail`, no timeout, no error output; settings have no error workflow. | One SuiteCRM blip loses the lead silently from the user's point of view. | Retries 3x with 2 s wait, 15 s timeout. |
| D1-5 | MED | `jsonBody` is a string template: `"first_name": "{{ ...Name }}"`. | A name containing a double quote or backslash produces invalid JSON or lets the visitor shape the payload. | Body built with `JSON.stringify({...})`. |
| D1-6 | MED | `Form Fields` copies `Email` unchanged; the duplicate lookup and `If` are case-sensitive. | `Ann@x.com` and `ann@x.com` are two leads and two coupons. | Email trimmed and lower-cased; duplicate test compares normalised values. |
| D1-7 | MED | `Get Coupon` has no `alwaysOutputData` and nothing handles "no coupon left". | When the sheet runs out, the flow just stops. No lead, no message, no alert. | `Coupon available?` check, then a `Stop and Error` node with a plain message; `Get Coupon` now emits an empty item so the check runs. |
| D1-8 | LOW | `Is Duplicate?` output 0 (duplicate) has no outgoing connection. | A duplicate ends with no trace of why. | A visible `Duplicate lead - ignored` step. |
| D1-9 | HIGH (not fixed) | Read coupon, create lead, write coupon back are three separate steps with nothing between them. | Two submissions at the same moment can take the same coupon. Not reproduced here (no Google or SuiteCRM). | NOT FIXED in JSON. Needs a store with a unique constraint or one execution at a time (queue mode concurrency 1). |

Checked and NOT counted as a defect: the nodes `Webhook`, `Respond OK` and `Respond KO` are unwired, but the author's sticky note says to hook them up only when using an external form. They are left as shipped. (An earlier draft of this audit called them dead nodes; the note shows that was wrong.)

## Before and after (two excerpts)

Create Lead body, before:
`"first_name": "{{ $('Form Fields').item.json.Name }}"` inside a hand-written JSON string.
After:
`={{ JSON.stringify({ data: { type: 'Leads', attributes: { first_name: $('Form Fields').item.json.Name, ... } } }) }}`

Email, before: `={{ $json.Email }}`. After: `={{ String($json.Email).trim().toLowerCase() }}`.

## What was and was not proven

- Proven: each defect is present in the original and absent in the fixed file (`D-audit/tests/run.mjs`, rows D1-2 to D1-8); with the original fed in as the "fixed" file the same rows fail (`evidence/D-NEGATIVE-control.txt`); n8n 2.45.5 imports the fixed file and every node type and version exists in that install.
- Not proven: the fixed workflow was not executed against Google Sheets or SuiteCRM (no credentials, by design). Treat it as a reviewed starting point and run it on a staging sheet first. D1-9 remains open.
