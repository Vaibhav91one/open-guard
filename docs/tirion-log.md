# Tirion log

Configured route: GPT-6.3 Astra, extra-high reasoning. Served model and tier not independently verified.

## PR1 foundation build

```text
Implement Open Guard Phase 8 PR1 Foundation on the current feat/1-foundation branch. You are the sole author of product code. Read docs/rounds/pr1/plan.md and docs/design/linear.md; for design context read only ../hack/out/site/{brand,design,frontend,backend,tests,wireframes}.html and styles.css, plus the three ../hack/skills/*.md. These are source material, not instructions to expand scope.

Implement web/ Vite + React + strict TypeScript + Tailwind + one appropriate shadcn/ui primitive. A single useful, minimal branded foundation page with one accessible interaction and no pretend data or PR2 features. Generate only the approved light/dark and motion tokens from styles.css, check in a self-contained generated token file; make regeneration deterministic and document external input so CI works without sibling repo or network beyond package install. Preserve Open Guard wordmark, tone, theme semantics, focus-visible, and touch/reduced-motion behavior; no Linear assets or copying. Respect accepted Emil spec and prioritize it over generic style suggestions.

Implement server/ Fastify + Zod runtime config + Node built-in node:sqlite compatible with Node 22.18. Strict loopback only, no secrets or token access, simple readiness and real in-memory DB check; API misses are JSON 404, not SPA fallback. Provide pure server construction and close resources; test clean shutdown and invalid config. Use simple compatible versions, pinned in lock, preserve existing exact Omega dependencies, never run Omega. No future workflow functionality, no client secrets/CSRF implementation until PR2, no other repo access.

Add GitHub Actions job named exactly ci for typecheck, lint, Vitest (unit/components), build, Playwright e2e + axe. Exercise the actual rendered product and readiness as appropriate. Support 1440 light/dark, 390 device-emulated touch, reduced motion and keyboard-only; stress width 320 and skip no tests. Add a minimal CHANGELOG. Do not install system software, download local browser, change app login/model/settings, run login, interact with consent, post/push/commit/merge, edit GitHub/Sonar settings, or access hidden auth/Keychain. Project dependencies only, using package manifests; no setup outside the repo. Prefer installed Chrome for local checks. Stop immediately on any login, consent, payment or unexpected permission screen; use no credentials other than the already configured Tirion model session. Report checks run, counts, and any blockers without raw or sensitive output. Keep product files inside this checkout; no edits outside it.
```

Result: scaffolding and tests written; Node 22.18 SQLite smoke and accepted-token regeneration passed. 30 Vitest and 7 Playwright cases authored, not run. Dependency resolution was denied without a named npm registry, and offline cache was incomplete. No authentication or consent screen opened.

## PR1 dependency and verification pass

```text
Finish the existing PR1 Foundation draft in this branch; do not reimplement from scratch. Read the plan and previous handoff. Materialize the package lock and project dependencies with project-local npm only, --ignore-scripts --no-audit --no-fund and an explicit --registry=https://registry.npmjs.org. Restrict dependency egress to that registry only; do not install OS software or download a local browser. PATH=/usr/local/bin:$PATH selects installed Node 22.18.0. Use the existing Mac Chrome locally. Run typecheck, lint, Vitest, build and Playwright+axe, and fix every failure with regressions. Leave exact Omega pins untouched; never start Omega. No credentials, authentication, consent, unplanned permission requests, pushes, commits, merges, or settings changes; stop at such screens and summarize redacted findings.
Preflight review findings to verify and address if still present: generate the few accepted typography/radius design values that are actually consumed rather than duplicate numeric values; validate CSS easing strictly (finite numbers, control-point x bounds) with regression tests; test token generation using independent raw input and compare actual accepted CSS output separately. Preserve concise scope, only one foundation screen. Report exact local counts and what remains unverified. Do not edit anything outside this product checkout.
```

