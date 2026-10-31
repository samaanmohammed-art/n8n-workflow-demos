Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (numbers from `evidence/F-GREEN.txt` and `evidence/F-RED-lookup-always-succeeds.txt`, produced by `tests/run.mjs` against a running n8n 2.45.5)

# Demo F: Telegram username to chat_id mapping (the "message a trader by @username" fix)

The problem (pattern from public Make thread 118015, a SKU sent to each trader's Telegram chat): a Telegram bot cannot message a `@username`. It can only message a numeric `chat_id`, and it only learns that id after the person opens the bot and presses Start. A scenario that sends to a username therefore fails for anyone who has not started the bot, and a sloppy lookup can misdeliver.

## What the workflow does

| Entry | Behaviour |
|---|---|
| `POST /webhook/f-telegram` (Telegram `setWebhook` target) | `/start` stores the person keyed on the immutable Telegram user id: chat id, current username (lower-case), username history. A repeated `/start` is `already_registered`. A redelivered `update_id` is `duplicate_update`. A rename is detected on the person's next message. `/start T6` (deep link) also binds trader T6 to that Telegram user id. Group chats and bots are ignored. `my_chat_member` "kicked" marks the user as blocked. A user with no username is told to set one. Someone who never pressed Start is asked to. |
| `POST /webhook/f-notify` with `{trader_id, sku}` | Finds the trader record, resolves a chat id (bound user id first, then the record's username, case-insensitive, `@` and `https://t.me/` forms accepted) and sends. Every refusal is a named, non-200 result with the fix in plain words. |
| `POST /webhook/f-seed`, `GET /webhook/f-state` | Load the traders table and read the stored mappings and the undelivered log. |

Results of `f-notify`: `sent` (200), `needs_start` (409, "Message NOT sent. @name has not started the bot yet. Ask them to open the bot in Telegram and press Start (send /start)."), `blocked_bot` (409), `no_username_on_record` / `invalid_username_on_record` (422), `unknown_trader` (404), `bad_request` (400), `send_failed` (502). Each refusal is also appended to an undelivered log. Nothing is silent.

## What is simulated

- **No bot, no token, no Telegram.** `sendMessage` goes to a local mock (`http://127.0.0.1:5682/mock-telegram/sendMessage`). In production that node becomes the real Telegram call with the token in an n8n credential. The mock answers 403 for chat 666 ("bot was blocked by the user"), the real Telegram wording.
- The traders table is seeded through `f-seed`. In the real scenario it is an Airtable or Sheets lookup node.
- Mappings are n8n workflow static data (n8n's SQLite file), not a business database.

## Run it

`../RUNBOOK.md`, then `node F-telegram/tests/run.mjs`. Rebuild with `node F-telegram/build.mjs`.

## Result: 29 checks, real n8n

Run of 29 Oct 2026: 29/29 passed. Cases: sending before anyone started (409, nothing sent); six users starting the bot, including one with no username; routing for 4 different traders reaching the right 4 chats; a trader who never started (409 `needs_start`, zero Telegram calls); empty, invalid and unknown records; duplicate `/start` with a new and with the same update id; `/start` in a group; text from someone who never pressed Start; junk payload; username change (still delivered, with a "record is stale" warning); a deep-link-bound trader whose old handle was taken by someone else (still goes to the right person); Telegram 403 (clear `blocked_bot`, then no further Telegram calls); `kicked` update; undelivered log; one row per user.

## Proof the tests can fail

Planted defect: when the username is unknown, fall back to the first registered user (a lookup that always succeeds). Result: 25/29. Failing: #02 (no longer `needs_start`), #11 (Carol's message went to Dave's chat 666, the blocked user, and came back `blocked_bot` instead of `needs_start`), #22, #25. Evidence: `evidence/F-RED-lookup-always-succeeds.txt`. Restored: 29/29.

## Known limit, shown in the table (check 24)

If a trader record only has a username (never bound by deep link) and the person renames themself, the old handle still resolves to them with a warning. But if someone ELSE then takes that old handle and presses Start, the message follows the handle to the new owner. The fix is the deep link `https://t.me/<bot>?start=<trader_id>` (check 23 shows the bound trader is safe). Send that link to every trader instead of asking them to find the bot.

## Other limits

- Telegram usernames are optional and can be taken by others; the immutable user id is the only safe key, which is why binding exists.
- Static data is saved after each execution; the tests run one request at a time.
- No retry on a Telegram 5xx: it is reported as `send_failed` (502) and logged.
