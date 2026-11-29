Date: 29 Oct 2026 | Status: CURRENT | Owner: Claude | Trust: V (every command below was run on this machine on 29 Oct 2026: Windows 11, Node 24.19.0, npm 12.0.2, n8n 2.45.5)

# Runbook: start n8n locally and run the four demo test suites

All commands run from the root folder of this repository. Nothing leaves the machine: n8n listens on `127.0.0.1:5679`, the mocks on `127.0.0.1:5681` and `5682`, telemetry and version checks are off. The only network use is `npm install` of n8n itself (and, once, the public template API for Demo D, already done).

## 1. Install the isolated n8n runtime (once, about 10-30 minutes on a slow link)

```
mkdir .runtime
cd .runtime
npm install n8n
npm install-scripts approve sqlite3 isolated-vm
npm rebuild sqlite3 isolated-vm --foreground-scripts
cd ..
```

Why the extra two lines: npm 12 blocks package install scripts by default, and n8n's SQLite driver needs its install script to fetch a prebuilt binary. Without it n8n cannot create its database. `isolated-vm` is approved because n8n lists it; its rebuild printed no error but left no `.node` file, and n8n 2.45.5 ran all four workflows without it, so treat it as unused here.

Node 24 is supported: n8n 2.45.5 declares `node >= 24.0.0`. No Docker, nvm or Volta was needed.

## 2. Start n8n with the demo workflows

```
node lib/n8n.mjs deploy
```

This stops any n8n it started, deletes its own database in `.n8n-data/`, imports and publishes the three workflows (A, B, F), starts n8n on port 5679 with `N8N_USER_FOLDER=.n8n-data`, and waits until every demo webhook answers. It takes about 45 seconds. Log: `.n8n-data/n8n.log`.

Notes found the hard way:
- **Port.** n8n's task-runner broker also defaults to 5679, so it is moved to 5680 (`N8N_RUNNERS_BROKER_PORT`). Without that, n8n fails to start on the port the brief asks for.
- **Auth.** n8n 2.x has no basic-auth switch. Nothing needs a login for the webhooks, and the instance is bound to loopback. No owner account is created. The editor UI at `http://127.0.0.1:5679` would ask you to create one; that is optional and not needed for the tests.
- **Always `deploy`.** A plain restart of an already-imported database left every webhook at 404 in testing, so there is deliberately no bare `start`.
- **Webhook nodes need a `webhookId`.** Without one n8n publishes the URL as `/webhook/<workflowId>/<node name>/<path>`. The generators add one.

Other commands: `node lib/n8n.mjs status`, `node lib/n8n.mjs stop`.

## 3. Run the tests

One suite at a time:

```
node D-audit/tests/run.mjs        # needs the runtime only, not a running n8n
node A-faq/tests/run.mjs
node B-intake/tests/run.mjs
node F-telegram/tests/run.mjs
```

Or all four with one summary: `node run-all.mjs`. Each script starts its own local mocks, posts to the running n8n, prints a pass table and exits non-zero on any failure.

## 4. Reproduce the planted-defect (RED) runs

```
node A-faq/build.mjs --plant threshold-off     # or: --plant dedup-off
node lib/n8n.mjs deploy A=A-faq/tests/planted/threshold-off.json
node A-faq/tests/run.mjs                       # expect 28/30, exit 1

node B-intake/build.mjs --plant retry-off      # or: --plant dedup-off
node lib/n8n.mjs deploy B=B-intake/tests/planted/retry-off.json
node B-intake/tests/run.mjs                    # expect 43/51 (dedup-off: 44/51)

node F-telegram/build.mjs --plant lookup-always-succeeds
node lib/n8n.mjs deploy F=F-telegram/tests/planted/lookup-always-succeeds.json
node F-telegram/tests/run.mjs                  # expect 25/29

D_NEGATIVE=1 node D-audit/tests/run.mjs        # originals fed in as "fixed": expect 11/32

node lib/n8n.mjs deploy                        # restore the real workflows
```

Captured output of every run is in `evidence/`.

## 5. Rebuild generated files

`node A-faq/build.mjs`, `node B-intake/build.mjs`, `node F-telegram/build.mjs` regenerate each `workflow.json`. `node D-audit/fix.mjs` regenerates `D-audit/fixed/`. `node B-intake/tests/make-leads.mjs` regenerates the 40 leads.

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `webhook ... not registered` | Run `node lib/n8n.mjs deploy`. Webhooks register a few seconds after n8n starts listening; the test scripts wait up to 60 s. |
| `Task Broker's port 5679 is already in use` | Something else holds 5679/5680, or an older n8n is running. `node lib/n8n.mjs stop`, check `Get-NetTCPConnection -LocalPort 5679,5680`. |
| `Task ... rejected by Runner ... Offer expired` in the log | The first Code-node call after start was slow. Re-run the test. |
| n8n will not start, SQLite error | Step 1 was skipped: run the two `npm install-scripts` / `npm rebuild` commands. |
