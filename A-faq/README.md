Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (every number below comes from `evidence/A-GREEN.txt`, produced by `tests/run.mjs` against a running n8n 2.45.5)

# Demo A: WhatsApp-shaped FAQ agent with human handoff

An n8n workflow that receives WhatsApp Cloud API webhook payloads, answers from a 20-entry FAQ (a fictional gym, "Palm Grove", in English and Arabic), escalates to a human-handoff webhook when it should, and logs every exchange.

## What it is, honestly

- **No AI runs.** Answers come from deterministic keyword scoring: normalised tokens, stop-word removal, IDF weighting, typo tolerance (Latin script only), a confidence threshold of 0.60, and a 0.08 margin over the runner-up (when two answers tie on coverage, the one whose question wording is closer wins by a Dice-overlap gap of 0.15, else it hands over). Rules run first for greetings, thanks, abuse, sensitive words (refund, legal, fraud, complaint and Arabic equivalents) and "talk to a person".
- **The LLM step is an optional swap-in and it is DISABLED.** The grey node "OPTIONAL swap-in - LLM rerank (DISABLED)" points at a local Ollama URL as an example. Disabled nodes pass their input through, so the flow is identical with or without it. No test uses it.
- **Inbound is simulated.** The test script posts payloads shaped like Meta's `whatsapp_business_account` webhook. There is no WhatsApp number. The reply is returned as the outbound message JSON (`messaging_product`, `to`, `type: text`, `context.message_id`, `text.body`) and is not sent anywhere. A `demo_meta` object is added for the test table; it is not part of the WhatsApp API.
- **Handoff and log are local.** Escalation POSTs to `http://127.0.0.1:5682/handoff` (a mock in the tests; point it at a Slack incoming webhook or similar in a real job). The exchange log lives in n8n workflow static data and is read at `GET /webhook/a-log`.
- The business, prices, address and phone are fictional.

## Run it

See `../RUNBOOK.md`. After `node lib/n8n.mjs deploy`: `node A-faq/tests/run.mjs`. Rebuild the workflow from source with `node A-faq/build.mjs` (source: `src/engine.js`, `src/faq.json`).

## Result: 28 messages, real n8n, 33 checks

Run of 30 Oct 2026: 33/33 checks passed (`evidence/A-GREEN.txt`). Rows 1-25 below were the original set; rows 26-28 were added after an independent review found the engine handed over on "what are your opening hours" (see Limits). Row 4 stays as a typo test; the plain question is now row 26.

| # | Input | Expected | Result |
|---|---|---|---|
| 1 | "Hi" | greeting (en) | PASS |
| 2 | "السلام عليكم" | greeting (ar) | PASS |
| 3 | "What time do you open on Friday?" | faq / hours | PASS |
| 4 | "your working horus" (typo) | faq / hours | PASS |
| 5 | "how much is a monthly membership" | faq / price_monthly | PASS |
| 6 | "كم سعر الاشتراك الشهري" | faq / price_monthly, reply in Arabic | PASS |
| 7 | "وين موقعكم؟" | faq / location, reply in Arabic | PASS |
| 8 | `{"foo":1,...}` (not a WhatsApp payload) | ignored, no reply | PASS |
| 9 | "do you offer a fre triall" (typos) | faq / free_trial | PASS |
| 10 | "do you have yoga classes?" | faq / class_schedule | PASS |
| 11 | "I am pregnant, can I join the classes?" | faq_sensitive, escalate | PASS |
| 12 | "how do I cancel my membership" | faq / cancel | PASS |
| 13 | "كيف ادفع هل تقبلون البطاقات" | faq / payment_methods, Arabic | PASS |
| 14 | "I want a refund right now, this is a scam" | sensitive, escalate | PASS |
| 15 | "سأرفع قضية عليكم" | sensitive, escalate, Arabic | PASS |
| 16 | "you are all stupid idiots" | abusive, escalate | PASS |
| 17 | "انت غبي" | abusive, escalate, Arabic | PASS |
| 18 | "who will win the football match tonight" | off-topic: low_confidence, escalate | PASS |
| 19 | "what is the capital of France" | off-topic: low_confidence, escalate | PASS |
| 20 | "   " (blank text) | asks for text, no escalation | PASS |
| 21 | 5000-character message | asks to shorten, not scored | PASS |
| 22 | "Is there parking for my car?" delivered twice (same message id) | answered once; second delivery `duplicate_ignored` | PASS |
| 23 | image message | asks for text | PASS |
| 24 | delivery-status payload (no message) | ignored, no reply | PASS |
| 25 | "I want to talk to a real person" | human_request, escalate | PASS |
| 26 | "what are your opening hours" | faq / hours | PASS |
| 27 | "Can someone tell me your opening hours?" | faq / hours (the word "someone" is not a handoff request) | PASS |
| 28 | "can you fix my car" | off-topic: low_confidence, escalate | PASS |

