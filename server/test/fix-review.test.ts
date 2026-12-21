import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildFixReviewServer, buildServer } from '../src/app.js'
import { createFixBroker } from '../src/fix-broker.js'
import { createFixReview } from '../src/fix-review.js'
import { installReviewFixture } from '../src/fix-review-fixture.js'
import { createLedger, openLedger } from '../src/ledger.js'
import { createOwner } from '../src/owner.js'
import { target } from '../src/run-contract.js'
import { buildSite } from '../src/site.js'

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

function seedReview(db = new DatabaseSync(':memory:')) {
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
  const identity = { ...revision, choice: 'approve', replayKey: randomUUID() }
  const input = { ...identity, reason: 'Checked the dependency.' }
  return { db, runId, fixId, revision, identity, input, t, row, approved, pin, patch }
}

function fixture(connection?: DatabaseSync) {
  const seed = seedReview(connection)
  const { owner, request, clock } = session(seed.t + 10)
  const connect = (db: DatabaseSync) => createFixReview(db, owner, seed.approved)
  const service = connect(seed.db)
  const post = (change = {}) => service.decide(request({ ...seed.input, ...change }))
  return { ...seed, clock, request, connect, post, ...service }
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

// Exercise the real loopback socket, distinct headers and owner cookie rotation.
async function reviewApi(mode: 'fixture' | 'server' | 'site' = 'fixture') {
  const seed = seedReview()
  const { db, approved, runId, fixId, identity } = seed
  const clock = vi.fn(() => seed.t + 10)
  const owner = createOwner('fixture', clock)
  const app = mode === 'fixture' ? buildFixReviewServer(owner, { db, approvedRunId: approved }) :
    mode === 'site' ? buildSite(owner, db) : buildServer(owner, db)
  onTestFinished(async () => { await app.close() })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const sessionUrl = `${origin}/api/session`
  const challenge = await fetch(sessionUrl)
  const unlock = await fetch(`${origin}/api/unlock`, {
    method: 'POST', body: JSON.stringify({ secret: 'fixture' }), headers: {
      origin, 'content-type': 'application/json', cookie: challenge.headers.get('set-cookie')!.split(';')[0]!,
      'x-csrf-token': (await challenge.json()).csrf,
    },
  })
  expect(unlock.status).toBe(204)
  const cookie = unlock.headers.get('set-cookie')!.split(';')[0]!
  const session = await fetch(sessionUrl, { headers: { cookie } })
  const auth = { cookie, origin, 'x-csrf-token': (await session.json()).csrf as string }
  const list = `/api/runs/${runId}/fixes`
  const detail = `${list}/${fixId}`
  const decision = `${detail}/decision`
  const receipt = `${detail}/receipt?intentId=2&version=1&head=${head}&choice=approve&replayKey=${identity.replayKey}`
  async function check(path: string, status: number, init: RequestInit) {
    const response = await fetch(origin + path, init)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.status, path).toBe(status)
    return response.json()
  }
  const get = (path: string, status = 200, headers: HeadersInit = { cookie }) => check(path, status, { headers })
  const post = (payload: object, status = 200, headers: Record<string, string> = auth, path = decision) =>
    check(path, status, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(payload) })
  return { ...seed, clock, auth, list, detail, decision, receipt, get, post }
}

it.each(['server', 'site'] as const)('leaves fix routes absent on the ordinary %s even with a seeded ledger', async mode => {
  const { db, pin, list, detail, receipt, get, post, input } = await reviewApi(mode)
  pin()
  const before = writes(db)
  for (const path of [list, detail, receipt]) expect(await get(path, 404)).toEqual({ error: 'Not found' })
  expect(await post(input, 404)).toEqual({ error: 'Not found' })
  expect(writes(db)).toBe(before)
})

