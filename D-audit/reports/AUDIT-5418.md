Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (read from the template JSON; D2-1 default checked in the installed n8n 2.45.5 source; D2-5 executed)

# Audit 2 of 3: "FinnHub API and Slack template"

Source: n8n template 5418, published 28 Jun 2025, 560 views at fetch time (api.n8n.io, 29 Oct 2026). Original: `original/template-5418.json` (unchanged). Fixed: `fixed/template-5418.fixed.json`. Licence: not returned by the API; author credited; original kept as an audit sample only (UNVERIFIED terms).

What it does: every weekday 09:15 it loops over 11 tickers, fetches today's company news from Finnhub, formats up to 5 headlines and posts each ticker to a Slack channel, waiting between tickers.

## Findings

| ID | Severity | Evidence | Impact | Fix applied |
|---|---|---|---|---|
| D2-1 | HIGH | The `Wait` node has `parameters: {}`. In n8n 2.45.5 the Wait node defaults are amount 1 and unit `hours` (`n8n-nodes-base/dist/nodes/Wait/Wait.node.js`). The sticky note says "Wait for 5 seconds". | If the defaults apply, each ticker waits an hour: 11 tickers is about 11 hours per run instead of about a minute. Not run for real here; the claim rests on the default read from source. | Wait set to 5 seconds explicitly. |
| D2-2 | HIGH | `HTTP Request` (Finnhub) has no `retryOnFail` and no `onError`. | One 429 or timeout stops the loop. Every later ticker is skipped and nobody is told. | Retry 3x (2 s), 15 s timeout, failures go to an error output that records the ticker and continues. |
| D2-3 | MED | `Slack` has no retry and no error output. | A Slack failure stops the whole run. | Same pattern: retry 3x, error output records the ticker. |
| D2-4 | MED | The loop's "done" output goes to a `No Operation` node. | A run with failed tickers still shows green. | `List failed tickers` then `Any failures?` then `Stop and Error` naming the tickers, so the execution turns red and an error workflow can alert. |
| D2-5 | MED | `Format` builds `<url\|headline>` and the ticker text with no escaping. Executed (Code node run in a Node vm, nothing posted): a headline `Big <!channel> news & more | pipe >` comes out verbatim in the message text. | A headline from a third party can ping the channel, break the link, or inject Slack markup. | `&`, `<`, `>` escaped; URL accepted only if http(s) and stripped of `<`, `>`, `\|`, spaces. Executed: output contains `&lt;!channel&gt;` and a valid link. |
| D2-6 | LOW | Sticky notes say "Post to Slack Channel via webhook" and "Slack channel webhook", but the node is `slack` v2.3 with a Slack API credential. | Setup instructions do not match the workflow. | Not changed (documentation only). Noted here. |
| D2-7 | LOW | `settings` has no `timezone`. | The 09:15 cron follows the instance timezone, which may not be the one intended. | Not changed. Set it to the intended zone on import. |

## Before and after (one excerpt)

Wait, before: `"parameters": {}`. After: `{ "amount": 5, "unit": "seconds" }`.

## What was and was not proven

- Proven: rows D2-1 to D2-5 in `D-audit/tests/run.mjs` (defect present in original, absent in fixed); the Format code run with a hostile headline before and after; the fixed Format still prints "No news found" for an empty result; n8n 2.45.5 imports the fixed file.
- Not proven: no Finnhub or Slack call was made. The fixed error branches (`Record failed ticker`, `Fail run loudly`) were checked for valid wiring and node types, not executed end to end.
