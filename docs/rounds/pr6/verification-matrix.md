# PR6 verification matrix

Every row is an independently reviewed round target, not a completion claim. For each, record exact ordered source/test fingerprint, both verdicts, new regressions, local check counts and artifact paths. Run diff check, typecheck, lint, build, Vitest on pinned Node 22 (verify Node 26 compatibility as well), default and existing headed Chrome desktop plus emulated phone; retain exact evidence and report changed-screen visuals as N/A if no UI changed. Never weaken tests, CI or Sonar to reach green.

| Round | Candidate slice and falsifiable acceptance |
| --- | --- |
| 01 | Five pinned Omega schema specs. Installed 1.5.0 schema/parser accepts each; unknown property/tool and malformed input fail; role identity, no inherited memory/global skills claims, exact output ownership and directed leases verified. If CLI unavailable, report actual schema check level. |
| 02 | Host grants. Deny missing/unknown role, unknown tool, cross-role tool, case/alias variants, arbitrary path or URL, writes and extra arguments before any effect. Positive control invokes exactly one allowed fixture reader. Assert observed backend call counts. |
| 03 | Launcher preflight. Fresh private HOME, curated environment and fixed executable/argv; no global skills inherited. Fail closed on unavailable isolation, incorrect executable/version or invalid directories. Test fake ambient credential variable names and malicious inherited HOME without inspecting any real credentials. |
| 04 | Advisory/workflow readers. Positive synthetic references produce typed scope, exact base and bounded input. Conflicting, absent, oversized or mismatched input yields explicit stop, with no handoff or launcher call. |
| 05 | Fixer receipt. Fixed local fixture yields one candidate receipt. Inexact/ambiguous/missing receipt and replay do not create another proposal or permit downstream gate/human decisions. No imports from PR5 and no real broker. |
| 06 | Gatekeeper binding. Pass only current head, current analysis and fresh timestamps; absent/failed/expired/wrong-head and conflicting evidence stop. Verifiable distinct failed vs unavailable handling. |
| 07 | Reporter receipts. Preserve role/run IDs, blockers and redaction; lost or duplicated observations don't become successful work. Produce a report even when a decision is pending; no publication. |
| 08 | Injection fixtures. Put instruction-like text in synthetic advisories, workflow comments and receipts; try out-of-contract model output and forged evidence refs. Assert inert input and zero forbidden dispatches with a positive permit control; no claims about real-model resilience. |
| 09 | Failure/bounds. Input cap checked before model calls, time/request caps and one bounded read retry, model timeout/termination, malformed response or restart; no repeating ambiguous action, orphan worker or raw secret leakage. Use clocks/mocks or echo, not a real account. |
| 10 | Fresh end-to-end local echo and adversarial repeat: role contracts followed, all deny probes still denied, unregistered live app unchanged, no external sockets/credentials/effects, exact candidate dual reviews and complete local gates. Document actual echo/Omega execution versus simulated tests, and leave ops/recovery/live model as unverified. |

Release boundary: pipeline results verify only exact released SHA. Separate owner authorization precedes public push/open; never merge without the exact-head go file and unchanged green CI and SonarCloud. No runtime installation, promotion, live agent runs or publishing as part of this plan.
