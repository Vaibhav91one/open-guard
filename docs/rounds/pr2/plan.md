# PR2: owner session and app shell

- Scope: unlock, protected shell, command and shortcut dialogs, and the honest empty Runs view. No Omega, run controls, fabricated records or new deployment.
- References: accepted tests.html, frontend.html, backend.html, wireframes.html and brand.html in Night Shift site, plus docs/design/linear.md. Match behaviors and Open Guard branding, not Linear artwork.
- Server acceptance: loopback and exact Host/Origin unchanged; once-per-start secret on the interactive terminal only; no secret persistence or telemetry. Server-owned expiring HttpOnly, SameSite=Strict cookie; CSRF on every POST including unlock; bounded retry/lockout and constant-time secret validation. Verify positive and negative authorization and expiry by tests on this app only.
- UI acceptance: unlock is the only unauthenticated screen. Verify keyboard and pointer unlock, expiry and return to unlock, shell hierarchy, empty state, Cmd/Ctrl+K and ? focus behavior, and J/K/Enter without fabricating records. Every screen clean on load, no failed requests or console errors.
- Each of at least ten rounds: exact-candidate Astra extra-high code review, independent blind Sol, typecheck/lint/Vitest/build/Playwright with axe, headed Chrome proof at 1440 light/dark and 390 touch, keyboard-only and reduced motion. Add regressions for verified defects; run fresh stress for clean rounds.
- Completion: exact PR head CI and unchanged SonarCloud gate green; both checks and remaining unknowns in pr2-ready.md. Wait for owner go. No merge or PR3.