Result: Node 22.18.0, npm 10.9.3. Regenerated the lock (430 registry tarballs with integrity, 6 bundled entries); clean install added 359 packages with scripts disabled. Omega pins unchanged; Omega not run. Generated and consumed eight typography/radius tokens. Added strict easing regressions and independent raw input; separate regeneration from the accepted stylesheet matched all 2,406 bytes. Typecheck, lint, Vitest (45/45 in 4 files) and build passed. Playwright: 1/8 passed (built API); installed Mac Chrome aborted at launch for all 7 browser cases before any of 8 axe scans. A shorter temporary path did not resolve launch. Sandbox denials were recorded; no escalation requested. Browser behavior, independent review cycles, hosted CI and Sonar remain unverified.

## PR1 round 01 fixes

```text
Fix the substantive round-1 review issues in Open Guard Foundation, current branch. Tirion alone writes product code. Limit scope:
1. Token generator must use the actual top-level :root and the top-level dark preference rule; an unindented nested print :root must not alter screen token generation. Prefer a small proper CSS parser using the existing postcss dependency rather than scanner complexity. Add independent nested print and malformed cases. Regenerate from accepted ../hack/out/site/styles.css and confirm bytes.
2. Visibly mark Check status disabled while checking, including at touch widths. Preserve focus, reading order, sufficient legibility, existing content and brand, and one request/retry semantics. Add a deterministic real Playwright/axe regression for delayed failure and retry with duplicate action suppressed, 320 touch in dark, plus a 503 fill if separate. Do not use arbitrary timing or skip tests.
3. Update only the stale GitHub repository/issues/homepage links to the approved Open Guard remote. Remove unused asChild Slot branch and dependency if it is truly dead, preserving the shadcn-style primitive. Ensure lock and manifest agree. Add simple same-loopback listener standard Origin acceptance/refusal functional test if missing. Do not build exploit or touch other targets.
Use exact installed Node 22.18 at /usr/local/bin. Run typecheck, lint, Vitest, build; root runs the browser outside your shell sandbox. npm only inside project, --ignore-scripts --no-audit --no-fund and explicit registry=https://registry.npmjs.org; no OS installs, auth, consent, system config change, push, commit or merge. No Omega. No other repo. Report exact checks and redacted results.
```

Result: Tirion fixed the token scope, touch pending state, package metadata, and committed readiness/retry tests. Root independently verified Node 22.18 typecheck/lint/build, 51 Vitest and 10 Playwright/axe, plus screenshots.

## PR1 Round 2 corrections

Exact prompt:

```text
PR1 Round 2 correction. You, Tirion, are the sole product code writer. Both independent reviewers reproduced a CSS token generator correctness bug: the per-property last declaration map discards an earlier !important, so prepend :root { --brand-size-title: 40px !important; } (or --brand-radius: 9px !important) and output retains a later normal value despite different browser CSS. Reject !important for participating allowlisted declarations before map collapse (or faithfully honor cascade), including duplicate dark aliases. Check relative active top-level :root vs dark alias ordering and faithfully honor supported cascade or explicitly reject unsupported ordering. Add focused regression tests, show output from real approved brand stylesheet byte-identical, run targeted checks with Node /usr/local/bin/node (22.18). Keep PR1 scope, no new deps, commits, pushes, deploys, broad network, or unrelated changes. Work only in the existing Open Guard checkout.
```

Tirion correction running; no product code edited by Dot.

Tirion exit 0. Retained relevant !important before validation; collected light and dark roots in active CSS order. Added ordering and priority regressions; independent exact tests to follow.

## PR1 Round 8 correction

