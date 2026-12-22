# PR7 ops and recovery — local plan

Base: exact green PR6 squash commit `fd34dc187d19aec5b8b5e17b702d3ab32818751b`. Branch: `feat/7-ops-recovery`. Latest standing split assigns ops/recovery here; Morning Report is separate. Use existing architecture, backend, frontend, wireframe and acceptance documents as design references. Preserve draft-only behavior, no real runs, no real service effects, no public write, and no installs. Owner alone can start an actual run. Synthetic evidence does not qualify as six-hour or live recovery evidence.

| Round | Distinct verification |
| --- | --- |
| 01 | Pure policy for exact bounded start/stop thresholds. Unknown evidence fails closed. |
| 02 | Synthetic usage readings: freshness, identity, and incompatible windows cannot authorize action. |
| 03 | Duration, cost, and one-fix arithmetic under deterministic fixture clocks and ledgers. |
| 04 | Recovery fixtures: requested work versus confirmed receipt, no re-dispatch for ambiguity. |
| 05 | Idempotent exact checkpoint/restart semantics on a disposable local fixture. |
| 06 | Redacted rotating log fixtures with bounded output and no real secret access. |
| 07 | Inspect inert service and wake-lock templates; tests do not load them. |
| 08 | Dry-run drill on local throwaway fixtures; no shutdown, live worker, or real process control. |
| 09 | Operator runbook and clear distinction between synthetic proof and unverified live behavior. |
| 10 | Full exact-head local regression and independent approvals; headless desktop, phone and reduced motion where applicable. |

Review every round with Astra extra high and independent blind Sol on the exact fixture candidate. Preserve failures and retries. Use Node 22.18.0 and 26.8.2, local existing dependencies, and no CI/Sonar weakening. No shortened round count to meet the 15:30 IST target. No production integration that would cause live launch or external effects under this local scope.