it('serves only the owner’s granted run and exact fix, with bounded no-store projections', async () => {
  const { db, pin, runId, list, detail, receipt, get, revision, row, patch, auth, fixId } = await reviewApi()
  expect(await get(list)).toEqual({ kind: 'list', runId, fixes: [] })
  await get(detail, 404)
  pin()
  const before = writes(db)
  const other = randomUUID()
  for (const path of [list, detail, receipt]) {
    await get(path, 401, {})
    await get(path, 403, { cookie: auth.cookie, origin: 'null' })
    await get(path.replace(runId, other), 403)
    await get(path.replace(runId, 'invalid'), 422)
  }
  for (const path of [list, detail]) await get(`${path}?path=other`, 422)
  await get(detail.replace(fixId, other), 404)
  await get(receipt, 404)
  const current = { ...revision, gate: { kind: 'passed', analysis: row.analysis, observedAtMs: row.observedAtMs }, historicalReceipt: null }
  expect(await get(list)).toStrictEqual({ kind: 'list', runId, fixes: [{ ...current, choice: null }] })
  expect(await get(detail)).toStrictEqual({ kind: 'detail', ...current, patch, receipt: null })
  expect(writes(db)).toBe(before)
})

it('fails closed without installing or repairing missing fixture data', async () => {
  const { db, pin, get, post, list, detail, receipt, input } = await reviewApi()
  pin()
  db.exec('DROP TABLE fixture_decisions')
  const before = writes(db)
  const error = { error: 'Fix review unavailable' }
  for (const path of [list, detail, receipt]) expect(await get(path, 503)).toEqual(error)
  expect(await post(input, 503)).toEqual(error)
  expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'fixture_decisions'").get()).toBeUndefined()
  expect(writes(db)).toBe(before)
})

it('requires the session, Origin, CSRF and a reasoned exact request bound to the route before writing', async () => {
  const { db, pin, post, auth, decision, input, runId, fixId, detail } = await reviewApi()
  pin()
  const before = writes(db)
  const { cookie, origin, 'x-csrf-token': csrf } = auth
  const denied: Record<string, string>[] = [{ origin, 'x-csrf-token': csrf }, { cookie, 'x-csrf-token': csrf },
    { cookie, origin }, { ...auth, origin: 'null' }, { ...auth, 'x-csrf-token': 'wrong' }]
  for (const headers of denied) await post(input, 403, headers)
  for (const change of [{ reason: undefined }, { reason: ' ' }, { reason: 'first\nsecond' }, { gate: 'passed' },
    { choice: 'publish' }, { intentId: '2' }, { version: undefined }, { replayKey: undefined }, { runId: undefined }]) {
    await post({ ...input, ...change }, 422)
  }
  await post({ ...input, reason: 'x'.repeat(1024) }, 413)
  await post(input, 422, auth, `${decision}?extra=1`)
  await post(input, 404, auth, `${detail}/gate`)
  const other = randomUUID()
  await post(input, 409, auth, decision.replace(fixId, other))
  await post(input, 409, auth, decision.replace(runId, other))
  await post({ ...input, runId: other }, 403, auth, decision.replace(runId, other))
  expect(writes(db)).toBe(before)
})

it.each(['missing', 'expired'])('blocks approval but records a reasoned rejection with a %s gate', async gate => {
  const { db, pin, input, identity, t, clock, post, get, detail, receipt } = await reviewApi()
  const decidedAtMs = gate === 'expired' ? t + 1000 : t + 10
  clock.mockReturnValue(decidedAtMs)
  if (gate === 'missing') pin(1, null)
  else pin()
  const before = writes(db)
  expect(await get(detail)).toMatchObject({ gate: { kind: 'blocked' } })
  await post(input, 409)
  await post({ ...input, choice: 'reject', reason: '' }, 422)
  expect(writes(db)).toBe(before)
  const rejected = { ...identity, choice: 'reject', status: 'Recorded', decidedAtMs }
  expect(await post({ ...input, choice: 'reject' })).toStrictEqual(rejected)
  expect(await get(receipt.replace('approve', 'reject'))).toStrictEqual(rejected)
  await post(input, 409)
})

