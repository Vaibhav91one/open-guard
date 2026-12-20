# PR3 remaining review rounds (plan, not results)
4. Browser storage lifecycle: throw once after recording the tab-local request marker; verify the deliberate read-only Retry clears only the matching never-sent marker and never issues a start. Compare with actual uncertain-request hold, unchanged.
5. Restart fidelity: close/reopen the synthetic local app and private SQLite ledger; verify acknowledgments, versions and ordered recent rows are unchanged, and the empty Unlock form never starts a run.
6. Bounded inputs and target copy: verify minimum/maximum allowed time/cost, one-fix cap, clearly labeled fixed scope and rejection of invalid UI inputs before confirmation.
7. Healthy-list and failure states: initial loading, empty, adapter unavailable, delayed refresh, stale snapshot, recovery, and clear no-repo-effects copy with ordinary synthetic reads.
8. Device/emulation and keyboard: collect screenshots for desktop light/dark, 390 touch, 320 stress, landscape and reduced motion; verify one primary action, focus, no overflows, and no hidden consequences.
9. State consistency: synthetic acknowledged versus unknown states, exact-key read and bounded latest 50, no loss of confirmed rows, no second dispatch after a read-only action.
10. Release audit: exact final fingerprint, fresh full pinned Node suite, headed captures and both blind independent reviews. Hosted ci and Sonar must both confirm exact head before ready; merge still requires matching GO.
