import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { fixEvidence, fixProposal, projectFixProposal } from './fix-policy.js'
import { transaction } from './ledger.js'
import { runView, type Run } from './run-contract.js'

const intent = z.strictObject({ replayKey: fixProposal.shape.patch.shape.runId, proposal: fixProposal })
type Intent = z.infer<typeof intent>

const revision = fixProposal.shape.patch.pick({
  runId: true, fork: true, baseRef: true, baseSha: true, patchDigest: true,
}).extend({
  intentId: z.int().positive(), replayKey: intent.shape.replayKey,
  head: fixProposal.shape.patch.shape.baseSha, observedAtMs: z.int().nonnegative(),
})
const receipt = revision.extend({
  source: z.literal('synthetic'), remoteRef: z.string().regex(/^fixture-[1-9][0-9]{0,8}$/), draft: z.literal(true),
})
const storedDraft = receipt.pick({ remoteRef: true, head: true })

// Private audit data, never part of the request or the returned reservation.
// The response is reconstructed from the intent and receipt, not trusted here.
const auditRecord = z.strictObject({
  reservation: z.unknown(),
  authorization: z.strictObject({
    reservedAtMs: z.int().nonnegative(), spentCents: z.int().nonnegative(), evidence: fixEvidence,
  }),
})
type Authorization = z.infer<typeof auditRecord>['authorization']
type Agreement = { start: Run, fixesClaimed: number }

// Synchronous owner-local reads only. The grant selects the run, not the agent.
// Spend includes outstanding claims. No evidence or usage comes from reserve().
type FixHost = {
  approvedRunId: () => string | undefined
  evidence: (runId: string) => unknown
  spentCents: (runId: string) => number
  nowMs: () => number
  // Independent, in-memory fixture snapshots. A receipt cannot certify its own head.
  verifiedHead?: (intentId: number) => unknown
  receipts?: (intentId: number) => unknown
}

const refused = { kind: 'refused' } as const
const conflict = { kind: 'conflict' } as const

// Bind the schema-normalized request, original run agreement and locked host
// snapshot to this specific intent. Acknowledgement never changes this binding.
function fingerprint(id: number, input: Intent, agreement: Agreement, authorization: Authorization) {
  return createHash('sha256').update(JSON.stringify([id, input, agreement, authorization])).digest('hex')
}

function projectAtReservation(input: Intent, { start, fixesClaimed }: Agreement, authorization: Authorization) {
  const { evidence, reservedAtMs, spentCents } = authorization
  return projectFixProposal(input.proposal, { ...evidence, run: {
    runId: start.id, limits: start.limits, startedAtMs: Date.parse(start.createdAt),
    nowMs: reservedAtMs, spentCents, fixesClaimed,
  } })
}

function readAuthorization(response: unknown) {
  if (typeof response !== 'string' || response.length > 4096) return
  try {
    return auditRecord.safeParse(JSON.parse(response)).data?.authorization
  } catch {
    return
  }
}

function reservation(id: unknown, { replayKey, proposal: { patch } }: Intent) {
  const { runId, fork, baseRef, baseSha, patchDigest } = patch
  return { intentId: revision.shape.intentId.parse(id), replayKey, runId, fork, baseRef, baseSha, patchDigest,
    status: 'Requested' } as const
}
type Reservation = ReturnType<typeof reservation>

function acknowledgement(saved: Reservation, { remoteRef, head }: z.infer<typeof storedDraft>) {
  return { ...saved, status: 'Acknowledged', source: 'synthetic', remoteRef, head, draft: true } as const
}

function auditResponse(reservation: Reservation | ReturnType<typeof acknowledgement>, authorization: Authorization) {
  return JSON.stringify({ reservation, authorization })
}

function matches(saved: Reservation, observed: z.infer<typeof revision>) {
  return observed.intentId === saved.intentId && observed.replayKey === saved.replayKey &&
    observed.runId === saved.runId && observed.fork === saved.fork && observed.baseRef === saved.baseRef &&
    observed.baseSha === saved.baseSha && observed.patchDigest === saved.patchDigest && observed.head !== saved.baseSha
}

function readDraft(host: FixHost, saved: Reservation, { reservedAtMs, evidence }: Authorization) {
  const verified = revision.safeParse(host.verifiedHead?.(saved.intentId)).data
  if (!verified || !matches(saved, verified)) return
  const candidates = host.receipts?.(saved.intentId)
  // Never filter, truncate or deduplicate an ambiguous observation.
  if (!Array.isArray(candidates) || candidates.length !== 1) return
  const draft = receipt.safeParse(candidates[0]).data
  if (!draft || !matches(saved, draft) || draft.head !== verified.head || draft.observedAtMs < verified.observedAtMs) return
  // reservation <= verified head <= receipt <= evaluation. The older of
  // the two independent observations must still be fresh, not the old proof.
  const nowMs = revision.shape.observedAtMs.safeParse(host.nowMs()).data
  if (nowMs === undefined || verified.observedAtMs < reservedAtMs || draft.observedAtMs > nowMs ||
      nowMs - verified.observedAtMs >= evidence.maxEvidenceAgeMs) return
  return draft
}

