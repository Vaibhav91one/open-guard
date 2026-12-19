# PR1 foundation

1. Vite/React/strict TS/Tailwind and one accessible shadcn primitive, with deterministic token generation from accepted Open Guard stylesheet. Verify build, theme parity, keyboard focus, reduced motion and 390/320 touch dimensions. This is a foundation screen, not the PR2 shell.
2. Fastify, Zod and node:sqlite on Node 22.18+. Verify healthy and invalid config, in-memory SQLite on a synthetic query, teardown, loopback-only binding and API paths returning JSON 404, not the app. No sessions, Omega, broker or credentials in PR1.
3. Reproducible root commands and GitHub Actions job named ci: typecheck, lint, Vitest, build, and Playwright + axe against the real entry point. Ensure failed checks fail CI; no change to protection or Sonar settings.
4. Changelog, Linear pattern notes and redacted Tirion log. Ten real review and verification cycles, with independent blind Sol review. No push until review evidence is checked; never merge before green CI, Sonar, and explicit go.
