# Open Guard

Open Guard is a local, single-owner workspace. Runs is empty: this version cannot start reviews or access repositories. **Check status** verifies the in-memory SQLite database. `GET /api/health` remains a public loopback readiness check (`200` ready, `503` unavailable). API misses return JSON 404.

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
- In Runs, press **Cmd/Ctrl+K** for commands or **?** for shortcut help. J/K or the arrow keys move between commands, Enter activates one, and Escape returns focus. There are no run rows to select. Click **Shortcuts** to turn off **?**, **J** and **K** without disabling the other keys. Only this preference is saved in tab storage, so it survives reloads in that tab. If storage is unavailable, the choice applies to the current view.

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
