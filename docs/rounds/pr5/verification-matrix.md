# PR5 verification matrix — planned

[Plan](plan.md). No row below is a test result. Acceptance IDs are from the accepted site's tests; named live items stay **TO VERIFY**. Each fixture is synthetic; no actual target/fork, credentials or live model.

| Slice / spec | Fails unless | Planned evidence |
|---|---|---|
| Fix proposal and source scope · G1, G5, G6 | Strict typed data matches one dependency, one run, fixed fork/own main, exact base and patch digest. Advisory and workflow metadata cannot broaden the scope or authorize any tool. Unknown/conflicting match stops. Workflow edits, merge, publish and other target requests refused. Unproven trigger safety leaves a local patch, never a fake success receipt. | Policy unit tests; mocked dispatch counter; scoped Tirion handoff with bounded fixture fields; zero effects on all denied paths. |
| Limits and retries · G2, G3 | Time/cost/one-fix checked by host before reserve and on reopening; no second fix. At most one retry of a safe read and only within budget, then record blocker; no provider switch or mutation replay. | Synthetic clock/ledger facts; concurrent intents and boundary tests; exact counts and refusal state. |
| Broker and exact reconciliation · G4, G5 | Reserve before simulated dispatch; only broker capability sees a fake effect adapter. Replayed identical intent returns saved response after owner authorization; changed input or competing intent cannot dispatch. On unknown outcome, adopt one exact intent/fork/base/digest/head receipt, otherwise hold. No real writer/credential. | SQLite transaction/failure, reopen and ambiguous-receipt fixtures; exact stored records and zero second calls. |
| Candidate gate · U5 / X7 fixture only | Exact passing analysis for current fork/head, accepted policy and time; red, unavailable, replaced, stale or mismatched result cannot authorize. Gatekeeper read cannot issue commits or run a workflow; entry CI/Sonar is separate. No exact candidate head means local patch only. | Injected gate provider with bound identity and date; stale races and late GET; prove Recheck reads only on unchanged revision. |
| Fix review and decisions · U5, U6 | Owner-only run-scoped fix list and fix detail; protected deep links. Approve only current head with fresh passing gate. Reject current head even when gate unavailable, secondary and never primary. Require reason and exact head/version/intent. 401 or 403 clears protected view; 409 refreshes and requires fresh review; no mutation retry on 429/503. | API and React race tests: replay, wrong/missing receipt, stale head/late GET, competing decision, ambiguous response, focus containment/return and empty/error states. Plain diff; Requested until a matching ack. Headed Chrome/axe evidence. |
| Five roles and launcher · G1–G3, G5–G6 | Real schema-supported config only (validate against installed/pinned schema offline); allow/deny in specs and trusted host. Bound context lease, input/output schemas, disabled memory/learning, no shell or arbitrary I/O. Echo and clean HOME enforced with owner inputs never copied. | Data-only cases, oversize input, unauthorized tool recorder, simulated launcher/retry with synthetic temporary directories; check dotfile/global skill discovery constraints, no actual Omega launch. |
| Release boundary · X2–X8 | No live/physical evidence asserted from a fake, echo scratch run or device emulation. | TO VERIFY later: product workflow against actual Omega; clean-HOME launcher runtime with guarded tools; real model/provider; push/draft publish-safety proof, real exact candidate analysis, actual approval and recovery, guarded live controls, and six-hour run. Ops/drill and report product work are outside PR5. |

## Ten distinct local review targets

These are prospective focuses, not permission to skip checks on unaffected areas. Each actual round reviews all changes and retains the latest proven failures/limitations. Use snapshots of the full exact candidate, scoped test fixtures and an honest result. If a slice or gate is missing, record changes requested/not run, fix and add or repeat rounds; ten passes are not presumed.

| Round | Focus and evidence to record |
|---|---|
| 01 | Pure plan/policy validation: refuse unsafe scope, limits, proof; prove local patch vs simulated eligibility. |
| 02 | Atomic local broker reservation, one fix and concurrent/replayed intent; exact writes/calls counted. |
| 03 | Lost or ambiguous fake acknowledgement on ledger reopen; reconcile one exact receipt, otherwise hold with zero retry writes. |
| 04 | Candidate gate: freshness and exact fork/head/analysis, stale sequence and read-only Recheck. |
| 05 | Owner route and decision contract, protected navigation, idempotent exact intent and uncertainty races. |
| 06 | Fix-review UI: literal diff, disabled/secondary actions, reason validation and focus across 1440/light/dark and 390/touch. |
| 07 | Omega specs and bounded launcher: five schema-checked roles, startup prerequisites, clean-HOME/echo fake. |
| 08 | Host enforcement and offline injection evals: only allowed mock tools; oversize, unexpected instruction, limits and retry edges. |
| 09 | Cross-boundary local synthetic story: fixture match → patch-only/simulated candidate → exact gate → human decision/receipt; late/no gate and no remote calls. |
| 10 | Whole-branch release audit and distinct stress (e.g. 320px with long synthetic diff plus slow/stale gate); no known blocker or overstated evidence before rebase/hosted checks. |

For each round: `git diff --check`, typecheck, lint, Vitest (unit/component), build, Playwright with axe and headed captures of each touched screen at 1440 light/dark, 390 via device emulation, keyboard-only and reduced motion. Record any contrast checks axe could not complete; emulation is not a physical device. Code review: GPT-6.2 Astra extra-high, logic file:line and UI Before | After | Why. Blind GPT-6.2 Sol checks the same exact snapshot independently. Save round logs `rNN.md` (≤30 lines), evidence under `screens/`, redacted Tirion prompts/results in the project log. After approved rebase, gate the exact hosted head with CI `ci` and SonarCloud Code Analysis. No exclusions, skipped tests or threshold changes. Keep hosted results separate from simulated fork candidate gate.
