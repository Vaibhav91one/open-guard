# Linear patterns for Open Guard

Reviewed 2026-12-19. Borrow interactions, not identity. Use Open Guard's own wordmark, paper/ink/cobalt tokens, type, icons and copy. No Linear assets, screenshots, CSS or branding.

| Accepted screen | Open Guard application |
| --- | --- |
| Unlock | Keep the shell quiet and sign-in singular. No private commands or data before unlock. |
| Dashboard | Use a desktop sidebar and compact mobile navigation. Run rows show status in text. J/K or arrows move; Enter opens. Cmd/Ctrl+K opens contextual commands, ? opens help. Ignore shortcuts in text fields; return focus on close. First load shows stable row skeletons; zero runs shows Start a run. |
| Run detail | Keep list context in a side panel at wide widths; use a full-width destination on phones. Preserve focus and selection. Controls show Requested until Omega acknowledges; roll back only on confirmed refusal. If uncertain, keep Requested and reconcile. |
| Fix review | Recheck refreshes the same revision. Never optimistically approve or report a passing gate. On unavailable, Recheck is primary; Reject is destructive secondary. |
| Morning report | Put the next owner decision first. Render a skeleton only before the first result; distinguish a failed load, an empty report and a stale snapshot. |
| Settings / limits | Settings applies a local draft for the next run only. No settings endpoint or remote acknowledgment. |

Across screens: match behavior, hierarchy and readable states in light and dark. Use the accepted Emil motion spec for short pointer feedback; keyboard and reduced motion remain instant. No copied timings or optimistic outcomes for consequential actions. PR1 establishes tokens and test rails only; interactive screens ship in later PRs.

Sources read 2026-12-19: [Linear Method](https://linear.app/method/introduction) (small changes and quality); [Issues](https://linear.app/docs/creating-issues) and [Contextual menus](https://linear.app/now/invisible-details) (keyboard and discoverability); [Changelog](https://linear.app/changelog/page/8) (search split view); [Design refresh](https://linear.app/now/behind-the-latest-design-refresh) (density and hierarchy); [Sync engineering](https://linear.app/now/rebuilding-delta-sync-read-path) (immediate local feedback, not a prescription for this app). Skeletons, rollback policy and motion are Open Guard decisions.