// Read the run agreement, global replay key, sole run claim and any receipt in
// one snapshot. Neither an orphan audit nor a receipt alone proves a result.
function lookup(db: DatabaseSync, input: Intent) {
  const { replayKey, proposal: { patch: { runId } } } = input
  const rows = db.prepare(`SELECT r.start_key, r.created_at, r.fork, r.base, r.minutes, r.cost_cents, r.max_fixes,
    r.version, a.response AS startResponse, EXISTS(SELECT 1 FROM fixes WHERE run_id = r.id) AS fixesClaimed,
    i.id, i.run_id, i.identity, i.state, f.fingerprint, f.response, c.intent_id, c.remote_ref, c.head, c.omega_ack,
    EXISTS(SELECT 1 FROM receipts WHERE remote_ref = c.remote_ref AND intent_id <> i.id) AS reused
    FROM runs r JOIN audits a ON a.owner = 'owner' AND a.action = 'start' AND a.key = r.start_key
    JOIN effect_intents s ON s.run_id = r.id AND s.action = 'start' AND s.identity = r.start_key AND s.state = 'Acknowledged'
    JOIN receipts ack ON ack.intent_id = s.id AND ack.omega_ack = r.omega_run_id
    LEFT JOIN effect_intents i ON i.action = 'fix' AND (i.identity = ? OR i.run_id = r.id)
    LEFT JOIN audits f ON f.owner = 'owner' AND f.action = 'fix' AND f.key = r.id
    LEFT JOIN receipts c ON c.intent_id = i.id
    WHERE r.id = ? AND r.state = 'Acknowledged' LIMIT 2`).all(replayKey, runId)
  const row = rows[0]
  if (!row || typeof row.startResponse !== 'string' || row.startResponse.length > 1024) return refused
  // A changed run row cannot extend the original owner agreement, even on reopen.
  const start = runView.safeParse(JSON.parse(row.startResponse)).data
  if (!start || start.status !== 'Acknowledged' || start.id !== runId || start.replayKey !== row.start_key ||
      start.createdAt !== row.created_at || start.fork !== row.fork || start.base !== row.base || start.version !== row.version ||
      start.limits.minutes !== row.minutes || start.limits.costCents !== row.cost_cents ||
      start.limits.maxFixes !== row.max_fixes || row.fixesClaimed !== 0) return refused
  const agreement = { start, fixesClaimed: row.fixesClaimed }
  if (row.id === null && row.fingerprint === null) return { kind: 'unclaimed', agreement } as const
  if (rows.length !== 1 || row.run_id !== runId || row.identity !== replayKey) return conflict

  // Validate only the original decision here. Never backfill a legacy claim
  // from today's host facts or return arbitrary ledger text.
  const saved = reservation(row.id, input)
  const authorization = readAuthorization(row.response)
  if (!authorization || row.fingerprint !== fingerprint(saved.intentId, input, agreement, authorization) ||
      projectAtReservation(input, agreement, authorization).kind !== 'eligible-for-simulated-draft') return conflict
  if (row.state === 'Requested' && row.intent_id === null && row.response === auditResponse(saved, authorization)) {
    return { kind: 'pending', reservation: saved, authorization, fingerprint: row.fingerprint } as const
  }
  if (row.state !== 'Acknowledged' || row.omega_ack !== null || row.reused) return conflict
  const draft = storedDraft.safeParse({ remoteRef: row.remote_ref, head: row.head }).data
  if (!draft || draft.head === saved.baseSha) return conflict
  const result = acknowledgement(saved, draft)
  if (row.response !== auditResponse(result, authorization)) return conflict
  return { kind: 'replay', reservation: result } as const
}

// Internal ledger projection for an already owner-scoped review snapshot. Rebuild
// the original input from the locked evidence, then require the broker's full
// agreement, fingerprint and unique committed synthetic receipt, not just a head.
export function verifiedFixtureDraft(db: DatabaseSync, runId: string) {
  const row = db.prepare(`SELECT i.identity, a.response FROM effect_intents i
    JOIN audits a ON a.action = 'fix' AND a.owner = 'owner' AND a.key = i.run_id
    WHERE i.run_id = ? AND i.action = 'fix'`).get(runId)
  const saved = readAuthorization(row?.response)
  if (!saved || saved.evidence.expected.runId !== runId) return
  const input = intent.safeParse({ replayKey: row?.identity,
    proposal: { action: 'propose-dependency-update', patch: saved.evidence.expected } }).data
  if (!input) return
  const record = lookup(db, input)
  if (record.kind === 'replay') {
    return { draft: record.reservation, patch: input.proposal.patch, reservedAtMs: saved.reservedAtMs }
  }
}