Each reply row also checks: WhatsApp shape, right recipient, `context.message_id` equals the inbound id, the FAQ answer text is exactly the stored answer, one handoff call exactly when escalated (payload carries the sender id and reason), and none otherwise. Extra checks: one log entry per delivery, the duplicate answered once, and a handoff outage (mock returns 503) still answers the customer and records `handoff_delivered=false`.

## Proof the tests can fail

Two defects were planted one at a time (`node A-faq/build.mjs --plant ...`, deployed with `lib/n8n.mjs deploy A=...`):

| Planted defect | Result | Failing checks |
|---|---|---|
| Confidence threshold set to 0 (never escalate low confidence) | 30/33 | #18, #19 and #28 (answered with a guessed FAQ instead of escalating) |
| Duplicate-delivery check removed | 28/30 on the original 30 checks (not re-run after the 30 Oct engine change) | 22b and "answered exactly once" |

Evidence: `evidence/A-RED-threshold-off.txt`, `evidence/A-RED-dedup-off.txt`. The threshold run was repeated on 30 Oct against the new engine (`evidence/A-RED-threshold-off.txt`, 30/33). The restored workflow passes 33/33 (`evidence/A-GREEN.txt`).

## Limits you should know before quoting this

- **The 28 messages are a regression set, not an accuracy score.** They were written alongside the engine. On 30 Oct an independent review showed that the first version handed "what are your opening hours" to a human (the Ramadan entry tied with the hours entry) and that the words "someone"/"manager"/"agent" alone triggered a handoff. Both are fixed (Dice tie-break; handoff needs a phrase like "speak to" or "human"; unknown words weigh more so "can you fix my car" no longer matches parking).
- **Real accuracy on phrasings the engine had not seen** (`tests/heldout2.json`, 40 messages written blind, first run before any fix: 32/40; after two generic bug fixes, plural abuse words and greeting words counted as unknown: 34/40 = 85%). All 6 remaining misses are hand-overs to a human, none is a wrong confident answer; they are FAQ wording gaps ("charge", "coach", "towel", "son", "cheaper rate"). `tests/heldout.json` (40) is now a development set: 39/39 with one known limit (two questions in one message), but the FAQ was extended using its failures, so do not quote it as accuracy. Evidence: `evidence/A-HELDOUT-set1.txt`, `evidence/A-HELDOUT-set2.txt`. Run: `node A-faq/tests/heldout.mjs [heldout2.json]`.
- Typo tolerance covers Latin script only. Arabic matching is exact after normalisation, and only knows the phrasings in the FAQ.
- A real WhatsApp job also needs: the GET verification handshake (`hub.challenge`), `X-Hub-Signature-256` checking, an access token in an n8n credential, and sending via the Graph API. None of that is in this demo.
- Only the first message of a payload is processed. Meta can batch several.
- Duplicate protection keeps the last 1,000 message ids and is at-most-once (an id is marked seen before the reply is composed).
- The log and the seen-ids live in n8n static data, which is saved after each execution. The tests send one message at a time; concurrent deliveries could lose log entries. A real job would use a database.
