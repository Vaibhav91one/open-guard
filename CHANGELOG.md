# Changelog

## Unreleased

- Run detail now explains disabled Pause, Resume and Cancel controls: “Omega has no guarded control call in this build”. Guarded controls remain fixture-only.
- Owner run detail can show a bounded, read-only Omega snapshot alongside local history: verified echo status, trace event counts and technical log summaries, and observed completed delegations. No live stream, raw output or full crew roster. Missing evidence stays unavailable; verified with local fakes only.
- Switching runs ignores late replies from the previous run. A React fixture returns a populated snapshot after its detail request was aborted. The selected run keeps its own local ledger event and partial snapshot, with controls disabled.

## [0.2.0] - 2026-12-20

- Added local owner unlock and an expiring, protected browser session.
- Added an app shell with keyboard controls and an honest empty Runs view.

## [0.1.0] - 2026-12-19

- Added a local Open Guard status page with a keyboard- and touch-accessible server and in-memory SQLite check.
- Added light and dark brand tokens and foundation checks for the web app and loopback API.
