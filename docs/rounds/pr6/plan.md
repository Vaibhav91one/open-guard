# PR6 plan — local Omega agents

**Base:** exact verified PR4 main `8208e1ba6756b8c02d614f86a0e1099a3f3f8210`, own `feat/6-agents` worktree. The PR5 split overrides the older combined plan. No imports or runtime prerequisites from PR5 and no coordination by copying its unmerged files. This PR proves defensive dependency hygiene and reporting with synthetic local data only. Real model/ops, production broker wiring, owner approvals, and Morning Report UI are separate work.

| Role | Sole host-granted operation | Bounded result or stop |
| --- | --- | --- |
| advisory-watcher | Read one synthetic lockfile and pinned advisory fixture | Match scoped package/base/range/ref; unknown or contradictory data stops. No external fetching or vulnerability research. |
| workflow-auditor | Read a preselected synthetic workflow snapshot | Return policy scope and source references, or stop on unknown scope. Assess configuration only; never modify or execute workflows. |
| fixer | Request a local, no-effect broker fixture | Return proposal/receipt reference only. No repository mutation, command execution, external calls or approval; missing exact head blocks onward gate requests. |
| gatekeeper | Read an exact-head gate fixture | Return head, analysis ID, checked time and verdict. Missing, stale, mismatched or failed evidence never counts as passing. No gate configuration writes. |
| reporter | Read synthetic ledger receipts | Report done, failed and needs-owner with citations, including incomplete states. Never wait for approval, fabricate success or send results externally. |

The allowlist lives in host-owned code, not just prompts or Omega metadata. Deny unknown roles, unknown tools, arbitrary paths/URLs and all unlisted capabilities before execution. Use Omega 1.5.0 validated fields only; context leases and handoff schemas validate inputs, not outputs. Validate outputs separately against host-owned schema, exact run/base/policy and evidence references. Treat all fixture text and model output as data. No shell, arbitrary filesystem/network, credential access, inherited chat/memory/learning, fork writes, live side effects or offensive workflows.

Launch only the approved pinned local echo executable with a fresh private clean HOME, controlled process environment and independent enforced local/offline boundaries. Clean HOME limits skill discovery; it is not a filesystem/network sandbox. Block startup if isolation or version cannot be demonstrated. Use only pre-existing local tooling; no login, real model, credentials or external services. Keep the launcher standalone and opt-in: normal server startup does not run agents or enable tools. Tests use deterministic fixture clocks and transcripts; never imply echo proves model judgment. Keep runtime data and the raw transcript out of the repository.

Follow the ten distinct rounds in the matrix. Tirion alone changes product code; Dot tracks exact candidate fingerprints, runs checks, records verdicts and commits. Every round runs Astra extra-high and independent blind Sol on the same candidate; a failed round stays failed until a later exact correction passes. Record sanitized outcome per round and include real Chrome evidence for touched UI; none planned here, so state that and retain existing headed regression checks. Do not claim hosted proof or write a ready file before authorized PR opening and both exact-head hosted checks; no merge without the exact-head go file. If >3h behind the split target, write schedule risk.

Sources: Phase 8 §§8.2–8.3, standing PR5 SPLIT notice, accepted Agents / Architecture / Backend / Acceptance Tests site pages and Omega 1.5.0 schema/spike evidence. Older Agents-page model assumptions do not override current echo-only scope.