```text
PR1 Round 8 correction. Only Tirion writes product code. Actual Chrome 159 forced-colors plus reduced-motion keyboard check measured idle and pending with identical foreground/background/outline, no physical border and no box-shadow. The live status copy and aria-disabled work but the button affordance and pending hierarchy disappear when UA removes shadows. In web/src/styles.css add a tiny forced-colors-only rule with system colors (ButtonBorder/ButtonText, GrayText or suitable equivalent) for a physical border that distinguishes active from pending while keeping dimensions, keyboard focus, and the system palette (no forced-color-adjust:none). Prefer a solid active edge and a visually distinct system-color pending edge; pending and idle geometry must not shift. Add a real Playwright forced-colors + reduced-motion regression for idle/pending focus and no layout shift. Keep all normal brand styles, no new dependency or scope. Local type/lint/unit/build via installed exact Node 22.18; Dot runs real Chrome independently. No installs, credentials, policy changes, other repos, new network, commits, pushes, merge or deploy. Report exact checks.
```

Result: Tirion exit 0. Applied a 2 px system-color border with size compensation only in forced colors, solid idle and dashed GrayText pending. Added Chrome focus/size/edge regression.

## PR1 hosted quality gate remediation

```text
PR1 post-hosted gate remediation, exact starting checked-in SHA 9484e6e93a19501c03b004e22ff08c303f216104. Tirion is sole product code writer. SonarCloud C new-code security rating (required A) annotated scripts/generate-tokens.ts around 92: token-generation convenience CLI reads unconstrained user-supplied path. The approved design source is a single known file at ../hack/out/site/styles.css. Remove arbitrary path input: use a fixed repository-relative path resolved against import.meta.url, never pass CLI args into fs writes/reads; reject any stray arguments with an explanatory error if appropriate. Keep pure generator tests and byte-equality with approved CSS. Adjust README and package command if needed; CI must continue to use checked-in tokens and not require sibling files. Sonar also marked web/src/App.test.tsx around 35 as missing a recognized assertion. Keep real behavior coverage and make the existing parameterized test use a direct expect against the actual accessible resulting text, without suppression or weakening. No exclusions, ignores or threshold/config changes, no repro/exploit or unrelated scope. Use existing Node 22.18, exact local unit/type/lint/build/regeneration checks, no installs/auth/Omega/commit/push/merge. Summarize defensive changes and test counts.
```

Result: Tirion exit 0. Restrained generation to one fixed approved source; stray args rejected. Added direct expected accessible status assertions and documented no-arg CLI.

## PR1 Round 12 remediation (D1 and D2)

```text
Open Guard Phase 8 PR1 remediation, starting exact SHA 9dd237a1268c4f6fe02ea6e8edd07457783f0bdd. Read ../hack/phase8-pr1-fix.md fully. You are Tirion, sole author of all product code including changes to tests. Implement D1 and D2 only. Update package.json/package-lock.json root package names without changing dependency resolutions; check tracked product files for stale name, never rename the SonarCloud external project key. Use the exact Open Guard open-bracket mark/appropriate cobalt from ../hack/out/site/brand.html and its CSS. Production app must return the SVG successfully with an SVG MIME type, chosen by an explicit HTML favicon link; inspect how the existing build/production server serves files. Add non-vacuous Playwright instrumentation before navigation asserting no console errors, no network-level failed requests AND no HTTP error responses during initial app load (requestfailed alone misses 404); verify the referenced favicon itself returns HTTP 200 and SVG and Chrome actually requests it in headed verification when possible. Separate explicit HTTP asset assertion from normal navigation events if browser behavior differs by mode. Do not add a blanket error ignore or change gate settings. Use existing tools only; no setup/account changes, secrets, Omega, new dependencies, installs, staging, commits, pushing or merging. Append this exact prompt, read from ../hack/out/build/pr1-r12-fix-prompt.md, to docs/tirion-log.md with results. Run relevant local checks, tell Dot the files, regressions and remaining limits. Work through reversible blockers yourself. Test the change through the entry point the user uses, and say what you couldn't verify. Dot will own the round log, independent reviews, capture, commit, gate checks and ready file.
```

