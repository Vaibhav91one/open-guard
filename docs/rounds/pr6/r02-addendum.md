# PR6 R02 — corrective candidate: exact role instructions

`feat/6-agents` · base `8208e1ba6756b8c02d614f86a0e1099a3f3f8210` · uncommitted, awaiting both independent reviews.

Both R01 reviewers requested changes on `5f75999df98de84a38b12b61ede04c3db924f9617c21adbe559abd8d66b2f78b` (recomputed before editing). `acceptsSpec` copied any nonblank instructions from the candidate into its expected profile. The [R01 evidence](r01-addendum.md) is preserved; its profile check did not pin the text.

**R02 ordered source/test fingerprint:** `a3f040ec86c0ebf58a1a0538f84ae852d960c1bdd446ec2e326453e5094a11b4`. Same eight files and order as R01, excluding docs: `shasum -a 256 agents/*.json scripts/agents/*.ts | shasum -a 256` from the worktree root. Only `scripts/agents/contract.ts` and `scripts/agents/specs.test.ts` changed in that set.

## Correction and coverage

- The five unchanged R01 instruction strings are the reference text. Each host profile now holds its own literal, independent of incoming JSON. The full comparison uses that literal without trimming or substitution. The tool-name check alone is not a pin.
- All five original specs pass. For each role, a contradictory data/instruction reversal, a benign rewrite and a trailing space retain the allowed tool name. All 15 edits pass the portable schema and Omega validation but fail the host comparison.
- All 20 ordered cross-role pairs are rejected with only `instructions` swapped, both verbatim and with the tool name changed to the receiving role’s allowed tool (40 cases). The other profile fields stay fixed.
- Before the fix on Node 22.18.0, all 10 new tests failed on acceptance of changed instructions; the original 18 passed. After the fix, Vitest 4.0.18 passed **28/28 on Node 22.18.0** (`/usr/local/bin/node`) and **28/28 on Node 26.8.2** (`$HOME/.local/bin/node`): 22 in `scripts/agents/specs.test.ts`, 6 in `scripts/agents/fixtures.test.ts` per runtime.
- Focused `startVitest` runs used those two filters, `allowOnly: false`, no env files or cache, and the existing `../open-guard/node_modules` via `NODE_PATH` and ESM aliases for Vitest and the Omega core schema. Manifests and lockfiles compared equal. Node 22 focused TypeScript 5.9.3 no-emit (local settings, sibling type paths) and ESLint (identical config, zero warnings allowed) passed for the three agent TS files. No installs.

This is static profile integrity only. It does not prove runtime isolation, instruction following, tool enforcement or backend call counts. No agent or launcher ran. No consumer registration, PR5 changes, network, credential use, full build, browser or hosted checks. The matrix’s separate host-grant exercise is not claimed here.
