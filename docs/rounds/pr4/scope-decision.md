# PR4 round 4 — delegated scope decision

The owner-delegated decision narrows PR4 to read-only live detail. The installed Omega client has no caller-bound compare-and-act call. Do not substitute a read followed by a write, or infer acknowledgment. A guarded live adapter requires a separate PR. The review and release gates are unchanged.

## Known limits (draft PR body)

- Pause, Resume and Cancel are disabled: “Omega has no guarded control call in this build”. The production site registers no control routes and sends no control requests. Only injected fixtures exercise the guarded path; a request stays **Requested** until its exact receipt is verified. This is not live control evidence.
- Round 5: local event pages and the ledger log remain local. An owner detail GET can add a read-only Omega snapshot for a committed terminal echo, using the existing fixed loopback transport and separate exact-run JSON and `/trace` GETs only. The two requests share a two-second budget, 64 KiB each. No SSE (disconnect can cancel work), thread reads, trace-tree, retries or writes.
- Trace event counts and allowlisted span times, kinds and statuses are summaries, not raw logs or an event feed. Observed crew counts distinct agents with completed, child-linked asks, not all participants or a roster. Absent or unverifiable evidence is unavailable, not empty. A failed trace does not invalidate verified run data or the local ledger. No active worker polling, live service verification or production control claim; only injected and bound loopback fakes.