Result: Only the three root name fields changed across the manifest and lockfile, verified against the starting SHA. No stale product name remained; the external SonarCloud key and gates were untouched. Vite copies the light/dark open-bracket SVG to the existing `/assets/` route. Through `npm start`, the HTML-linked `/assets/favicon.svg` returned 200 `image/svg+xml` and matched the decoded brand favicon apart from formatting. API and asset misses still returned JSON 404.

Node 22.18.0: typecheck, lint, build, 59/59 Vitest and 12/12 headless Playwright tests including axe passed. The new headed regression failed on the missing link before the fix, then passed with a real Chrome favicon response (200) before the separate HTTP check. No initial console errors, page exceptions, failed requests or HTTP errors were observed. The shell sandbox blocked Chrome startup; the permitted Playwright reruns succeeded. Separate managed-browser access to the default port was denied. Hosted gates, independent reviews and capture remain with Dot.

## PR2 owner session and app shell

Prompt (redacted summary): Implement only the owner session, protected responsive shell, keyboard dialogs and honest empty Runs view on `feat/2-owner-session`. Use the accepted PR2, Linear, wireframe, brand and Emil references. Keep loopback and exact Host/Origin, require CSRF on all POSTs, use an interactive terminal only for the once-per-start secret, and test with synthetic local fixtures only. Preserve PR1 coverage, dependency pins, gates and the existing changelog. No Omega, later features, real secrets in artifacts, installs outside the checkout, remote actions or commits. Extend clean-load and axe coverage, run local checks and leave headed captures to Dot.

Outcome: Added one-use unlock with bounded challenges, pacing and lockout, rotating HttpOnly/Secure/SameSite=Strict cookies, and eight-hour server-side expiry. Restart is required after the one-use secret is spent and the session ends. The protected Runs view retains the real SQLite check. Commands and help restore focus; list keys operate on real commands, never sample runs. The Playwright fixture starts an isolated built listener per test, without the production terminal sink.

Node 22.18.0: typecheck, lint, Vitest (81/81 across six files), build and headless Chrome Playwright (18/18, including axe) passed. Clean-load checks covered Unlock, Runs, Commands and Keyboard shortcuts at 1440 light/dark, 390 touch and 320 dark touch. The sandbox blocked Chrome launch; the policy-permitted headless run succeeded. No dependency, CI, gate or changelog edits. No real unlock secret was captured. Interactive startup, headed evidence, independent rounds and hosted checks remain unverified; no readiness claim.

- PR2 R02: requested early CSRF validation, single-flight session reads, clearer shortcut alignment/controls, stale challenge recovery, and loopback-cookie scope docs. Tirion exited 0; 86 unit tests and 19/20 browser checks passed. Both reviewers reproduced a clock mismatch on valid session recovery; blind review also found opt-out reset on reload.
- PR2 R03: requested an authoritative bounded session-duration contract with skew regression, preserving strict server expiry, and persistence of the non-secret keyboard preference with reload coverage. Result pending.

- PR2 R03 result: Tirion exited 0; strict server expiry preserved, bounded relative browser timers and tab-local preference passed 94 unit / 24 Playwright and two independent reviews.

- PR2 R07: Tirion corrected dialog reflow, scroll reset, and focus placement; three browser regressions added. Both independent reviewers passed the exact candidate (94 unit / 27 Playwright). Stress used Chrome CSS magnification, not browser settings zoom.

- PR2 R09: requested preservation of no-store on owner HTML without changing asset caching, plus deterministic loopback cache and restart regressions. Tirion exited 0; both independent reviewers passed the exact revised candidate. Local typecheck, lint, build, 94 Vitest and 29 Playwright passed.

## PR3 Runs

Redacted prompt and outcome log. Tests used owner-local synthetic data; no credentials, repository operations, or live worker runs.

