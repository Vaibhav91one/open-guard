# Open Guard

This foundation checks whether the local server can query its in-memory SQLite database. It does not start reviews or access repositories. The only API is `GET /api/health`: `200` with `{"ready":true}` or `503` with `{"ready":false}`. API misses return JSON 404.

## Run locally

Use Node 22.18.0 and npm from the checkout root. No `.env`, login or service setup is needed.

```sh
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org
npm run build
npm start
```

Open the loopback address printed at startup. Only `HOST=127.0.0.1` is accepted. `PORT` defaults to 3000 and accepts decimal values from 1 through 65535. Stop with Ctrl+C to close the listener and database.

## Verify

```sh
npm run typecheck
npm run lint
npm test
npm run build
npm run test:e2e
```

Playwright starts a separate instance of the built server on `127.0.0.1:4173`. It uses installed Chrome (also available on the hosted Ubuntu runner), not a downloaded browser. The tests use the real built page and API, with axe checks in both themes, touch emulation, keyboard and reduced motion.

## Brand tokens

Builds and tests, including CI, use the checked-in `web/src/tokens.generated.css` without the design checkout. To refresh it locally, place the approved Open Guard stylesheet at `../hack/out/site/styles.css` relative to the checkout root. The command accepts no arguments:

```sh
npm run tokens
```

The generator reads the light/dark palette, motion, and the page’s typography and radius variables from standalone `:root` blocks in a fixed order. Review the generated CSS and update the independent raw declarations in `scripts/generate-tokens.test.ts` when the approved design changes. Vitest compares their output byte for byte with the checked-in CSS. No external fonts, assets or registry calls are needed after package installation.
