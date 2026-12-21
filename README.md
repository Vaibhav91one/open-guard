# Open Guard

Open Guard is a local, single-owner workspace. Runs records local echo requests, not dependency reviews. It does not access repositories, use a real model or make changes. **Check status** checks the SQLite ledger, not Omega. `GET /api/health` remains a public loopback readiness check (`200` ready, `503` unavailable). API misses return JSON 404.

## Run locally

Use Node 22.18.0 and npm from the checkout root. No `.env`, login or service setup is needed.

```sh
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
npm run build
npm start
```

Start in a private interactive terminal, without redirection or recording. Open the exact loopback address printed at startup and enter the one-use startup secret in **Unlock**. Do not share, save or capture the secret. Only `HOST=127.0.0.1` is accepted. `PORT` defaults to 3000 and accepts decimal values from 1 through 65535. Stop with Ctrl+C to close the listener and database.

- `GET /api/session` checks the session or issues a 15-minute challenge. `POST /api/unlock` requires the matching cookie, CSRF header and exact local Origin. Incorrect attempts are spaced one second apart, with a one-minute lockout after five failures.
- Unlock rotates the cookie and CSRF token. The server keeps one session in memory, expiring eight hours after unlock. Use a browser that supports Secure cookies on IPv4 loopback. If the session expires, the cookie is lost or the secret has already been used, restart the server for a new secret and check again.
- Loopback cookies are scoped to the host, not the port. Port-specific names avoid collisions, but do not isolate cookies from other services on `127.0.0.1`. Only use this browser with trusted services on that host.
- In Runs, press **Cmd/Ctrl+K** for commands or **?** for shortcut help. J/K or the arrow keys move between commands, Enter activates one, and Escape returns focus. From the Runs heading, J/K or arrows select a recent run and Enter expands its saved snapshot. Click **Shortcuts** to turn off **?**, **J** and **K** without disabling the other keys. This preference is saved in tab storage, so it survives reloads in that tab. If storage is unavailable, the choice applies to the current view.

## Local runs

- Open `/` or `/runs`, enter time and cost, choose **Review limits**, then **Start run** or **Back**. The fixed target is `Vaibhav91one/botui` on its own `main`, a label only, not a verified SHA. Local bounds are 1–390 whole minutes, USD 0.01–3.00 and a one-fix cap. The ceilings use the wireframe example, not a verified spending policy. The echo costs nothing and cannot create a fix.
- The authenticated `GET /api/runs` shows the latest 50 records, newest first. `GET /api/runs?replayKey=<UUIDv4>` reads only the matching record, even outside those 50, or returns an empty list. `POST /api/runs` requires the owner cookie, exact local Origin and current `X-CSRF-Token`. Send only `{fork, base, limits: {minutes, costCents, maxFixes: 1}, replayKey}` with a UUIDv4 key. Identical replay returns the saved state; different valid input for that key conflicts (409). Invalid fields return 422.
- Before sending a start, Runs saves only its opaque replay UUID in this tab’s session storage, not the limits or any credentials. If it cannot verify storage, it will not send. Reloading or unlocking in the same tab checks the ledger. A missing receipt does not rule out a late start: new starts stay on hold and **Retry** only reads.
- The terminal entry point reopens `~/.open-guard/runs.sqlite` on restart. It creates a private directory and file (0700 and 0600) and refuses links, foreign ownership or group/other permissions rather than changing existing permissions. Reservation saves the run, intent, audit response and event together before dispatch. A version-checked transaction records the outcome and any receipt. **Acknowledged** (201) confirms only the local echo. **Blocked** (503) means no dispatch. **Requested** (503) means no confirmed acknowledgment, including after interruption. Refresh the list; new starts stay on hold. No automatic repeat, remote exactly-once guarantee or recovery claim.
- No adapter is configured by default. `OPEN_GUARD_ECHO_TOKEN_FILE` is an optional absolute path to a private owner-only regular file, never a token value. When configured, the UI cannot use port 4177. The start client only posts a fixed ping to `127.0.0.1:4177` at `/studio/v1/runs`, with entry `open-guard-echo`, model `echo`, no preset and synchronous durability. This requires a trusted isolated echo-only service at that exact address. A successful reply must match the entry, effective echo model and `metadata.openGuardRunId`, with a run ID and `succeeded` status. This contract has only been tested with synthetic loopback fixtures. Open Guard does not launch Omega or fall back to a default workflow.

## Known limits

- **Live run controls are disabled.** Pause, Resume and Cancel are shown for information only: “Omega has no guarded control call in this build”. The production site registers no control routes and sends no control requests. Neither a saved start receipt nor a read-only snapshot verifies current worker state or authorizes an action. Opening detail checks tab storage for an existing pending command; the disabled buttons create no new marker and open no dialog. Only test fixtures exercise commands, which stay **Requested** after reservation until the exact acknowledgment is committed.
- **Run detail separates local history from Omega observations.** The ordered log and `/api/runs/:id/events` pages are SQLite summaries. On an owner’s exact detail GET, only a committed, matching echo start receipt and audit can select an Omega ID. With the same private token file, a separate client reads `GET /studio/v1/runs/{id}` from the fixed loopback service, then `GET /studio/v1/runs/{id}/trace` only after verifying the original run, entry, model and terminal outcome. Both reads share two seconds, with 64 KiB per JSON response and up to 100 steps, ask records and spans each. No redirect, retry, stream or trace-tree request.
- **Omega is a snapshot, not a live feed.** The event count and technical span summaries are not a raw event log. Crew counts distinct agents in linked, completed `ask_agent` records only, not a roster. Names, worker IDs, labels, output and payloads are not shown. Missing or invalid evidence is unavailable, not zero; a failed trace can leave a partial snapshot. Local history remains separate. The fixed start only acknowledges a finished echo, so there is no active worker polling or recovery claim. Tested with injected and bound loopback fakes only, not a running Omega installation.
- **Switching runs keeps their histories separate.** In a [local React test](web/src/RunDetail.test.tsx#L486-L550), switching runs aborts the previous detail request, but the fixture delivers its populated snapshot anyway. The old event and snapshot never appear on the new run’s page. The selected run keeps its own **Recent events** entry and partial snapshot, with trace and crew unavailable and all three controls disabled.

## Verify

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

Playwright starts an isolated built server per test on an ephemeral `127.0.0.1` port. The test fixture injects a synthetic value in memory instead of running the interactive entry point. It uses installed Chrome (also available on the hosted Ubuntu runner), not a downloaded browser. The tests use the real built page and API, with axe checks in both themes, touch emulation, keyboard and reduced motion.

## Brand tokens

Builds and tests, including CI, use the checked-in `web/src/tokens.generated.css` without the design checkout. To refresh it locally, place the approved Open Guard stylesheet at `../hack/out/site/styles.css` relative to the checkout root. The command accepts no arguments:

```sh
npm run tokens
```

The generator reads the light/dark palette, motion, and the page’s typography and radius variables from standalone `:root` blocks in a fixed order. Review the generated CSS and update the independent raw declarations in `scripts/generate-tokens.test.ts` when the approved design changes. Vitest compares their output byte for byte with the checked-in CSS. No external fonts, assets or registry calls are needed after package installation.