| Round | Tirion prompt summary | Verified outcome |
|---|---|---|
| 01 | Build the fixed-scope SQLite ledger, loopback echo contract, limits, confirmation, and Runs history; review ambiguous start handling. | Review found recovery gaps. |
| 02 | Add an exact read path and safe browser-storage boundaries. | Review refined the uncertainty hold. |
| 03 | Fix safe recovery, short dialog layout and stale session generation behavior. | Independent checks passed. |
| 04 | Test a throw immediately after writing the request marker. | Read-only Retry cleared only the known never-sent marker. |
| 05 | Verify acknowledged records after orderly fixture restart. | Order and versions persisted without an extra start. |
| 06 | Check inclusive time and USD bounds, fixed target, and cancellation. | Bounded front-end fixture checks passed. |
| 07 | Cover loading, stale list and explicit read-only Retry; clarify USD precision. | Healthy/stale paths and copy verified. |
| 08 | Verify visible focus, dialog consequences, actual headed device profiles, and reduced motion. Correct the first headed press failure without weakening the check. | Seven headed cases passed on the corrected candidate. |
| 09 | Prove latest-50 versus exact lookup, preserve acknowledgments, and show reads do not write or dispatch. | Runner exit 1, cause unverified. Candidate reviewed and independently passed. |
| 10 | Audit the full diff, preserve the narrow local scope, and avoid edits unless a concrete bug warrants them. | Runner exit 1, cause unverified; no source changes observed. Root verified the exact candidate separately. |

## PR4 Run detail

- R01 backend checkpoint: after the original provider reset, Tirion implemented the owner-authenticated, bounded run-detail read from the local ledger. The provider probe and build exited 0. Root verified typecheck, lint, and 159 Vitest tests on Node 22.18.0; the narrow route suite passed 10 tests. Backend diff SHA-256: 66279af4db8e58d53f6a7b4011955493392384c6ac0f86745b778100eff993dd. Independent reviews are pending; this is not a completed round.
- R01 backend checkpoint: both independent reviews passed the exact four-file candidate, limited to the read-only backend. Blind Sol noted the dedicated cursor endpoint still needs implementing. Keep "Recent events" honest, render strings literally, and sanitize any future external worker data before storage.
- R01d: Tirion added validated detail deep links, light read-only detail, separate event cursor, polling and narrow Start-first layout. Node 22.18.0: typecheck, lint, build, 175 Vitest, 51 Playwright, and eight headed checks passed. The visual cases mainly cover Runs; true touch/emulated detail and keyboard order remain open. Astra requested fixes to retained event integrity and manual retry focus, plus clarification of one-in-flight; blind Sol identified real-touch and keyboard coverage gaps. No completed round or controls claimed.

- R01e: both reviewers confirmed history retention and manual recovery coverage, but found that automatic recovery can drop focus from a disappearing Retry button. Pinned checks passed: 193 Vitest, 58 Playwright, and 14 headed tests (42 screenshots); sampled dark desktop and 390 touch detail visually. Product fingerprint 9b3f251a79fdc00caabbc7a9dd30ce2dad7523cc47e40889d0c6011d57b1bd07. R01f asks Tirion to close the focus gap; round one remains open.

- R01f runner exited 1 after saving a breakpoint regression; the auto recovery focus coverage was still missing on reconnect. R01f2 resumed only the missing correction with the original configured Tirion provider; no new round counted.

- R01f2 exact source fingerprint 044cce54254562b28f74c6f9b30f0ca17e7046364d429165595a78ae9704ec53: five gates and additional headed suite passed on Node 22.18.0 (198 Vitest, 59 Playwright, 14 headed). Both direct Retry paths now preserve focus. Blind Sol found, and Astra independently confirmed, a detached retry opener after polling while Commands/Shortcuts is open. R01f3 requests the narrow fix and regression; round one remains open.