// Injection only. Neither operation has a dispatch capability or a gate.
export function createFixBroker(db: DatabaseSync, host: FixHost) {
  function read(input: Intent) {
    if (host.approvedRunId() !== input.proposal.patch.runId) return refused
    return lookup(db, input)
  }

  function inspect(input: Intent) {
    const saved = read(input)
    if (saved.kind === 'pending') return { kind: 'replay', reservation: saved.reservation } as const
    if (saved.kind !== 'unclaimed') return saved
    const { agreement } = saved
    const runId = agreement.start.id
    const evidence = fixEvidence.safeParse(host.evidence(runId)).data
    if (!evidence) return refused
    const spentCents = host.spentCents(runId)
    const authorization = { reservedAtMs: host.nowMs(), spentCents, evidence }
    const projection = projectAtReservation(input, agreement, authorization)
    if (projection.kind !== 'eligible-for-simulated-draft') return projection
    return { kind: 'authorized', agreement, authorization } as const
  }

  function reserve(request: unknown) {
    try {
      const input = intent.safeParse(request).data
      if (!input || db.isTransaction) return refused
      const first = inspect(input)
      if (first.kind !== 'authorized') return first

      // BEGIN IMMEDIATE serializes contenders. Re-read the grant, claims, agreed
      // limits, clock, spend and evidence after acquiring the write lock.
      return transaction(db, () => {
        const current = inspect(input)
        if (current.kind !== 'authorized') return current
        const { agreement, authorization } = current
        const runId = agreement.start.id
        const effect = db.prepare(`INSERT INTO effect_intents (run_id, action, identity, state)
          VALUES (?, 'fix', ?, 'Requested')`).run(runId, input.replayKey)
        if (effect.changes !== 1) throw new Error('Missing fix intent')
        const saved = reservation(effect.lastInsertRowid, input)
        const binding = fingerprint(saved.intentId, input, agreement, authorization)
        const audit = db.prepare(`INSERT INTO audits (owner, action, key, fingerprint, response)
          VALUES ('owner', 'fix', ?, ?, ?)`).run(runId, binding, auditResponse(saved, authorization))
        if (audit.changes !== 1) throw new Error('Missing fix audit')
        const recorded = lookup(db, input)
        if (recorded.kind !== 'pending' || recorded.fingerprint !== binding) throw new Error('Inconsistent fix reservation')
        return { kind: 'reserved', reservation: saved } as const
      })
    } catch {
      // A busy or failed transaction grants nothing. Never retry a mutation.
      return { kind: 'unavailable' } as const
    }
  }

  function reconcile(request: unknown) {
    try {
      const input = intent.safeParse(request).data
      if (!input || db.isTransaction) return refused
      const first = read(input)
      if (first.kind === 'unclaimed') return refused
      if (first.kind !== 'pending') return first

      return transaction(db, () => {
        const current = read(input)
        if (current.kind === 'unclaimed') return conflict
        if (current.kind !== 'pending') return current
        if (current.fingerprint !== first.fingerprint) return conflict
        const { reservation: saved, authorization } = current
        // Recording a receipt consumes no new budget and cannot renew the grant.
        const draft = readDraft(host, saved, authorization)
        if (host.approvedRunId() !== saved.runId) return refused
        if (!draft || db.prepare('SELECT 1 FROM receipts WHERE remote_ref = ? LIMIT 1').get(draft.remoteRef)) {
          return { kind: 'pending', reservation: saved } as const
        }

        const result = acknowledgement(saved, draft)
        const changed = db.prepare(`UPDATE effect_intents SET state = 'Acknowledged'
          WHERE id = ? AND run_id = ? AND action = 'fix' AND identity = ? AND state = 'Requested'`)
          .run(saved.intentId, saved.runId, saved.replayKey)
        if (changed.changes !== 1) throw new Error('Stale fix intent')
        const inserted = db.prepare(`INSERT INTO receipts (intent_id, remote_ref, head) VALUES (?, ?, ?)`)
          .run(saved.intentId, result.remoteRef, result.head)
        if (inserted.changes !== 1) throw new Error('Missing draft receipt')
        const audit = db.prepare(`UPDATE audits SET response = ? WHERE owner = 'owner' AND action = 'fix'
          AND key = ? AND fingerprint = ? AND response = ?`)
          .run(auditResponse(result, authorization), saved.runId, current.fingerprint, auditResponse(saved, authorization))
        if (audit.changes !== 1) throw new Error('Stale fix audit')
        const recorded = lookup(db, input)
        if (recorded.kind !== 'replay' || JSON.stringify(recorded.reservation) !== JSON.stringify(result)) {
          throw new Error('Inconsistent draft acknowledgement')
        }
        return { kind: 'adopted', reservation: result } as const
      })
    } catch {
      return { kind: 'unavailable' } as const
    }
  }

  return { reserve, reconcile }
}
