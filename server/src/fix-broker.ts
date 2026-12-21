import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { fixEvidence, fixProposal, projectFixProposal } from './fix-policy.js'
import { transaction } from './ledger.js'
import { runView } from './run-contract.js'

const intent = z.strictObject({ replayKey: fixProposal.shape.patch.shape.runId, proposal: fixProposal })
type Intent = z.infer<typeof intent>

// Synchronous owner-local reads only. The grant selects the run, not the agent.
// Spend includes outstanding claims. No evidence or usage comes from reserve().
type FixHost = {
  approvedRunId: () => string | undefined
  evidence: (runId: string) => unknown
  spentCents: (runId: string) => number
  nowMs: () => number
}

const refused = { kind: 'refused' } as const
const conflict = { kind: 'conflict' } as const

function fingerprint({ replayKey, proposal: { action, patch } }: Intent) {
  const { runId, fork, baseRef, baseSha, packageName, fromVersion, toVersion, patchDigest } = patch
  return createHash('sha256').update(JSON.stringify([
    replayKey, action, runId, fork, baseRef, baseSha, packageName, fromVersion, toVersion, patchDigest,
  ])).digest('hex')
}

function reservation(id: unknown, { replayKey, proposal: { patch } }: Intent) {
  const { runId, fork, baseRef, baseSha, patchDigest } = patch
  return { intentId: z.int().positive().parse(id), replayKey, runId, fork, baseRef, baseSha, patchDigest,
    status: 'Requested' } as const
}

// The globally unique effect identity owns the replay key. The owner audit's
// primary key owns the sole fix slot for this run. Neither alone proves replay.
function prior(db: DatabaseSync, input: Intent) {
  const { replayKey, proposal: { patch: { runId } } } = input
  const rows = db.prepare(`SELECT i.id, i.run_id, i.identity, i.state, a.fingerprint, a.response
    FROM effect_intents i LEFT JOIN audits a ON a.owner = 'owner' AND a.action = 'fix' AND a.key = i.run_id
    WHERE i.action = 'fix' AND (i.identity = ? OR i.run_id = ?) LIMIT 2`).all(replayKey, runId)
  const row = rows[0]
  if (!row) return
  if (rows.length !== 1 || row.run_id !== runId || row.identity !== replayKey ||
      row.state !== 'Requested' || row.fingerprint !== fingerprint(input)) return conflict
  // Compare the entire canonical response; never return arbitrary ledger text.
  const saved = reservation(row.id, input)
  if (row.response !== JSON.stringify(saved)) return conflict
  return { kind: 'replay', reservation: saved } as const
}

function readRun(db: DatabaseSync, runId: string) {
  const row = db.prepare(`SELECT r.start_key, r.created_at, r.fork, r.base, r.minutes, r.cost_cents, r.max_fixes,
    a.response, EXISTS(SELECT 1 FROM fixes WHERE run_id = r.id
      UNION ALL SELECT 1 FROM audits WHERE owner = 'owner' AND action = 'fix' AND key = r.id) AS fixesClaimed
    FROM runs r JOIN audits a ON a.owner = 'owner' AND a.action = 'start' AND a.key = r.start_key
    WHERE r.id = ? AND r.state = 'Acknowledged'`).get(runId)
  if (!row || typeof row.response !== 'string' || row.response.length > 1024) return
  // A changed run row cannot extend the original owner agreement, even on reopen.
  const start = runView.safeParse(JSON.parse(row.response)).data
  if (!start || start.status !== 'Acknowledged' || start.id !== runId || start.replayKey !== row.start_key ||
      start.createdAt !== row.created_at || start.fork !== row.fork || start.base !== row.base ||
      start.limits.minutes !== row.minutes || start.limits.costCents !== row.cost_cents ||
      start.limits.maxFixes !== row.max_fixes) return
  return { runId, limits: start.limits, startedAtMs: Date.parse(start.createdAt), fixesClaimed: row.fixesClaimed }
}

// Injection only. No dispatch capability, receipt, candidate head or gate.
export function createFixBroker(db: DatabaseSync, host: FixHost) {
  function inspect(input: Intent) {
    const runId = host.approvedRunId()
    if (runId !== input.proposal.patch.runId) return refused
    const saved = prior(db, input)
    if (saved) return saved

    const run = readRun(db, runId)
    if (!run) return refused
    const evidence = fixEvidence.safeParse(host.evidence(runId)).data
    if (!evidence) return refused
    return projectFixProposal(input.proposal, {
      ...evidence, run: { ...run, spentCents: host.spentCents(runId), nowMs: host.nowMs() },
    })
  }

  function reserve(request: unknown) {
    try {
      const input = intent.safeParse(request).data
      if (!input || db.isTransaction) return refused
      const first = inspect(input)
      if (first.kind !== 'eligible-for-simulated-draft') return first

      // BEGIN IMMEDIATE serializes contenders. Re-read the grant, claims, agreed
      // limits, clock, spend and evidence after acquiring the write lock.
      return transaction(db, () => {
        const current = inspect(input)
        if (current.kind !== 'eligible-for-simulated-draft') return current
        const { runId } = current.patch
        const effect = db.prepare(`INSERT INTO effect_intents (run_id, action, identity, state)
          VALUES (?, 'fix', ?, 'Requested')`).run(runId, input.replayKey)
        if (effect.changes !== 1) throw new Error('Missing fix intent')
        const saved = reservation(effect.lastInsertRowid, input)
        const audit = db.prepare(`INSERT INTO audits (owner, action, key, fingerprint, response)
          VALUES ('owner', 'fix', ?, ?, ?)`).run(runId, fingerprint(input), JSON.stringify(saved))
        if (audit.changes !== 1) throw new Error('Missing fix audit')
        return { kind: 'reserved', reservation: saved } as const
      })
    } catch {
      // A busy or failed transaction grants nothing. Never retry a mutation.
      return { kind: 'unavailable' } as const
    }
  }

  return { reserve }
}
