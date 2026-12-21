import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createFixBroker } from '../src/fix-broker.js'
import { createLedger, openLedger } from '../src/ledger.js'
import { target } from '../src/run-contract.js'

const refused = { kind: 'refused' }
const conflict = { kind: 'conflict' }
const limits = { minutes: 1, costCents: 10, maxFixes: 1 as const }
const writes = (db: DatabaseSync) => Number(db.prepare('SELECT total_changes() AS n').get()?.n)

function storage() {
  const directory = mkdtempSync(join(import.meta.dirname, '.fix-broker-'))
  const connections: DatabaseSync[] = []
  onTestFinished(() => {
    for (const db of connections) if (db.isOpen) db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return () => {
    const db = openLedger(directory)
    connections.push(db)
    createLedger(db)
    db.exec('PRAGMA busy_timeout = 0')
    return db
  }
}

function fixture(db = new DatabaseSync(':memory:')) {
  onTestFinished(() => { if (db.isOpen) db.close() })
  const ledger = createLedger(db)
  const start = ledger.reserve({ ...target, limits, replayKey: randomUUID() })
  if (start.kind !== 'reserved') throw new Error('Expected synthetic run')
  const { id: runId, createdAt } = ledger.finish(start.run, { status: 'Acknowledged', id: randomUUID() })
  const deadline = Date.parse(createdAt) + 60_000
  const observedAtMs = deadline - 500
  const subject = {
    runId, fork: target.fork, baseRef: target.base, baseSha: 'a'.repeat(40),
    packageName: '@fixture/widget', fromVersion: '1.2.9', toVersion: '1.2.10',
  }
  const expected = { ...subject, patchDigest: 'b'.repeat(64) }
  const evidence = {
    expected, maxEvidenceAgeMs: 1000,
    advisory: { subject, observedAtMs, match: 'confirmed' },
    review: { patch: expected, observedAtMs, scope: 'single-dependency', workflows: 'read-only',
      files: ['package.json', 'package-lock.json'] },
    publishProof: { source: 'synthetic', patch: expected, observedAtMs, push: 'safe', draft: 'safe' },
  }
  const host = {
    approvedRunId: vi.fn<() => string | undefined>().mockReturnValue(runId),
    evidence: vi.fn<(id: string) => unknown>().mockReturnValue(evidence),
    spentCents: vi.fn(() => 9), nowMs: vi.fn(() => deadline - 1),
  }
  const proposal = { action: 'propose-dependency-update', patch: { ...expected } }
  const input = { replayKey: randomUUID(), proposal }
  return { db, host, runId, deadline, input, evidence, ...createFixBroker(db, host) }
}

it('binds only the locked host snapshot at the last available millisecond and cent to one intent', () => {
  const { db, host, runId, reserve, input, deadline, evidence } = fixture()
  host.nowMs.mockReturnValueOnce(deadline - 400)
  host.spentCents.mockReturnValueOnce(8)
  host.evidence.mockReturnValueOnce({ ...evidence, maxEvidenceAgeMs: 500,
    publishProof: { ...evidence.publishProof, observedAtMs: deadline - 450 } })
  const before = writes(db)
  const result = reserve(input)
  expect(host.approvedRunId).toHaveBeenCalledTimes(2)
  expect(host.evidence.mock.calls).toEqual([[runId], [runId]])
  expect(host.spentCents).toHaveBeenCalledTimes(2)
  expect(host.nowMs).toHaveBeenCalledTimes(2)
  expect(writes(db) - before).toBe(2)
  const { replayKey, proposal: { patch: { fork, baseRef, baseSha, patchDigest } } } = input
  const reservation = { intentId: 2, replayKey, runId, fork, baseRef, baseSha, patchDigest, status: 'Requested' }
  expect(result).toStrictEqual({ kind: 'reserved', reservation })
  expect(db.prepare(`SELECT * FROM effect_intents WHERE action = 'fix'`).all()).toEqual([
    { id: 2, run_id: runId, action: 'fix', identity: replayKey, state: 'Requested' },
  ])
  const authorization = { reservedAtMs: deadline - 1, spentCents: 9, evidence }
  expect(db.prepare(`SELECT * FROM audits WHERE action = 'fix'`).all()).toEqual([
    { owner: 'owner', action: 'fix', key: runId, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      response: JSON.stringify({ reservation, authorization }) },
  ])
  expect(db.prepare('SELECT * FROM fixes').all()).toEqual([])
  expect(db.prepare('SELECT intent_id FROM receipts').all()).toEqual([{ intent_id: 1 }])
})

it('authorizes even historical reads, replays only the exact intent after reopen and never reserves twice', () => {
  const open = storage()
  const { db, host, input, reserve } = fixture(open())
  const result = reserve(input)
  expect(result.kind).toBe('reserved')
  db.close()
  const reopened = open()
  const broker = createFixBroker(reopened, host)
  const before = writes(reopened)
  host.approvedRunId.mockReturnValueOnce(undefined)
  host.evidence.mockClear().mockReturnValue(undefined)
  host.nowMs.mockClear().mockReturnValue(Number.MAX_SAFE_INTEGER)
  host.spentCents.mockClear().mockReturnValue(10)
  expect(broker.reserve(input)).toStrictEqual(refused)
  const { proposal: { patch, action }, replayKey } = input
  expect(broker.reserve({ proposal: { patch, action }, replayKey })).toStrictEqual({ ...result, kind: 'replay' })
  for (const change of [{ baseSha: 'c'.repeat(40) }, { patchDigest: 'd'.repeat(64) },
    { packageName: '@fixture/other' }, { fromVersion: '1.2.8' }, { toVersion: '1.2.11' }]) {
    expect(broker.reserve({ replayKey, proposal: { action, patch: { ...patch, ...change } } })).toStrictEqual(conflict)
  }
  expect(broker.reserve({ ...input, replayKey: randomUUID() })).toStrictEqual(conflict)
  expect(broker.reserve({ ...input, approved: true })).toStrictEqual(refused)
  expect(host.evidence).not.toHaveBeenCalled()
  expect(host.nowMs).not.toHaveBeenCalled()
  expect(host.spentCents).not.toHaveBeenCalled()
  expect(writes(reopened)).toBe(before)
  const other = fixture(reopened)
  expect(other.reserve({ ...other.input, replayKey })).toStrictEqual(conflict)
  expect(other.reserve(other.input).kind).toBe('reserved')
})

it.each([true, false])('serializes two overlapping preflights on separate connections (same key: %s)', same => {
  const open = storage()
  const { db, host, input, deadline } = fixture(open())
  const second = open()
  const winner = createFixBroker(second, host)
  const competing = same ? input : { ...input, replayKey: randomUUID() }
  const results: unknown[] = []
  // Commit the second call after the first has read its zero-claim snapshot.
  const first = createFixBroker(db, { ...host, nowMs: () => {
    results.push(winner.reserve(competing))
    return deadline - 1
  } })
  const before = writes(db) + writes(second)
  const result = first.reserve(input)
  expect(results).toEqual([expect.objectContaining({ kind: 'reserved' })])
  expect(result.kind).toBe(same ? 'replay' : 'conflict')
  expect(writes(db) + writes(second) - before).toBe(2)
  expect(db.prepare(`SELECT identity FROM effect_intents WHERE action = 'fix'`).all()).toEqual([
    { identity: competing.replayKey },
  ])
})

it('holds the write lock while rechecking caps; a simultaneous writer cannot claim the same run', () => {
  const open = storage()
  const { db, host, input, deadline } = fixture(open())
  const other = open()
  const second = createFixBroker(other, host)
  const competing = { ...input, replayKey: randomUUID() }
  const results: unknown[] = []
  const first = createFixBroker(db, { ...host, nowMs: () => {
    if (db.isTransaction) results.push(second.reserve(competing))
    return deadline - 1
  } })
  const before = writes(other)
  expect(first.reserve(input).kind).toBe('reserved')
  expect(results).toEqual([{ kind: 'unavailable' }])
  expect(second.reserve(competing)).toStrictEqual(conflict)
  expect(writes(other)).toBe(before)
  expect(other.isTransaction).toBe(false)
})

it.each([
  `BEFORE INSERT ON audits WHEN NEW.action = 'fix' BEGIN SELECT RAISE(ABORT, 'private fixture detail'); END`,
  `AFTER INSERT ON audits WHEN NEW.action = 'fix' BEGIN
    UPDATE audits SET response = json_remove(response, '$.authorization.reservedAtMs') WHERE action = 'fix'; END`,
])('rolls back an interrupted or incomplete authorization with its intent on reopen (#%#)', trigger => {
  const open = storage()
  const { db, input, host, reserve } = fixture(open())
  db.exec(`CREATE TEMP TRIGGER fail ${trigger}`)
  expect(reserve(input)).toStrictEqual({ kind: 'unavailable' })
  expect(db.isTransaction).toBe(false)
  db.close()
  const reopened = open()
  expect(reopened.prepare(`SELECT * FROM effect_intents WHERE action = 'fix'`).all()).toEqual([])
  expect(reopened.prepare(`SELECT * FROM audits WHERE action = 'fix'`).all()).toEqual([])
  expect(createFixBroker(reopened, host).reserve(input).kind).toBe('reserved')
})

it.each(['time', 'cost', 'grant', 'review'])('refuses when %s changes inside the transaction', change => {
  const { db, host, deadline, input, reserve, evidence } = fixture()
  if (change === 'time') host.nowMs.mockImplementation(() => db.isTransaction ? deadline : deadline - 1)
  if (change === 'cost') host.spentCents.mockImplementation(() => db.isTransaction ? 10 : 9)
  if (change === 'grant') host.approvedRunId.mockImplementation(() => db.isTransaction ? undefined : input.proposal.patch.runId)
  if (change === 'review') host.evidence.mockImplementation(() => db.isTransaction ? null : evidence)
  const before = writes(db)
  expect(reserve(input)).toStrictEqual(refused)
  expect(host.approvedRunId).toHaveBeenCalledTimes(2)
  expect(writes(db)).toBe(before)
})

it.each([
  `UPDATE runs SET minutes = 2`, `UPDATE runs SET cost_cents = 11`,
  `UPDATE runs SET created_at = '2026-01-01T00:00:00.000Z'`,
  `INSERT INTO fixes SELECT 'fixture', id, base, 'digest', 'head', 'pending', 1 FROM runs`,
])('rechecks ledger claims and the original owner agreement after a racing write and reopen (#%#)', sql => {
  const open = storage()
  const { db, host, input, deadline, reserve } = fixture(open())
  const other = open()
  host.nowMs.mockImplementationOnce(() => {
    other.exec(sql)
    return deadline - 1
  })
  const before = writes(db)
  expect(reserve(input)).toStrictEqual(refused)
  expect(writes(db)).toBe(before)
  db.close()
  other.close()
  const reopened = open()
  expect(createFixBroker(reopened, host).reserve(input)).toStrictEqual(refused)
  expect(writes(reopened)).toBe(0)
})

it('rejects self-asserted facts, invalid identity, broadened scope and forbidden actions without writes', () => {
  const { db, host, reserve, input, evidence } = fixture()
  const { proposal, replayKey } = input
  const before = writes(db)
  for (const request of [null, {}, { ...input, replayKey: 'arbitrary text' }, { ...input, limits },
    { ...input, evidence }, { ...input, owner: true }, { ...input, spentCents: 0 },
    { ...input, reservedAtMs: 0 }, { ...input, authorization: { evidence } },
    { replayKey, proposal: { ...proposal, publishProof: evidence.publishProof } },
    { replayKey, proposal: { ...proposal, action: 'create-draft' } },
    { replayKey, proposal: { ...proposal, patch: { ...proposal.patch, fork: 'other/fixture' } } },
    { replayKey, proposal: { ...proposal, patch: { ...proposal.patch, command: 'private fixture detail' } } }]) {
    expect(reserve(request)).toStrictEqual(refused)
  }
  expect(host.approvedRunId).not.toHaveBeenCalled()
  host.approvedRunId.mockReturnValueOnce(randomUUID())
  expect(reserve(input)).toStrictEqual(refused)
  expect(host.evidence).not.toHaveBeenCalled()
  for (const change of [{ run: { limits } }, { review: { ...evidence.review, workflows: 'edit' } },
    { advisory: { ...evidence.advisory, match: 'unknown' } }, { expected: { ...evidence.expected, baseSha: 'd'.repeat(40) } }]) {
    host.evidence.mockReturnValueOnce({ ...evidence, ...change })
    expect(reserve(input)).toStrictEqual(refused)
  }
  host.evidence.mockReturnValueOnce({ ...evidence, publishProof: null })
  expect(reserve(input)).toStrictEqual({ kind: 'local-patch-only', patch: proposal.patch })
  expect(writes(db)).toBe(before)
})

it.each([`DELETE FROM audits WHERE action = 'fix'`, `DELETE FROM effect_intents WHERE action = 'fix'`,
  `UPDATE audits SET response = 'private fixture detail' WHERE action = 'fix'`])('holds incomplete reservation evidence (#%#)', sql => {
  const { db, reserve, input } = fixture()
  expect(reserve(input).kind).toBe('reserved')
  db.exec(sql)
  const before = writes(db)
  for (const replayKey of [input.replayKey, randomUUID()]) {
    expect(['conflict', 'refused']).toContain(reserve({ ...input, replayKey }).kind)
  }
  expect(writes(db)).toBe(before)
})

function stranded(connection?: DatabaseSync) {
  const f = fixture(connection)
  const { db, input, deadline } = f
  f.host.nowMs.mockReturnValueOnce(deadline - 475).mockReturnValue(deadline - 400)
  const claim = f.reserve(input)
  if (claim.kind !== 'reserved') throw new Error('Expected synthetic reservation')
  const { intentId, replayKey, runId, fork, baseRef, baseSha, patchDigest } = claim.reservation
  const verified = { intentId, replayKey, runId, fork, baseRef, baseSha, patchDigest,
    head: 'c'.repeat(40), observedAtMs: deadline - 300 }
  const draft = { ...verified, observedAtMs: deadline - 200, source: 'synthetic', remoteRef: 'fixture-17', draft: true }
  const host = {
    ...f.host, nowMs: vi.fn(() => deadline - 1),
    verifiedHead: vi.fn<(id: number) => unknown>().mockReturnValue(verified),
    receipts: vi.fn<(id: number) => unknown>().mockReturnValue([draft]),
  }
  const pending = { kind: 'pending', reservation: claim.reservation }
  return { ...f, ...createFixBroker(db, host), host, verified, draft, pending }
}

it('holds a lost acknowledgement on reopen, adopts once and replays the exact committed draft read-only', () => {
  const open = storage()
  const { db, host, input, pending, draft, deadline, evidence } = stranded(open())
  const { intentId, runId, remoteRef, head } = draft
  const audit = db.prepare(`SELECT * FROM audits WHERE action = 'fix'`).get()
  db.close()

  const reopened = open()
  const broker = createFixBroker(reopened, host)
  host.receipts.mockReturnValueOnce([])
  expect(broker.reconcile(input)).toStrictEqual(pending)
  expect(broker.reserve(input)).toStrictEqual({ ...pending, kind: 'replay' })
  expect(broker.reserve({ ...input, replayKey: randomUUID() })).toStrictEqual(conflict)
  expect(writes(reopened)).toBe(0)

  const reservation = { ...pending.reservation, status: 'Acknowledged', source: 'synthetic', remoteRef, head, draft: true }
  expect(broker.reconcile(input)).toStrictEqual({ kind: 'adopted', reservation })
  expect(host.receipts.mock.calls).toEqual([[intentId], [intentId]])
  expect(host.verifiedHead.mock.calls).toEqual([[intentId], [intentId]])
  expect(writes(reopened)).toBe(3)
  expect(reopened.prepare(`SELECT * FROM effect_intents WHERE action = 'fix'`).all()).toEqual([
    { id: intentId, run_id: runId, action: 'fix', identity: input.replayKey, state: 'Acknowledged' },
  ])
  expect(reopened.prepare('SELECT * FROM receipts WHERE intent_id = ?').all(intentId)).toEqual([
    { intent_id: intentId, remote_ref: remoteRef, head, omega_ack: null },
  ])
  const authorization = { reservedAtMs: deadline - 400, spentCents: 9, evidence }
  expect(reopened.prepare(`SELECT * FROM audits WHERE action = 'fix'`).all()).toEqual([
    { ...audit, response: JSON.stringify({ reservation, authorization }) },
  ])
  expect(reopened.prepare('SELECT * FROM fixes').all()).toEqual([])
  reopened.close()

  const history = open()
  history.exec('PRAGMA query_only = ON')
  const reader = createFixBroker(history, host)
  host.verifiedHead.mockClear().mockReturnValue(undefined)
  host.receipts.mockClear().mockReturnValue([{ ...draft, head: 'e'.repeat(40) }])
  host.evidence.mockClear().mockReturnValue(undefined)
  host.nowMs.mockClear().mockReturnValue(Number.MAX_SAFE_INTEGER)
  host.approvedRunId.mockReturnValueOnce(undefined).mockReturnValueOnce(randomUUID())
  expect(reader.reconcile(input)).toStrictEqual(refused)
  expect(reader.reserve(input)).toStrictEqual(refused)
  const replay = { kind: 'replay', reservation }
  expect(reader.reconcile(input)).toStrictEqual(replay)
  expect(reader.reserve(input)).toStrictEqual(replay)
  const { proposal } = input
  const changed = { ...proposal, patch: { ...proposal.patch, toVersion: '1.2.11' } }
  expect(reader.reconcile({ ...input, proposal: changed })).toStrictEqual(conflict)
  expect(reader.reconcile({ ...input, replayKey: randomUUID() })).toStrictEqual(conflict)
  expect(host.verifiedHead).not.toHaveBeenCalled()
  expect(host.receipts).not.toHaveBeenCalled()
  expect(host.evidence).not.toHaveBeenCalled()
  expect(host.nowMs).not.toHaveBeenCalled()
  expect(writes(history)).toBe(0)
})

it('holds fresh observations before the locked reservation, out of order or beyond evaluation on reopen', () => {
  const open = storage()
  const { db, host, input, pending, deadline, verified, draft } = stranded(open())
  db.close()
  const reopened = open()
  const broker = createFixBroker(reopened, host)
  // Proof -500, preflight -475, locked reservation -400, evaluation -1.
  for (const [headAt, receiptAt] of [[-450, -420], [-401, -200], [-200, -201], [-200, 0], [0, 0]] as const) {
    host.verifiedHead.mockReturnValue({ ...verified, observedAtMs: deadline + headAt })
    host.receipts.mockReturnValue([{ ...draft, observedAtMs: deadline + receiptAt }])
    expect(broker.reconcile(input)).toStrictEqual(pending)
  }
  expect(broker.reserve(input)).toStrictEqual({ ...pending, kind: 'replay' })
  expect(writes(reopened)).toBe(0)
})

it('allows both independent observations exactly at reservation and evaluation', () => {
  const { host, input, deadline, verified, draft, reconcile } = stranded()
  const observedAtMs = deadline - 400
  host.verifiedHead.mockReturnValue({ ...verified, observedAtMs })
  host.receipts.mockReturnValue([{ ...draft, observedAtMs }])
  host.nowMs.mockReturnValue(observedAtMs)
  expect(reconcile(input).kind).toBe('adopted')
})

it('holds an expired head even with a fresh receipt, and an expired pair, using the original window', () => {
  const { db, host, input, pending, deadline, reconcile } = stranded()
  const before = writes(db)
  // Head -300 and receipt -200; the original exclusive window is 1000 ms.
  host.nowMs.mockReturnValueOnce(deadline + 700).mockReturnValueOnce(deadline + 800)
  expect(reconcile(input)).toStrictEqual(pending)
  expect(reconcile(input)).toStrictEqual(pending)
  expect(writes(db)).toBe(before)
})

it('records one exact receipt after reopen past both caps and proof expiry, without authorizing another effect', () => {
  const open = storage()
  const { db, host, input, pending, deadline, draft } = stranded(open())
  const other = fixture(db)
  db.close()
  const reopened = open()
  const broker = createFixBroker(reopened, host)
  // Proof age 1100, head age 900, receipt age 800. Only the latter two must be fresh.
  host.nowMs.mockReturnValue(deadline + 600)
  host.spentCents.mockClear().mockReturnValue(limits.costCents)
  host.evidence.mockClear().mockReturnValue(undefined)
  host.approvedRunId.mockReturnValueOnce(undefined)
  expect(broker.reconcile(input)).toStrictEqual(refused)
  expect(broker.reconcile({ ...input, replayKey: randomUUID() })).toStrictEqual(conflict)
  expect(broker.reserve(input)).toStrictEqual({ ...pending, kind: 'replay' })
  expect(writes(reopened)).toBe(0)

  const reservation = { ...pending.reservation, status: 'Acknowledged', source: 'synthetic',
    remoteRef: draft.remoteRef, head: draft.head, draft: true }
  expect(broker.reconcile(input)).toStrictEqual({ kind: 'adopted', reservation })
  expect(broker.reconcile(input)).toStrictEqual({ kind: 'replay', reservation })
  expect(broker.reserve(input)).toStrictEqual({ kind: 'replay', reservation })
  expect(host.evidence).not.toHaveBeenCalled()
  expect(host.spentCents).not.toHaveBeenCalled()
  expect(host.nowMs).toHaveBeenCalledTimes(1)
  expect(host.receipts.mock.calls).toEqual([[draft.intentId]])
  expect(host.verifiedHead.mock.calls).toEqual([[draft.intentId]])

  // A genuinely unclaimed run, not a conflict with the already consumed fix slot.
  const fresh = createFixBroker(reopened, other.host)
  other.host.nowMs.mockReturnValueOnce(other.deadline)
  expect(fresh.reserve(other.input)).toStrictEqual(refused)
  other.host.spentCents.mockReturnValueOnce(limits.costCents)
  expect(fresh.reserve(other.input)).toStrictEqual(refused)
  expect(other.host.spentCents).toHaveBeenCalledTimes(2)
  expect(writes(reopened)).toBe(3)
  expect(reopened.prepare(`SELECT id, state FROM effect_intents WHERE action = 'fix'`).all()).toEqual([
    { id: draft.intentId, state: 'Acknowledged' },
  ])
  expect(reopened.prepare('SELECT * FROM fixes').all()).toEqual([])
  expect(reopened.prepare('SELECT * FROM decisions').all()).toEqual([])
})

it('never selects among multiple observations or accepts a malformed, stale or mismatched receipt', () => {
  const { db, host, input, pending, reconcile, reserve, draft, deadline } = stranded()
  const before = writes(db)
  const changes = [
    { intentId: 1 }, { replayKey: randomUUID() }, { runId: randomUUID() }, { fork: 'other/fixture' },
    { baseRef: 'other/main' }, { baseSha: 'b'.repeat(40) }, { patchDigest: 'd'.repeat(64) },
    { head: 'e'.repeat(40) }, { head: draft.baseSha }, { head: undefined }, { draft: false }, { draft: 'true' },
    { draft: undefined }, { source: 'other' }, { remoteRef: 'fixture-' + '1'.repeat(10) }, { remoteRef: '../other' },
    { observedAtMs: deadline - 301 }, { observedAtMs: deadline }, { observedAtMs: 0 }, { observedAtMs: NaN },
    { state: 'published' }, { message: 'private fixture detail' },
  ]
  for (const candidates of [undefined, null, draft, [], [null], [draft, draft], [draft, { ...draft, draft: false }],
    [{ ...draft, remoteRef: 'fixture-18' }, draft], Array(10_000).fill(draft), ...changes.map(c => [{ ...draft, ...c }])]) {
    host.receipts.mockReturnValueOnce(candidates)
    expect(reconcile(input)).toStrictEqual(pending)
  }
  expect(reserve(input)).toStrictEqual({ ...pending, kind: 'replay' })
  expect(writes(db)).toBe(before)
})

it('requires an independent exact head and a valid evaluation clock even when a single receipt agrees', () => {
  const { db, host, input, pending, reconcile, verified, draft, deadline } = stranded()
  const before = writes(db)
  for (const change of [{ head: '0'.repeat(40) }, { head: 'C'.repeat(40) }, { head: 'c'.repeat(39) },
    { head: draft.baseSha }, { observedAtMs: deadline - 1000 }, { observedAtMs: deadline + 1 }]) {
    host.verifiedHead.mockReturnValue({ ...verified, ...change })
    host.receipts.mockReturnValue([{ ...draft, ...change }])
    expect(reconcile(input)).toStrictEqual(pending)
  }
  host.verifiedHead.mockReturnValue(verified)
  host.receipts.mockReturnValue([draft])
  for (const fact of [undefined, draft, { ...verified, intentId: 1 }, { ...verified, runId: randomUUID() },
    { ...verified, head: 'd'.repeat(40) }, { ...verified, patchDigest: 'a'.repeat(64) }]) {
    host.verifiedHead.mockReturnValueOnce(fact)
    expect(reconcile(input)).toStrictEqual(pending)
  }
  for (const nowMs of [NaN, Infinity, -1, deadline - 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    host.nowMs.mockReturnValueOnce(nowMs)
    expect(reconcile(input)).toStrictEqual(pending)
  }
  expect(writes(db)).toBe(before)
})

it('never creates an intent, reads unapproved evidence, or accepts caller-supplied reconciliation facts', () => {
  const empty = fixture()
  const unclaimed = writes(empty.db)
  expect(empty.reconcile(empty.input)).toStrictEqual(refused)
  expect(writes(empty.db)).toBe(unclaimed)
  const { db, host, input, reconcile, draft, verified, runId } = stranded()
  const before = writes(db)
  for (const extra of [{ approved: true }, { verifiedHead: verified }, { receipts: [draft] }, { head: draft.head }]) {
    expect(reconcile({ ...input, ...extra })).toStrictEqual(refused)
  }
  host.approvedRunId.mockReturnValueOnce(undefined).mockReturnValueOnce(randomUUID())
  expect(reconcile(input)).toStrictEqual(refused)
  expect(reconcile(input)).toStrictEqual(refused)
  host.approvedRunId.mockImplementationOnce(() => runId).mockReturnValueOnce(undefined)
  expect(reconcile(input)).toStrictEqual(refused)
  expect(reconcile({ ...input, replayKey: randomUUID() })).toStrictEqual(conflict)
  db.exec('BEGIN IMMEDIATE')
  expect(reconcile(input)).toStrictEqual(refused)
  db.exec('ROLLBACK')
  expect(host.verifiedHead).not.toHaveBeenCalled()
  expect(host.receipts).not.toHaveBeenCalled()
  host.receipts.mockImplementationOnce(() => {
    host.approvedRunId.mockReturnValue(undefined)
    return [draft]
  })
  expect(reconcile(input)).toStrictEqual(refused)
  expect(writes(db)).toBe(before)
})

it('never reconstructs a legacy, incomplete or altered authorization from current host facts', () => {
  const { db, host, input, pending, reserve, reconcile, deadline, evidence } = stranded()
  const { reservation } = pending
  const authorization = { reservedAtMs: deadline - 400, spentCents: 9, evidence }
  const update = db.prepare(`UPDATE audits SET response = ? WHERE action = 'fix'`)
  host.evidence.mockClear()
  for (const response of [JSON.stringify(reservation), JSON.stringify({ reservation }), 'x'.repeat(4097),
    ...[
      { reservedAtMs: undefined }, { evidence: { ...evidence, publishProof: null } },
      // These edits could still satisfy the policy, but are not the locked snapshot.
      { reservedAtMs: deadline - 450 }, { spentCents: 8 }, { evidence: { ...evidence, maxEvidenceAgeMs: 2000 } },
      { evidence: { ...evidence, publishProof: { ...evidence.publishProof, observedAtMs: deadline - 450 } } },
      { evidence: { ...evidence, expected: { ...evidence.expected, toVersion: '1.2.11' } } },
    ].map(change => JSON.stringify({ reservation, authorization: { ...authorization, ...change } })),
  ]) {
    update.run(response)
    const before = writes(db)
    expect(reconcile(input)).toStrictEqual(conflict)
    expect(reserve(input)).toStrictEqual(conflict)
    expect(writes(db)).toBe(before)
  }
  expect(host.evidence).not.toHaveBeenCalled()
  expect(host.verifiedHead).not.toHaveBeenCalled()
  expect(host.receipts).not.toHaveBeenCalled()
})

it.each([
  `DELETE FROM audits WHERE action = 'fix'`, `UPDATE audits SET owner = 'other' WHERE action = 'fix'`,
  `UPDATE audits SET fingerprint = 'other' WHERE action = 'fix'`,
  `UPDATE audits SET response = response || ' ' WHERE action = 'fix'`,
  `UPDATE effect_intents SET state = 'Acknowledged' WHERE action = 'fix'`,
  `INSERT INTO effect_intents SELECT NULL, run_id, 'fix', 'other', 'Requested' FROM effect_intents WHERE action = 'fix'`,
  `INSERT INTO receipts SELECT id, 'fixture-17', '${'c'.repeat(40)}', NULL FROM effect_intents WHERE action = 'fix'`,
  `INSERT INTO fixes SELECT 'fixture', id, base, 'digest', 'head', 'pending', 1 FROM runs`,
  `UPDATE runs SET minutes = 2`, `DELETE FROM receipts WHERE intent_id = 1`,
])('does not reconcile an inconsistent persisted reservation (#%#)', sql => {
  const { db, host, input, reconcile } = stranded()
  db.exec(sql)
  const before = writes(db)
  expect(['conflict', 'refused']).toContain(reconcile(input).kind)
  expect(host.receipts).not.toHaveBeenCalled()
  expect(writes(db)).toBe(before)
})

it.each([
  `DELETE FROM receipts WHERE intent_id = 2`, `UPDATE receipts SET omega_ack = 'other' WHERE intent_id = 2`,
  `UPDATE receipts SET head = '${'d'.repeat(40)}' WHERE intent_id = 2`,
  `UPDATE receipts SET remote_ref = 'fixture-18' WHERE intent_id = 2`,
  `UPDATE audits SET response = json_set(response, '$.reservation.draft', 0) WHERE action = 'fix'`,
  `UPDATE audits SET response = json_remove(response, '$.authorization') WHERE action = 'fix'`,
  `UPDATE effect_intents SET state = 'Requested' WHERE action = 'fix'`,
])('never replays or repairs inconsistent committed evidence (#%#)', sql => {
  const { db, host, input, reconcile, reserve } = stranded()
  expect(reconcile(input).kind).toBe('adopted')
  db.exec(sql)
  const before = writes(db)
  expect(reconcile(input)).toStrictEqual(conflict)
  expect(reserve(input)).toStrictEqual(conflict)
  expect(host.receipts).toHaveBeenCalledTimes(1)
  expect(writes(db)).toBe(before)
})

it('holds another reservation observing the same synthetic draft reference', () => {
  const first = stranded()
  const second = stranded(first.db)
  expect(first.reconcile(first.input).kind).toBe('adopted')
  const before = writes(first.db)
  expect(second.reconcile(second.input)).toStrictEqual(second.pending)
  expect(writes(first.db)).toBe(before)
})

it.each([
  `BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'private fixture detail'); END`,
  `BEFORE UPDATE ON audits BEGIN SELECT RAISE(IGNORE); END`,
  `AFTER UPDATE ON audits BEGIN UPDATE receipts SET head = 'other' WHERE intent_id = 2; END`,
  `AFTER UPDATE ON audits BEGIN UPDATE audits SET response = json_remove(response, '$.authorization.evidence.publishProof')
    WHERE action = 'fix'; END`,
])('rolls back a failed adoption, leaving only the original reservation on reopen (#%#)', trigger => {
  const open = storage()
  const { db, input, pending, host, reconcile } = stranded(open())
  db.exec(`CREATE TEMP TRIGGER fail ${trigger}`)
  expect(reconcile(input)).toStrictEqual({ kind: 'unavailable' })
  expect(db.isTransaction).toBe(false)
  db.close()
  const reopened = open()
  const reader = createFixBroker(reopened, host)
  expect(reader.reserve(input)).toStrictEqual({ ...pending, kind: 'replay' })
  expect(reopened.prepare('SELECT intent_id FROM receipts').all()).toEqual([{ intent_id: 1 }])
  host.receipts.mockImplementationOnce(() => { throw new Error('private fixture detail') })
  expect(reader.reconcile(input)).toStrictEqual({ kind: 'unavailable' })
  expect(host.receipts).toHaveBeenCalledTimes(2)
  expect(writes(reopened)).toBe(0)
})

it('serializes competing readers without a second adoption or receipt read', () => {
  const open = storage()
  const { db, host, input, reconcile, draft } = stranded(open())
  const other = open()
  const competing = createFixBroker(other, host)
  const results: unknown[] = []
  host.receipts.mockImplementationOnce(() => {
    results.push(competing.reconcile(input))
    return [draft]
  })
  const before = writes(db)
  const result = reconcile(input)
  expect(result.kind).toBe('adopted')
  expect(results).toEqual([{ kind: 'unavailable' }])
  expect(competing.reconcile(input)).toStrictEqual({ ...result, kind: 'replay' })
  expect(host.receipts).toHaveBeenCalledTimes(1)
  expect(writes(db) - before).toBe(3)
  expect(writes(other)).toBe(0)
})
