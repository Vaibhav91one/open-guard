import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import type { FastifyRequest } from 'fastify'
import { z } from 'zod'
import { loopback } from './config.js'
import { currentReview, decisionReview, reviewGate, reviewRevision, type Review } from './fix-review-fixture.js'
import { transaction } from './ledger.js'
import type { Owner } from './owner.js'

export const runScope = reviewRevision.pick({ runId: true })
export const fixScope = reviewRevision.pick({ runId: true, fixId: true })
const identity = reviewRevision.extend({
  replayKey: reviewRevision.shape.runId, choice: z.enum(['approve', 'reject']),
})
export const decision = identity.extend({
  // A short single line, not a log. Persist only its exact replay binding.
  reason: z.string().min(1).max(160).regex(/^[\p{L}\p{N} .,;:'()/-]+$/u)
    .refine(text => text === text.trim() && /[\p{L}\p{N}]/u.test(text)),
})
type Identity = z.infer<typeof identity>
const refused = { kind: 'refused' } as const
const conflict = { kind: 'conflict' } as const
const unavailable = { kind: 'unavailable' } as const
const missing = { kind: 'missing' } as const
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

// A trusted request context, never fields in a proposal or an agent grant.
// No listener, routes, forwarded authority or fallback for in-process reads.
function ownerTime(owner: Owner, request: FastifyRequest, write: boolean) {
  const { localAddress, remoteAddress, localPort } = request.socket
  const { host, origin } = request.headers
  const fields = request.raw.headersDistinct
  if (request.method !== (write ? 'POST' : 'GET') || localAddress !== loopback || remoteAddress !== loopback ||
      !localPort || request.port !== localPort || host !== (localPort === 80 ? loopback : `${loopback}:${localPort}`) ||
      fields.host?.length !== 1 || fields.host[0] !== host ||
      ((write || origin !== undefined) && (origin !== `http://${host}` || fields.origin?.length !== 1 || fields.origin[0] !== origin))) throw refused
  const active = owner.current(request)
  if (!active?.unlocked || !Number.isSafeInteger(active.serverNow) || active.serverNow < 0 ||
      !(active.serverNow < active.expiresAt) || (write && (request.routeOptions.url === '/api/unlock' ||
        fields['x-csrf-token']?.length !== 1 || !owner.permitsPost(request)))) throw refused
  return active.serverNow
}

function evidence(db: DatabaseSync, review: Review, choice: Identity['choice'], time: number) {
  if (time < review.recordedAtMs) throw conflict
  if (choice === 'reject') return null
  const gate = reviewGate(db, review, time)
  if (gate.kind !== 'passed') throw conflict
  return gate
}

function matches(input: Identity, receipt: ReturnType<typeof record>['receipt']) {
  return isDeepStrictEqual(receipt, { ...input, status: 'Recorded', decidedAtMs: receipt.decidedAtMs })
}

function record(db: DatabaseSync, review: Review, input: Identity, reasonDigest: string, time: number, id: number) {
  const gate = evidence(db, review, input.choice, time)
  const receipt = { ...input, status: 'Recorded', decidedAtMs: time } as const
  const fingerprint = digest(JSON.stringify([id, receipt, reasonDigest, review.draft, gate]))
  return { receipt, fingerprint, reasonDigest }
}

// One local intent, decision and owner audit must agree. The canonical audit
// response is the local receipt; a worker or remote receipt is never valid.
function recorded(db: DatabaseSync, current: Review, key?: string) {
  const { runId } = current.revision
  const intents = db.prepare(`SELECT i.id, i.run_id, i.identity, i.state, r.intent_id AS external
    FROM effect_intents i LEFT JOIN receipts r ON r.intent_id = i.id
    WHERE i.action = 'fix-decision' AND (i.run_id = ? OR i.identity = ?) LIMIT 2`).all(runId, key ?? null)
  const intent = intents[0]
  const saved = db.prepare('SELECT * FROM fixture_decisions WHERE run_id = ?').get(runId)
  const audits = db.prepare(`SELECT owner, key, fingerprint, response FROM audits WHERE action = 'fix-decision'
    AND (key = ? OR CASE WHEN json_valid(response) THEN json_extract(response, '$.runId') = ? END) LIMIT 2`)
    .all(key ?? intent?.identity ?? null, runId)
  const audit = audits[0]
  if (!intent && !saved && !audit) return
  if (!intent || !saved || !audit || intents.length !== 1 || audits.length !== 1 ||
      intent.state !== 'Recorded' || intent.external !== null || intent.run_id !== runId ||
      saved.local_intent !== intent.id || audit.owner !== 'owner' || audit.key !== intent.identity ||
      (key !== undefined && key !== intent.identity) || typeof saved.reason_digest !== 'string' ||
      !/^[a-f0-9]{64}$/.test(saved.reason_digest)) throw conflict
  // Historical proof at the commit time, not a fresh grant or another effect.
  const review = decisionReview(db, current, reviewRevision.shape.version.parse(saved.version))
  const input = identity.parse({ ...review.revision, replayKey: intent.identity, choice: saved.choice })
  const result = record(db, review, input, saved.reason_digest, z.int().nonnegative().parse(saved.decided_at),
    z.int().positive().parse(intent.id))
  if (audit.fingerprint !== result.fingerprint || audit.response !== JSON.stringify(result.receipt)) throw conflict
  return result
}

function commit(db: DatabaseSync, review: Review, input: Identity, reasonDigest: string, time: number) {
  const { runId, version, choice, replayKey } = input
  const local = db.prepare(`INSERT INTO effect_intents (run_id, action, identity, state)
    VALUES (?, 'fix-decision', ?, 'Recorded')`).run(runId, replayKey)
  if (local.changes !== 1) throw unavailable
  const id = z.int().positive().parse(local.lastInsertRowid)
  const result = record(db, review, input, reasonDigest, time, id)
  const saved = db.prepare('INSERT INTO fixture_decisions VALUES (?, ?, ?, ?, ?, ?)')
    .run(runId, version, id, choice, reasonDigest, time)
  const audit = db.prepare(`INSERT INTO audits VALUES ('owner', 'fix-decision', ?, ?, ?)`)
    .run(replayKey, result.fingerprint, JSON.stringify(result.receipt))
  if (saved.changes !== 1 || audit.changes !== 1 || !isDeepStrictEqual(recorded(db, review, replayKey), result)) throw unavailable
  return result.receipt
}

function readSnapshot<T>(db: DatabaseSync, project: () => T) {
  db.exec('BEGIN')
  try {
    return project()
  } finally {
    db.exec('ROLLBACK')
  }
}

// Injection only. No dispatch, worker acknowledgement or merge capability.
export function createFixReview(db: DatabaseSync, owner: Owner, approvedRunId: () => string | undefined) {
  function authorize(request: FastifyRequest, runId: string, write: boolean) {
    const now = ownerTime(owner, request, write)
    if (approvedRunId() !== runId) throw refused
    return now
  }

  function read<T extends { runId: string; fixId?: string }, R>(request: FastifyRequest,
    schema: z.ZodType<T>, scope: unknown, project: (input: T, review: Review | undefined, time: number) => R) {
    try {
      const input = schema.safeParse(scope).data
      if (!input || db.isTransaction) return refused
      const time = authorize(request, input.runId, false)
      return readSnapshot(db, () => {
        const review = currentReview(db, input.runId)
        if (input.fixId && input.fixId !== review?.revision.fixId) return missing
        const view = project(input, review, time)
        if (authorize(request, input.runId, false) < time) throw refused
        return view
      })
    } catch (error) {
      return error === refused ? refused : error === conflict ? conflict : unavailable
    }
  }

  function state(review: Review, time: number) {
    const receipt = recorded(db, review)?.receipt ?? null
    const historical = receipt && receipt.version !== review.revision.version
    return { ...review.revision, gate: reviewGate(db, review, time),
      receipt: historical ? null : receipt, historicalReceipt: historical ? receipt : null }
  }

  function list(request: FastifyRequest, scope: unknown) {
    return read(request, runScope, scope, ({ runId }, review, time) => {
      const fixes = []
      if (review) {
        const { receipt, ...summary } = state(review, time)
        fixes.push({ ...summary, choice: receipt?.choice ?? null })
      }
      return { kind: 'list', runId, fixes } as const
    })
  }

  function detail(request: FastifyRequest, scope: unknown) {
    return read(request, fixScope, scope, (_, review, time) => {
      if (!review) return missing
      return { kind: 'detail', ...state(review, time), patch: review.patch } as const
    })
  }

  function receipt(request: FastifyRequest, scope: unknown) {
    return read(request, identity, scope, (input, review) => {
      if (!review) return missing
      const saved = recorded(db, review, input.replayKey)
      if (!saved) return missing
      if (!matches(input, saved.receipt)) return conflict
      return { kind: 'receipt', receipt: saved.receipt } as const
    })
  }

  function decide(request: FastifyRequest) {
    try {
      const parsed = decision.safeParse(request.body).data
      if (!parsed || db.isTransaction) return refused
      const { reason, ...input } = parsed
      const { runId, replayKey, choice, ...rest } = input
      const reasonDigest = digest(reason)
      const started = authorize(request, runId, true)
      function inspect(now: number) {
        const review = currentReview(db, runId)
        if (!review) throw conflict
        const saved = recorded(db, review, replayKey)
        if (saved) {
          if (saved.reasonDigest !== reasonDigest || !matches(input, saved.receipt)) throw conflict
          if (authorize(request, runId, true) < now) throw refused
          return { kind: 'replay', receipt: saved.receipt } as const
        }
        if (!isDeepStrictEqual(review.revision, { runId, ...rest })) throw conflict
        return { kind: 'new', review } as const
      }

      // Exact recovery needs only a read snapshot. Recheck both the decision
      // slot and the current revision under the write lock before a new intent.
      const first = readSnapshot(db, () => inspect(started))
      if (first.kind === 'replay') return first
      return transaction(db, () => {
        const now = authorize(request, runId, true)
        if (now < started) throw refused
        const current = inspect(now)
        if (current.kind === 'replay') return current
        const { review } = current
        evidence(db, review, choice, now)
        const receipt = commit(db, review, input, reasonDigest, now)
        const finished = authorize(request, runId, true)
        if (finished < now) throw refused
        // A closed gate prefix proves history, not that this is still the latest revision.
        if (!isDeepStrictEqual(currentReview(db, runId), review)) throw conflict
        evidence(db, review, choice, finished)
        return { kind: 'recorded', receipt } as const
      })
    } catch (error) {
      // Busy, stale or partial writes never dispatch or retry. No SQLite details.
      return error === refused ? refused : error === conflict ? conflict : unavailable
    }
  }

  return { list, detail, receipt, decide }
}