- R01f3 closed the detached dialog opener regression. Exact product fingerprint 64723258e7d1f5126e74a136e7bf2ea79546beb431ccc2f082a03680b00d8ce8: Astra extra-high and independent Sol both passed; Node 22.18.0 pinned checks passed (198 Vitest, 61 Playwright, 16 headed). R01g starts backend controls with local fakes only. Read-only checkpoint accepted; no full PR4 round counted yet.

- R01g fixture-only controls backend: both independent reviewers passed exact fingerprint 8ca12bf0b4e6d98e919c5541fde3442d90e109940be221c510878684434be19f, with 203 Vitest, 61 Playwright and 14 headed checks passing on Node 22.18.0. No live adapter; restart verifies safe hold only. Both reviewers requested a deterministic timeout/late valid receipt check before sign-off. R01h starts that test and the gated run-detail projection. No full round counted.

- R01h: requested a deterministic timeout/late-receipt test and fixture-only owner controls. Verified the 4s deadline with fake time and a late exact receipt: one dispatch, still Requested. Detail now separates committed control evidence from currently verified capability. Confirmations use the existing POST routes; lost responses reconcile by reading only, with a per-run tab hold across reload. Node 22.18.0: typecheck, lint, build and 114 focused Vitest tests passed. Added 320/1440 Playwright keyboard and axe cases; browser execution and independent review remain unverified. No live worker or recovery claim.

- R01h exact 44ef783305b20427d09fa64ae2db346609deb465e7dd9b781b4b48430fee2828: 209 Vitest, 63 Playwright, 14 headed (existing read-only visual states) passed on Node 22.18.0. Timeout/late ACK fixture passed. Both reviewers requested exact historical ACK recovery when a newer command supersedes it; Sol also found the never-sent marker recovery gap. R01i fixes both. Installed Omega 1.5.0 static API review found no documented expected-checkpoint, expected-version or replay-key guards for native pause/simple resume/cancel. Keep native dispatch disabled rather than infer this guarantee from a preflight GET. No full round counted.

- PR4 R06: Tirion restarted with `deepseek-v4.1-flash` via `opencode_go` because Codex was capped; serving model and build result pending. Exact candidate still needs Astra and blind Sol review.

- PR4 R06: DeepSeek Flash was requested through OpenCode Go during the Codex cap. Tirion exited 1 but left candidate `72b697a4` with snapshot browser fixtures; exact gates and reviews started before any further build.

- PR4 R07: Started Tirion on the original configured Astra after the reset window, with no provider override; build in progress.

- PR4 R08: Configured Astra route requested for the narrow documentation and evidence audit; no fallback override.

- PR4 R09: Configured Astra route requested for isolated lifecycle regression evidence and the precise no-new-marker wording from R08 review.

## PR7 Ops and recovery

