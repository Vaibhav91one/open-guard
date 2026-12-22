# PR6 R01 — static candidate for root review

`feat/6-agents` at `8208e1ba6756b8c02d614f86a0e1099a3f3f8210`, uncommitted. The PR5 split applies. No PR5 code, app registration, runtime, launcher or UI changes. The supplied plan and matrix are unchanged. This is a candidate, not a round verdict.

## Exact ordered source/test scope

1. `agents/advisory-watcher.json` — `read_synthetic_advisory_pair` → fixer (match)
2. `agents/fixer.json` — `request_no_effect_broker_fixture` → gatekeeper (proposal reference and exact head)
3. `agents/gatekeeper.json` — `read_synthetic_exact_head_gate`; no onward route
4. `agents/reporter.json` — `read_synthetic_ledger_receipts`; no onward route
5. `agents/workflow-auditor.json` — `read_synthetic_workflow_snapshot` → fixer (scope and citation)
6. `scripts/agents/contract.ts` — independent, exact JSON comparisons for the five profiles, requests, directed inputs and role-owned outputs. No implementation or dispatch of any named operation.
7. `scripts/agents/fixtures.test.ts` — six tests: fixed positive records, field omissions/substitutions/extras, cross-role and unknown names, evidence, blocked states, no head and failed-check controls.
8. `scripts/agents/specs.test.ts` — twelve tests: package versions, exact roster, portable schema and parser, host denials, identity, settings, directed leases and closed payloads.

Ordered digest `5f75999df98de84a38b12b61ede04c3db924f9617c21adbe559abd8d66b2f78b` from `shasum -a 256 agents/*.json scripts/agents/*.ts | shasum -a 256` in this worktree. This note and planning documents are outside the digest.

## Evidence and limits

- No local `node_modules` in PR6. Used the existing `../open-guard/node_modules` read-only; manifests and lockfiles of the two worktrees compared equal. Installed `@future-agi/omega` and `@future-agi/omega-core` both report **1.5.0** in package metadata. No CLI invocation. Tested the exported core `omegaAgentSpecSchema` with the locked Fastify compiler's Ajv 8 draft 2020-12 validator (`$anchor` declaration recognized), plus `validateAgentSpec` with zero warnings and `parseAgentSpec`. The parser alone warns on an unknown top-level key and accepts unfamiliar tool names. Neither is a host grant.
- Fixture assumption: one fixed synthetic run/base/policy, with literal references, a failed check and an incomplete report. Lease settings are local configuration (30 seconds, one reference, read/cite, non-retainable). Handoff schemas constrain inputs only; the two fixer inputs are separate, not authorization to act. No `contextMode` or output schema field is asserted on the portable specs. Prompts are configuration; empty skills, disabled memory and learning off do not demonstrate global skill suppression, clean history or isolation.
- Vitest 4.0.18, only the two files above, **18/18 passed on Node 22.18.0 and 18/18 on 26.13.0**. Used `startVitest` with explicit file filters, dependency aliases, env files and cache off, `allowOnly: false`. An initial negative test replaced a null blocker with null; corrected the mutation and reran both versions. With dependencies present the equivalent filter is `npm test -- scripts/agents/specs.test.ts scripts/agents/fixtures.test.ts`.
- Not verified: actual host calls, evidence acquisition/freshness, isolation, echo execution, model behavior or any later round. No network, live agents, credentials, browser runs, full regression/build gates, hosted checks or independent review verdicts. Changed-screen evidence: N/A.