it('approves only the current exact revision with fresh passing evidence', async () => {
  const { db, pin, row, t, input, identity, get, detail, post } = await reviewApi()
  pin(1, [{ ...row, verdict: 'red' }])
  await post(input, 409)
  pin(2, [{ ...row, observedAtMs: t + 3 }])
  const before = writes(db)
  const current = { ...input, version: 2 }
  for (const change of [{ version: 1 }, { intentId: 1 }, { head: 'd'.repeat(40) }]) {
    await post({ ...current, ...change }, 409)
    await post({ ...current, ...change, choice: 'reject' }, 409)
  }
  expect(writes(db)).toBe(before)
  const receipt = { ...identity, version: 2, status: 'Recorded', decidedAtMs: t + 10 }
  expect(await post(current)).toStrictEqual(receipt)
  expect(await get(detail)).toMatchObject({ version: 2, receipt, historicalReceipt: null })
  expect(db.prepare('SELECT COUNT(*) AS n FROM receipts').get()?.n).toBe(2)
})

it('keeps a historical rejection final even after the current gate passes on a writable ledger', async () => {
  const { db, pin, input, identity, t, get, detail, post } = await reviewApi()
  pin(1, null)
  const rejected = { ...identity, choice: 'reject', status: 'Recorded', decidedAtMs: t + 10 }
  expect(await post({ ...input, choice: 'reject' })).toStrictEqual(rejected)
  pin(2)
  const before = writes(db)
  expect(await get(detail)).toMatchObject({ version: 2, gate: { kind: 'passed' }, receipt: null, historicalReceipt: rejected })
  await post({ ...input, version: 2, replayKey: randomUUID() }, 409)
  expect(await post({ ...input, choice: 'reject' })).toStrictEqual(rejected)
  expect(writes(db)).toBe(before)
})

it('recovers the exact authenticated receipt after refresh without reopening the decision slot or writing', async () => {
  const { db, pin, input, identity, t, clock, post, get, list, detail, receipt, auth, approved } = await reviewApi()
  pin()
  const saved = { ...identity, status: 'Recorded', decidedAtMs: t + 10 }
  expect(await post(input)).toStrictEqual(saved)
  pin(2, [])
  clock.mockReturnValue(t + 2000)
  db.exec('PRAGMA query_only = ON')
  const before = writes(db)
  const current = { version: 2, gate: { kind: 'blocked' }, historicalReceipt: saved }
  expect(await get(detail)).toMatchObject({ ...current, receipt: null })
  expect(await get(list)).toMatchObject({ fixes: [{ ...current, choice: null }] })
  for (const path of [`${detail}/receipt`, `${receipt}&reason=other`, `${receipt}&version=1`,
    receipt.replace('version=1', 'version=01'), receipt.replace('intentId=2', 'intentId=2e0')]) await get(path, 422)
  for (const [key, value] of [['choice', 'reject'], ['version', 2], ['intentId', 1],
    ['head', 'd'.repeat(40)], ['replayKey', randomUUID()]] as const) {
    await get(receipt.replace(`${key}=${identity[key]}`, `${key}=${value}`), 409)
    await post({ ...input, [key]: value }, 409)
  }
  await post({ ...input, reason: 'Another reason.' }, 409)
  await post({ ...input, version: 2, choice: 'reject', replayKey: randomUUID() }, 409)
  await post(input, 403, { ...auth, 'x-csrf-token': 'wrong' })
  approved.mockReturnValueOnce(undefined)
  await post(input, 403)
  expect(await get(receipt)).toStrictEqual(saved)
  expect(await post(input)).toStrictEqual(saved)
  clock.mockReturnValue(Number.MAX_SAFE_INTEGER)
  await get(receipt, 401)
  await post(input, 403)
  expect(writes(db)).toBe(before)
})