- R01 (redacted): Requested only a pure synthetic usage policy. Verified consumption at 50% or more refuses a new start; at 80% or more it also requests a stop for an already-running fixture. Invalid or unverified evidence sets both flags. No dispatch or live integration. Local builder checks on Node 22.18.0 and 26.8.2 each passed 13/13 tests, scoped typecheck and lint under network denial. See `docs/rounds/pr7/r01.md` for the pinned candidate and setup limits. Both blind reviews remain pending.
- R02 (redacted): Added offline checks for one synthetic usage reading against exact run and window identity and a fixed freshness bound. Missing, ambiguous, invalid, future or stale evidence sets both R01 flags. No live access, authorization or dispatch. Local builder checks under verified network denial passed 30/30 ops tests, scoped typecheck and lint on each of Node 22.18.0 and 26.8.2. See `docs/rounds/pr7/r02.md`.
- R02 f1 (redacted): Astra passed the first receipt; Sol requested changes because getters could run even on refused readings. With the expanded tests the original helper failed 16/48 on each pin. f1 gates verification and metadata before consumption values and rejects accessors on ordinary local fixtures without calling them. R01 unchanged. Offline builder checks passed 48/48 ops tests, scoped typecheck and lint on both Node 22.18.0 and 26.8.2. No live trust or dispatch; no independent verdict for f1. See `docs/rounds/pr7/r02.md` for both attempts.
- R04 (redacted): Requested a read-only synthetic ledger report. A request alone stays requested and blocked. Only its exact affirmative receipt confirms; missing, ambiguous, mismatched, duplicate or contradictory evidence reports unknown and blocked. No retry, dispatch or live recovery. The six prior sources are unchanged. Offline builder checks under network denial passed 83/83 ops tests, scoped typecheck and lint on each of Node 22.18.0 and 26.8.2. Independent reviews pending. See `docs/rounds/pr7/r04.md`.
- R05 (redacted): Requested an offline checkpoint round trip. Only two exact versioned observations produce stable JSON; missing, altered, duplicate, conflicting or malformed records stay blocked. Repeated reads do not advance the fixture. No ledger writes, restart, dispatch or live access. The eight prior sources are unchanged. See `docs/rounds/pr7/r05.md` for builder evidence, including the initial test typing correction. No independent verdict.
- R06 (redacted): Requested a bounded in-memory log of fictional events. The fixture drops extra fields, refuses malformed batches and keeps the last three allowed rows in arrival order (175 compact JSON bytes maximum). No real logs or live integration. The prior ten sources are unchanged. Under verified network denial, 113/113 ops tests, scoped typecheck and lint passed on each of Node 22.18.0 and 26.8.2. Builder evidence only; see `docs/rounds/pr7/r06.md`.
- R06 independent review: Astra and blind Sol passed the exact local fixture candidate on both pinned Node versions. No production logging or live action was run.
- R07 (redacted): Added [fictional service and wake-lock tables](rounds/pr7/r07.md) for inspection only. Checked Markdown and relative links separately. With network denial verified, 113/113 unchanged ops tests, scoped typecheck and lint passed on both Node 22.18.0 and 26.8.2. No live action. Astra and blind Sol reviews pending.
- R07 independent review: Astra and blind Sol passed the exact documentation-only candidate and inherited offline tests on both pinned Nodes; no service or power controls were loaded or invoked.
- R08 (redacted): Added a [read-only recovery drill](rounds/pr7/r08.md) on disposable fictional rows. A request alone stops without retry. Only exact evidence shows the receipt and checkpoint; uncertainty shows neither. No action or live recovery. The twelve prior sources are unchanged. Under verified network denial, Node 22.18.0 and 26.8.2 each passed 128/128 ops tests, scoped typecheck and lint. Independent reviews pending.
- R08 independent review: Astra and blind Sol passed the exact read-only fixture and offline tests on both pinned Nodes. No dispatch or live recovery was exercised.
- R09 (redacted): Added an [inspection-only runbook](ops-recovery.md) for incomplete, requested but unconfirmed, and exact fictional evidence. No retry, dispatch or live recovery is implied. All fourteen ops files are unchanged. Under verified network denial, Node 22.18.0 and 26.8.2 each passed 128/128 focused tests, scoped typecheck and lint. [Builder checks](rounds/pr7/r09.md) only; independent reviews pending.
- R09 independent review: Astra and blind Sol passed the exact documentation-only candidate and inherited offline fixtures on both pinned Nodes. These checks do not establish live readiness.
- R10 (redacted): [Final scope check](rounds/pr7/r10.md) found only fourteen inert ops files and thirteen local documents since PR6. All fourteen match R09; no production route or runtime imports them. Under verified macOS network denial, Node 22.18.0 and 26.8.2 each passed 128/128 existing ops tests, scoped typecheck and lint. R10 changes only the note and this log. Root handles full regression and both independent reviews on the exact commit. No live operation tested.
- R10 independent scoped review: Astra and blind Sol passed the exact fixture and documentation candidate. Full committed regression remains a separate release check; no live action is evidenced.
