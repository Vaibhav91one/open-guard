import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createFixBroker } from '../src/fix-broker.js'
import { createFixReview } from '../src/fix-review.js'
import { installReviewFixture } from '../src/fix-review-fixture.js'
import { createLedger, openLedger } from '../src/ledger.js'
import { createOwner } from '../src/owner.js'
import { target } from '../src/run-contract.js'

const refused = { kind: 'refused' }
const conflict = { kind: 'conflict' }
const unavailable = { kind: 'unavailable' }
const head = 'c'.repeat(40)
const writes = (db: DatabaseSync) => Number(db.prepare('SELECT total_changes() AS n').get()?.n)

function storage() {
  const directory = mkdtempSync(join(import.meta.dirname, '.fix-review-'))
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

function session(now: number) {
  const clock = vi.fn(() => now)
  const owner = createOwner('fixture', clock)
  const host = '127.0.0.1:4321'
  let cookie = ''
  const reply = {
    header: (_: string, value: string) => { cookie = value.split(';')[0]! },
    code: () => ({ send: vi.fn() }),
  } as unknown as FastifyReply
  function request(body?: unknown) {
    const headers = { host, origin: `http://${host}`, cookie, 'x-csrf-token': '' }
    const req = { method: body ? 'POST' : 'GET', port: 4321, routeOptions: {}, body, headers,
      socket: { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1', localPort: 4321 },
      raw: { headersDistinct: { host: [host], origin: [headers.origin], 'x-csrf-token': [''] } },
    } as unknown as FastifyRequest
    headers['x-csrf-token'] = owner.current(req)?.csrf ?? ''
    req.raw.headersDistinct['x-csrf-token'] = [headers['x-csrf-token']]
    return req
  }
  owner.read(request(), reply)
  owner.unlock(request({ secret: 'fixture' }), reply)
  return { clock, request, owner }
}

function fixture(db = new DatabaseSync(':memory:')) {
  onTestFinished(() => { if (db.isOpen) db.close() })
  const ledger = createLedger(db)
  installReviewFixture(db)
  const limits = { minutes: 1, costCents: 10, maxFixes: 1 as const }
  const start = ledger.reserve({ ...target, limits, replayKey: randomUUID() })
  if (start.kind !== 'reserved') throw new Error('Expected start')
  const run = ledger.finish(start.run, { status: 'Acknowledged', id: randomUUID() })
  const runId = run.id
  const t = Date.parse(run.createdAt)
  const subject = { runId, fork: target.fork, baseRef: target.base, baseSha: 'a'.repeat(40),
    packageName: 'widget', fromVersion: '1.0.0', toVersion: '1.0.1' }
  const patch = { ...subject, patchDigest: 'b'.repeat(64) }
  const evidence = { expected: patch, maxEvidenceAgeMs: 1000,
    advisory: { subject, observedAtMs: t, match: 'confirmed' },
    review: { patch, observedAtMs: t, scope: 'single-dependency', workflows: 'read-only', files: ['package.json', 'package-lock.json'] },
    publishProof: { source: 'synthetic', patch, observedAtMs: t, push: 'safe', draft: 'safe' } }
  const replayKey = randomUUID()
  const verified = { runId, intentId: 2, replayKey, fork: target.fork, baseRef: target.base,
    baseSha: patch.baseSha, patchDigest: patch.patchDigest, head, observedAtMs: t }
  const approved = vi.fn<() => string | undefined>(() => runId)
  const broker = createFixBroker(db, { approvedRunId: approved, evidence: () => evidence, spentCents: () => 0,
    nowMs: () => t, verifiedHead: () => verified,
    receipts: () => [{ ...verified, source: 'synthetic', remoteRef: 'fixture-1', draft: true }] })
  const proposal = { replayKey, proposal: { action: 'propose-dependency-update', patch } }
  expect(broker.reserve(proposal).kind).toBe('reserved')
  expect(broker.reconcile(proposal).kind).toBe('adopted')
  const fixId = randomUUID()
  const revision = { runId, fixId, intentId: 2, head, version: 1 }
  const analysis = { projectId: 'fixture-project-1', policyId: 'fixture-policy-1', analysisId: 'fixture-analysis-1', analyzedAtMs: t + 1 }
  const row = { fork: target.fork, head, analysis, observedAtMs: t + 2, source: 'synthetic', replacedBy: null, verdict: 'passed' }
  function pin(version = 1, rows: unknown = [row], change = {}, connection = db, sha = head, recordedAtMs = t + 5) {
    const binding = { revision: { fork: target.fork, head: sha, version }, headObservedAtMs: t,
      expected: analysis, maxEvidenceAgeMs: 1000, ...change }
    connection.prepare('INSERT INTO fixture_reviews VALUES (?, ?, 2, ?, ?, ?, ?, ?)')
      .run(runId, fixId, sha, version, recordedAtMs, JSON.stringify(binding), JSON.stringify(rows))
  }
  const { owner, request, clock } = session(t + 10)
  const identity = { ...revision, choice: 'approve', replayKey: randomUUID() }
  const input = { ...identity, reason: 'Checked the dependency.' }
  const connect = (connection: DatabaseSync) => createFixReview(connection, owner, approved)
  const service = connect(db)
  const post = (change = {}) => service.decide(request({ ...input, ...change }))
  return { db, runId, fixId, revision, identity, input, t, row, approved, clock, request, pin, connect, post, ...service }
}

it('projects only the scoped current candidate and requires a live session and loopback even for replay', () => {
  const { runId, fixId, revision, pin, approved, request, list, detail, decide, input, post, clock } = fixture()
  expect(list(request(), { runId })).toEqual({ kind: 'list', runId, fixes: [] })
  pin()
  expect(list(request(), { runId })).toEqual({ kind: 'list', runId, fixes: [
    { ...revision, gate: expect.objectContaining({ kind: 'passed' }), choice: null, historicalReceipt: null },
  ] })
  expect(detail(request(), { runId, fixId })).toMatchObject({ kind: 'detail', gate: { kind: 'passed' },
    receipt: null, historicalReceipt: null })
  expect(detail(request(), { runId, fixId: randomUUID() })).toEqual({ kind: 'missing' })
  expect(list(request(), { runId: randomUUID() })).toEqual(refused)
  for (const change of [{ host: 'localhost' }, { cookie: '' }, { origin: 'null' }, { 'x-csrf-token': '' }]) {
    const req = request(input)
    Object.assign(req.headers, change)
    expect(decide(req)).toEqual(refused)
  }
  const remote = request()
  Object.assign(remote.socket, { remoteAddress: '192.0.2.1' })
  expect(list(remote, { runId })).toEqual(refused)
  expect(post().kind).toBe('recorded')
  approved.mockReturnValueOnce(undefined)
  expect(post()).toEqual(refused)
  clock.mockReturnValue(Number.MAX_SAFE_INTEGER)
  expect(post()).toEqual(refused)
  expect(detail(request(), { runId, fixId })).toEqual(refused)
})

it('rejects mis-scoped, malformed, agent-supplied or missing decision facts without writes', () => {
  const { db, pin, post } = fixture()
  pin()
  const before = writes(db)
  for (const change of [{ reason: '' }, { reason: '   ' }, { reason: 'line\nbreak' }, { reason: 'x'.repeat(161) },
    { reason: undefined }, { choice: 'merge' }, { choice: undefined }, { replayKey: undefined }, { head: 'main' },
    { gate: 'passed' }, { owner: true }, { agent: 'approved' }, { version: 0 }, { intentId: undefined }]) {
    expect(post(change)).toEqual(refused)
  }
  for (const change of [{ fixId: randomUUID() }, { version: 2 }, { head: 'd'.repeat(40) }, { intentId: 1 }]) {
    expect(post(change)).toEqual(conflict)
    expect(post({ ...change, choice: 'reject' })).toEqual(conflict)
  }
  expect(writes(db)).toBe(before)
})

it.each(['missing', 'red', 'wrong head', 'wrong analysis', 'replaced', 'ambiguous', 'future', 'no policy', 'expired'])(
  'blocks approval with %s evidence but records an exact rejection', kind => {
    const { pin, row, clock, t, post, db } = fixture()
    const change = { 'wrong head': { head: 'd'.repeat(40) }, red: { verdict: 'red' },
      'wrong analysis': { analysis: { ...row.analysis, analysisId: 'fixture-analysis-2' } },
      replaced: { replacedBy: 'fixture-analysis-2' }, future: { observedAtMs: t + 11 } }[kind]
    pin(1, kind === 'missing' ? null : kind === 'ambiguous' ? [row, row] : [{ ...row, ...change }],
      kind === 'no policy' ? { maxEvidenceAgeMs: undefined } : {})
    if (kind === 'expired') clock.mockReturnValue(t + 1000)
    const before = writes(db)
    expect(post()).toEqual(conflict)
    expect(writes(db)).toBe(before)
    expect(post({ choice: 'reject' }).kind).toBe('recorded')
    expect(post()).toEqual(conflict)
  })

it('returns only the exact committed receipt after expiry, reopen and an unavailable recheck', () => {
  const open = storage()
  const { db, pin, post, identity, input, t, clock, request, connect } = fixture(open())
  pin()
  const receipt = { ...identity, status: 'Recorded', decidedAtMs: t + 10 }
  expect(post()).toStrictEqual({ kind: 'recorded', receipt })
  expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get()?.n).toBe(2)
  expect(JSON.stringify(db.prepare('SELECT * FROM audits').all())).not.toContain(input.reason)
  db.close()
  const other = open()
  const reader = connect(other)
  clock.mockReturnValue(t + 2000)
  expect(reader.receipt(request(), identity)).toStrictEqual({ kind: 'receipt', receipt })
  expect(reader.decide(request(input))).toStrictEqual({ kind: 'replay', receipt })
  for (const change of [{ reason: 'Changed' }, { choice: 'reject' }, { replayKey: randomUUID() }]) {
    expect(reader.decide(request({ ...input, ...change }))).toEqual(conflict)
  }
  expect(reader.receipt(request(), { ...identity, version: 2 })).toEqual(conflict)
  expect(writes(other)).toBe(0)
  pin(2, [], {}, other)
  const before = writes(other)
  expect(reader.decide(request(input))).toStrictEqual({ kind: 'replay', receipt })
  expect(reader.receipt(request(), identity)).toStrictEqual({ kind: 'receipt', receipt })
  expect(reader.decide(request({ ...input, version: 2, choice: 'reject', replayKey: randomUUID() }))).toEqual(conflict)
  expect(writes(other)).toBe(before)
})

it.each(['approve', 'reject'])('keeps the exact %s receipt separate from later same-head gates across reopen', choice => {
  const open = storage()
  const { db, runId, fixId, pin, row, revision, identity, input, post, t, clock, request, connect } = fixture(open())
  pin(1, [{ ...row, verdict: 'red' }])
  const observedAtMs = t + 3
  pin(2, [{ ...row, observedAtMs }])
  const original = { ...identity, choice, version: 2 }
  const retry = { ...input, ...original }
  const receipt = { ...original, status: 'Recorded', decidedAtMs: t + 10 }
  expect(post(retry)).toStrictEqual({ kind: 'recorded', receipt })
  const reader = connect(db)
  expect(reader.list(request(), { runId })).toMatchObject({ fixes: [{ version: 2, choice, historicalReceipt: null }] })
  expect(reader.detail(request(), { runId, fixId })).toMatchObject({ version: 2, receipt, historicalReceipt: null })

  // Even an equal-time contradiction appended with the original snapshot time
  // blocks only the latest gate, not the proof at the decision's version.
  pin(3, [{ ...row, observedAtMs, verdict: 'red' }])
  const before = writes(db)
  expect(reader.receipt(request(), original)).toStrictEqual({ kind: 'receipt', receipt })
  expect(reader.decide(request(retry))).toStrictEqual({ kind: 'replay', receipt })
  expect(reader.detail(request(), { runId, fixId })).toMatchObject({ version: 3, gate: { kind: 'blocked' },
    receipt: null, historicalReceipt: receipt })
  expect(writes(db)).toBe(before)

  // A strictly newer observation resolves the conflict for current reads only.
  const verdict = choice === 'approve' ? 'red' : 'passed'
  pin(4, [{ ...row, observedAtMs: t + 19, verdict }], {}, db, head, t + 20)
  db.close()
  clock.mockReturnValue(t + 21)
  const reopened = open()
  reopened.exec('PRAGMA query_only = ON')
  const history = connect(reopened)
  const gate = { kind: verdict, analysis: row.analysis, observedAtMs: t + 19 }
  const current = { ...revision, version: 4, gate, historicalReceipt: receipt }
  expect(history.list(request(), { runId })).toStrictEqual({ kind: 'list', runId, fixes: [{ ...current, choice: null }] })
  expect(history.detail(request(), { runId, fixId })).toMatchObject({ kind: 'detail', ...current, receipt: null })
  expect(history.receipt(request(), original)).toStrictEqual({ kind: 'receipt', receipt })
  expect(history.decide(request(retry))).toStrictEqual({ kind: 'replay', receipt })
  expect(writes(reopened)).toBe(0)
})

it('keeps historical recovery owner-scoped and refuses altered identities, reasons and competing decisions', () => {
  const open = storage()
  const { db, pin, post, identity, input, approved, request, connect, t } = fixture(open())
  pin()
  pin(2)
  const before = writes(db)
  expect(post()).toEqual(conflict)
  expect(post({ choice: 'reject' })).toEqual(conflict)
  expect(writes(db)).toBe(before)
  expect(post({ version: 2 }).kind).toBe('recorded')
  pin(3)
  db.close()

  const reopened = open()
  const reader = connect(reopened)
  const original = { ...identity, version: 2 }
  const retry = { ...input, ...original }
  const other = session(t + 20)
  expect(reader.receipt(other.request(), original)).toEqual(refused)
  expect(reader.decide(other.request(retry))).toEqual(refused)
  approved.mockReturnValueOnce(undefined).mockReturnValueOnce(randomUUID())
  expect(reader.receipt(request(), original)).toEqual(refused)
  expect(reader.decide(request(retry))).toEqual(refused)
  for (const change of [{ version: 1 }, { version: 3 }, { intentId: 1 }, { head: 'd'.repeat(40) },
    { choice: 'reject' }, { replayKey: randomUUID() }]) {
    expect(reader.receipt(request(), { ...original, ...change })).toEqual(conflict)
    expect(reader.decide(request({ ...retry, ...change }))).toEqual(conflict)
  }
  const fixId = randomUUID()
  expect(reader.receipt(request(), { ...original, fixId })).toEqual({ kind: 'missing' })
  expect(reader.decide(request({ ...retry, fixId }))).toEqual(conflict)
  for (const change of [{ replayKey: undefined }, { receiptId: randomUUID() }, { fork: 'other/fixture' }]) {
    expect(reader.receipt(request(), { ...original, ...change })).toEqual(refused)
    expect(reader.decide(request({ ...retry, ...change }))).toEqual(refused)
  }
  expect(reader.decide(request({ ...retry, reason: 'Checked another dependency.' }))).toEqual(conflict)
  expect(reader.decide(request({ ...retry, version: 3, replayKey: randomUUID() }))).toEqual(conflict)
  expect(writes(reopened)).toBe(0)
})

it('preserves ordering and same-time disagreement across versions and independent connections', () => {
  const open = storage()
  const { db, pin, row, input, t, request, connect } = fixture(open())
  pin(1, [{ ...row, verdict: 'red' }])
  db.close()
  const other = open()
  const reader = connect(other)
  for (const [version, time] of [[2, 2], [3, 1], [4, 2], [5, 3]] as const) {
    pin(version, [{ ...row, observedAtMs: t + time }], {}, other)
    expect(reader.decide(request({ ...input, version })).kind).toBe(version === 5 ? 'recorded' : 'conflict')
  }
})

it.each(['gate', 'candidate'])('locks and re-reads after a racing %s change', kind => {
  const open = storage()
  const { db, pin, approved, runId, post, row } = fixture(open())
  pin()
  const other = open()
  approved.mockImplementationOnce(() => {
    pin(2, [{ ...row, verdict: 'red' }], {}, other, kind === 'gate' ? head : 'e'.repeat(40))
    return runId
  })
  const before = writes(db)
  expect(['conflict', 'unavailable']).toContain(post().kind)
  expect(writes(db)).toBe(before)
  expect(post({ version: 2 }).kind).not.toBe('recorded')
})

it('does not use a historical pass if a recheck lands during final authorization', () => {
  const { pin, runId, approved, post, request, identity, receipt } = fixture()
  pin()
  approved.mockReturnValueOnce(runId).mockReturnValueOnce(runId).mockImplementationOnce(() => {
    pin(2, [])
    return runId
  })
  expect(post()).toEqual(conflict)
  expect(receipt(request(), identity)).toEqual({ kind: 'missing' })
})

it('rolls back if the owner grant disappears before commit, including for a rejection', () => {
  const { pin, runId, approved, post, request, identity, receipt } = fixture()
  pin()
  approved.mockReturnValueOnce(runId).mockReturnValueOnce(runId).mockReturnValueOnce(undefined)
  expect(post({ choice: 'reject' })).toEqual(refused)
  expect(receipt(request(), { ...identity, choice: 'reject' })).toEqual({ kind: 'missing' })
})

it('serializes independent contenders and permits only exact replay', () => {
  const open = storage()
  const { db, pin, approved, runId, post, input, request, connect } = fixture(open())
  pin()
  const other = open()
  const rival = connect(other)
  const competing = { ...input, choice: 'reject', replayKey: randomUUID() }
  const results: unknown[] = []
  approved.mockReturnValueOnce(runId).mockImplementationOnce(() => {
    if (db.isTransaction) results.push(rival.decide(request(competing)))
    return runId
  })
  expect(post().kind).toBe('recorded')
  expect(results).toEqual([unavailable])
  expect(rival.decide(request(competing))).toEqual(conflict)
  expect(rival.decide(request(input)).kind).toBe('replay')
  expect(writes(other)).toBe(0)
})

it.each([`BEFORE INSERT ON audits BEGIN SELECT RAISE(ABORT, 'fixture failure'); END`,
  `BEFORE INSERT ON fixture_decisions BEGIN SELECT RAISE(IGNORE); END`])('rolls back the entire local decision (#%#)', trigger => {
  const open = storage()
  const { db, pin, post } = fixture(open())
  pin()
  db.exec(`CREATE TEMP TRIGGER fail ${trigger}`)
  expect(post()).toEqual(unavailable)
  expect(db.isTransaction).toBe(false)
  db.close()
  const other = open()
  expect(other.prepare('SELECT * FROM fixture_decisions').all()).toEqual([])
  expect(other.prepare(`SELECT * FROM effect_intents WHERE action = 'fix-decision'`).all()).toEqual([])
  expect(other.prepare(`SELECT * FROM audits WHERE action = 'fix-decision'`).all()).toEqual([])
})

it.each([`DELETE FROM audits WHERE action = 'fix-decision'`,
  `UPDATE audits SET response = '{}' WHERE action = 'fix-decision'`,
  `INSERT INTO audits SELECT 'other', action, key, fingerprint, response FROM audits WHERE action = 'fix-decision'`,
  `INSERT INTO effect_intents SELECT NULL, run_id, action, 'other', state FROM effect_intents WHERE action = 'fix-decision'`,
  `UPDATE audits SET owner = 'other' WHERE action = 'fix-decision'`,
  `UPDATE fixture_decisions SET version = 2`, `UPDATE fixture_decisions SET decided_at = decided_at + 1`,
  `UPDATE fixture_decisions SET reason_digest = '${'a'.repeat(64)}'`,
  `DROP TRIGGER review_update; UPDATE fixture_reviews SET observations = json_set(observations,
    '$[0].observedAtMs', recorded_at) WHERE version = 1`,
  `UPDATE fixture_decisions SET choice = 'reject'`, `DELETE FROM receipts WHERE intent_id = 2`])(
  'holds missing, altered or ambiguous evidence without repair (#%#)', sql => {
    const { db, pin, post, receipt, request, identity } = fixture()
    pin()
    expect(post().kind).toBe('recorded')
    pin(2)
    db.exec(sql)
    const before = writes(db)
    expect(['conflict', 'unavailable']).toContain(receipt(request(), identity).kind)
    expect(['conflict', 'unavailable']).toContain(post().kind)
    expect(writes(db)).toBe(before)
  })
