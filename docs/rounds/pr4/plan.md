# PR4 — Owner-only, read-only run detail

Recorded base: `da80b05407170d3131567438448a51f9cff27567`. R08 reconciles the plan and [verification matrix](verification-matrix.md) with the frozen [scope decision](scope-decision.md) and [README limits](../../../README.md#known-limits). It is an evidence audit, not a new gate result.

## What ships

- **Local ledger.** From `/` or `/runs`, **View run** opens `/runs/:id` for the unlocked owner. `GET /api/runs/:id` returns the saved start, limits, version and newest 100 SQLite events in sequence order. The plain-text `log` joins their summaries. `GET /api/runs/:id/events?cursor=N` pages forward through that same local history. A start acknowledgment confirms a finished echo, not current worker state.
- **Refresh and layout.** While the local start is `Requested`, serialize detail and event reads, then wait two seconds. Stop on terminal detail, not-found or navigation. Refresh the visible Runs list every ten seconds when idle with no open dialog. Keep the start form first on narrow screens (N3) and show full dates and UTC (N4).
- **Optional Omega snapshot.** Only the exact owner detail GET can add observations for a committed, matching terminal echo. The fixed loopback reader verifies the run before reading its trace. Show status, times, step count, trace event count, technical span summaries and counts of linked, completed delegations and distinct agents. Missing trace or crew evidence makes a verified run partial; an unverifiable run makes the snapshot unavailable. Neither erases local history. No raw worker logs, live event stream, active worker polling or full crew roster.

## What stays disabled

**Pause, Resume and Cancel fail closed.** “Omega has no guarded control call in this build”. The production site registers neither control POSTs nor a control-receipt route. The UI sends no control requests. Neither a saved receipt nor a fresh read can authorize a write. A caller-bound compare-and-act adapter requires a separate PR.

Only injected local fixtures exercise guarded commands and their responses. A reserved command stays **Requested** until its exact acknowledgment is committed. A timeout, newer version or unrelated receipt is not confirmation. No automatic resubmission.

## Verification and release

Implementation remains Tirion-only, within the narrowed Phase 8 scope. Use synthetic fixtures and existing trust guards; no live Omega, real credentials, repository/fork effects or deployments.

The ten-round minimum is unchanged. Each round requires exact-candidate code review, independent blind review, the five [local checks](../../../README.md#verify) on Node 22.18.0, headed responsive, keyboard and reduced-motion captures, and recorded failure/recovery results. R01–R07 are historical records; R08 review and validation remain separate. No ready file before hosted gates or merge without matching GO.
