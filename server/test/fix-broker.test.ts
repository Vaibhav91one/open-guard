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

it('reserves at the last available millisecond and cent, writing just one intent and bounded owner result', () => {
  const { db, host, runId, reserve, input } = fixture()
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
  expect(db.prepare(`SELECT * FROM audits WHERE action = 'fix'`).all()).toEqual([
    { owner: 'owner', action: 'fix', key: runId, fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
      response: JSON.stringify(reservation) },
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

it('rolls back an interrupted audit and leaves neither a claim nor a replay after reopen', () => {
  const open = storage()
  const { db, input, host, reserve } = fixture(open())
  db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON audits WHEN NEW.action = 'fix'
    BEGIN SELECT RAISE(ABORT, 'private fixture detail'); END`)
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
