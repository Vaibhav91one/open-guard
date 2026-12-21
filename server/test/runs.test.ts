import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildServer } from '../src/app.js'
import { workerReceipt, type Command, type LoopbackWorker } from '../src/control.js'
import { createLedger, openLedger } from '../src/ledger.js'
import type { EchoResult, ReadEcho, StartEcho } from '../src/omega.js'
import { createOwner } from '../src/owner.js'
import { eventLimit, listSize, maxCostCents, maxMinutes, startRun, type Run } from '../src/run-contract.js'
import { buildSite } from '../src/site.js'

const url = '/api/runs'
const limits = { minutes: 30, costCents: 100, maxFixes: 1 }
const input = { fork: 'Vaibhav91one/botui', base: 'main', limits, replayKey: randomUUID() }
const accepted = { status: 'Acknowledged', id: 'echo-1' } as const

async function setup(start?: StartEcho, db = new DatabaseSync(':memory:'), worker?: LoopbackWorker) {
  let now = Date.now()
  const app = buildServer(createOwner('fixture', () => now), db, start, worker)
  return { app, db, ...await listenAsOwner(app), expire: () => { now += 8 * 3600_000 } }
}

async function listenAsOwner(app: ReturnType<typeof buildServer>) {
  onTestFinished(async () => { await app.close() })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const { host } = new URL(origin)
  const read = (cookie = '') => app.inject({ url: '/api/session', headers: { host, cookie } })
  const first = await read()
  const challenge = { host, origin, cookie: first.cookies[0]!.name + '=' + first.cookies[0]!.value, 'x-csrf-token': first.json().csrf }
  const unlock = await app.inject({ url: '/api/unlock', method: 'POST', headers: challenge, payload: { secret: 'fixture' } })
  const cookie = unlock.cookies[0]!.name + '=' + unlock.cookies[0]!.value
  const headers = { host, origin, cookie, 'x-csrf-token': (await read(cookie)).json().csrf }
  const list = () => app.inject({ url, headers: { host, cookie } })
  const post = (payload: object = input) => app.inject({ method: 'POST', url, headers, payload })
  return { headers, challenge, list, post }
}

it('requires an active session and exact locality and CSRF, even on replay', async () => {
  const start = vi.fn<StartEcho>().mockResolvedValue(accepted)
  const { app, headers, challenge, list, post, expire } = await setup(start)
  expect((await app.inject({ url, headers: { host: headers.host } })).statusCode).toBe(401)
  expect((await list()).json()).toEqual({ runs: [] })
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  for (const change of [challenge, { cookie: '' }, { 'x-csrf-token': '' }, { origin: '' }, { host: 'localhost' }]) {
    const denied = await app.inject({ url, method: 'POST', headers: { ...headers, ...change }, payload: input })
    expect(denied.statusCode).toBe(403)
  }
  expect(start).not.toHaveBeenCalled()
  expect((await post()).statusCode).toBe(201)
  expire()
  expect((await list()).statusCode).toBe(401)
  expect((await post()).statusCode).toBe(403)
  expect(start).toHaveBeenCalledTimes(1)
})

it('accepts only the fixed fork and main, bounded whole limits and a strict replay identity', async () => {
  const start = vi.fn<StartEcho>()
  const { app, post, headers, list } = await setup(start)
  for (const change of [{ fork: 'botui/botui' }, { base: 'other' }, { replayKey: '' }, { replayKey: 'not-a-key' },
    { entry: 'other' }, { limits: null }, { limits: {} }]) {
    expect((await post({ ...input, ...change })).statusCode).toBe(422)
  }
  for (const change of [{ minutes: 0 }, { minutes: maxMinutes + 1 }, { minutes: 1.5 }, { minutes: '1' },
    { costCents: -1 }, { costCents: 0 }, { costCents: 0.1 }, { costCents: maxCostCents + 1 },
    { maxFixes: 2 }, { maxFixes: 0 }, { other: true }]) {
    expect((await post({ ...input, limits: { ...limits, ...change } })).statusCode).toBe(422)
  }
  expect((await app.inject({ url: url + '?extra=1', headers })).statusCode).toBe(422)
  expect((await list()).json()).toEqual({ runs: [] })
  expect(start).not.toHaveBeenCalled()
  start.mockResolvedValueOnce(accepted).mockResolvedValueOnce({ ...accepted, id: 'echo-2' })
  for (const [minutes, costCents] of [[1, 1], [maxMinutes, maxCostCents]]) {
    expect((await post({ ...input, replayKey: randomUUID(), limits: { minutes, costCents, maxFixes: 1 } })).statusCode).toBe(201)
  }
})

it('reads one exact owner receipt beyond the latest 50 without starting or changing anything', async () => {
  const start = vi.fn<StartEcho>().mockResolvedValue({ status: 'Blocked' })
  const { app, headers, db, list, post, expire } = await setup(start)
  const first = (await post()).json()
  for (let i = 0; i < listSize; i++) await post({ ...input, replayKey: randomUUID() })
  const recent = (await list()).json().runs
  expect(recent).toHaveLength(50)
  expect(recent).not.toContainEqual(first)

  const changes = () => db.prepare('SELECT total_changes() AS count').get()?.count
  const before = changes()
  const exact = `${url}?replayKey=${input.replayKey}`
  const read = (path = exact) => app.inject({ url: path, headers: { host: headers.host, cookie: headers.cookie } })
  expect((await app.inject({ url: exact, headers: { host: headers.host } })).statusCode).toBe(401)
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url: exact, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  for (const query of ['replayKey=', 'replayKey=no', `replayKey=${input.replayKey}&extra=1`,
    `replayKey=${input.replayKey}&replayKey=${randomUUID()}`]) {
    expect((await read(`${url}?${query}`)).statusCode).toBe(422)
  }
  expect((await app.inject({ url: exact, method: 'POST', headers, payload: input })).statusCode).toBe(422)
  const found = await read()
  expect(found.statusCode).toBe(200)
  expect(found.headers['cache-control']).toBe('no-store')
  expect(found.json()).toEqual({ runs: [first] })
  expect((await read(`${url}/${first.id}`)).json().run).toEqual(first)
  expect((await read(`${url}?replayKey=${input.replayKey.toUpperCase()}`)).json()).toEqual({ runs: [first] })
  expect((await read(`${url}?replayKey=${randomUUID()}`)).json()).toEqual({ runs: [] })
  expire()
  expect((await read()).statusCode).toBe(401)
  expect(changes()).toBe(before)
  expect(start).toHaveBeenCalledTimes(listSize + 1)
})

it('reads only the requested run and its ordered local log, behind the owner and locality guards', async () => {
  const start = vi.fn<StartEcho>().mockResolvedValueOnce(accepted).mockResolvedValueOnce({ status: 'Blocked' })
  const { app, headers, db, post, expire } = await setup(start)
  const run: Run = (await post()).json()
  await post({ ...input, replayKey: randomUUID() })
  db.exec('PRAGMA query_only = ON')
  const path = `${url}/${run.id}`
  const read = (url = path) => app.inject({ url, headers: { host: headers.host, cookie: headers.cookie } })
  expect((await app.inject({ url: path, headers: { host: headers.host } })).statusCode).toBe(401)
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url: path, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  expect((await read(`${url}/invalid`)).statusCode).toBe(422)
  expect((await read(`${path}?replayKey=${run.replayKey}`)).statusCode).toBe(422)
  expect((await read(`${url}/${run.replayKey}`)).statusCode).toBe(404)
  const response = await read()
  expect(response.statusCode).toBe(200)
  expect(response.headers['cache-control']).toBe('no-store')
  const requested = 'Local echo requested. Acknowledgment not confirmed.'
  const acknowledged = 'Local echo acknowledged.'
  expect(response.json()).toEqual({
    run,
    events: [
      { sequence: 1, time: expect.any(String), step: 'start', kind: 'Requested', summary: requested },
      { sequence: 2, time: expect.any(String), step: 'start', kind: 'Acknowledged', summary: acknowledged },
    ],
    log: `${requested}\n${acknowledged}`,
    crew: [],
  })
  expect((await read(`${url}/${run.id.toUpperCase()}`)).body).toBe(response.body)
  expire()
  expect((await read()).statusCode).toBe(401)
  expect(start).toHaveBeenCalledTimes(2)
})

async function evidenceSite() {
  let now = Date.now()
  const expire = () => { now += 8 * 3600_000 }
  const db = new DatabaseSync(':memory:')
  const read = vi.fn<ReadEcho>()
  const start = vi.fn<StartEcho>().mockResolvedValueOnce(accepted).mockResolvedValueOnce({ status: 'Acknowledged', id: 'echo-2' })
  const app = buildSite(createOwner('fixture', () => now), db, start, read)
  const { headers, post, challenge } = await listenAsOwner(app)
  const run: Run = (await post()).json()
  const other: Run = (await post({ ...input, replayKey: randomUUID() })).json()
  const path = `${url}/${run.id}`
  const detail = () => app.inject({ url: path, headers })
  const view = {
    id: accepted.id, status: 'succeeded', metadata: { openGuardRunId: run.id }, entryId: 'open-guard-echo',
    model: { effective: 'echo', requested: 'echo', source: 'run' }, threadId: null, traceId: 'trace-one',
    startedAt: run.createdAt, endedAt: run.createdAt, steps: [], askCalls: [],
  }
  return { app, headers, db, challenge, read, start, run, other, view, path, detail, expire, post }
}

it('reads only the selected committed echo behind the existing guards, with no writes, streams or controls', async () => {
  const { app, headers, challenge, db, start, read, run, other, path, detail, view, expire } = await evidenceSite()
  db.exec('PRAGMA query_only = ON')
  const changes = () => db.prepare('SELECT total_changes() AS n').get()?.n
  const before = changes()
  for (const cookie of ['', challenge.cookie, `${headers.cookie}; ${headers.cookie}`]) {
    expect((await app.inject({ url: path, headers: { ...headers, cookie } })).statusCode).toBe(401)
  }
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url: path, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  for (const invalid of [`${path}?workerId=echo-2`, `${path}?id=${other.id}`, `${path}?include=request`, `${url}/echo-2`]) {
    expect((await app.inject({ url: invalid, headers })).statusCode).toBe(422)
  }
  for (const suffix of ['stream', 'trace-tree', 'trace', 'control-receipt']) {
    expect(app.hasRoute({ method: 'GET', url: `${url}/:id/${suffix}` })).toBe(false)
  }
  for (const verb of ['pause', 'resume', 'cancel']) {
    expect(app.hasRoute({ method: 'POST', url: `${url}/:id/${verb}` })).toBe(false)
  }
  expect((await app.inject({ url: `${url}/${randomUUID()}`, headers })).statusCode).toBe(404)
  for (const target of [url, `${path}/events`, `${url}?replayKey=${run.replayKey}`]) {
    expect((await app.inject({ url: target, headers })).statusCode).toBe(200)
  }
  expect(read).not.toHaveBeenCalled()
  read.mockResolvedValueOnce(view).mockResolvedValueOnce({ runId: accepted.id, traceId: view.traceId, events: 0, spans: [] })
  const result = await detail()
  expect(result.statusCode).toBe(200)
  expect(result.headers['cache-control']).toBe('no-store')
  expect(result.headers['open-guard-control-limit']).toBe('no-guarded-call')
  expect(result.json().omega).toEqual({ runId: run.id, status: 'succeeded', startedAt: run.createdAt, endedAt: run.createdAt,
    steps: 0, trace: { events: 0, spans: [] }, crew: { participants: 0, completedCalls: 0 } })
  expect(result.json()).not.toHaveProperty('controls')
  for (const hidden of [accepted.id, other.id, view.traceId]) expect(result.body).not.toContain(hidden)
  read.mockResolvedValueOnce(view) // Same metadata, but the other receipt has a different worker ID.
  expect((await app.inject({ url: `${url}/${other.id}`, headers })).json().omega).toBeNull()
  expire()
  expect((await detail()).statusCode).toBe(401)
  expect(read.mock.calls.map(([id, part]) => [id, part])).toEqual([['echo-1', 'run'], ['echo-1', 'trace'], ['echo-2', 'run']])
  expect(changes()).toBe(before)
  expect(start).toHaveBeenCalledTimes(2)
})

it('rechecks the owner before the second GET and before publishing worker data', async () => {
  const { detail, view, read, expire } = await evidenceSite()
  read.mockImplementationOnce(async () => { expire(); return view })
  const response = await detail()
  expect(response.statusCode).toBe(401)
  expect(response.json()).toEqual({ error: 'Unlock required' })
  expect(read).toHaveBeenCalledTimes(1)
})

it('never treats stranded, blocked or uncommitted data as a worker address', async () => {
  const { app, headers, read, start, post, db, detail } = await evidenceSite()
  for (const status of ['Blocked', 'Requested'] as const) {
    start.mockResolvedValueOnce({ status })
    const row = (await post({ ...input, replayKey: randomUUID() })).json()
    const result = await app.inject({ url: `${url}/${row.id}`, headers })
    expect(result.json()).toMatchObject({ run: { status }, omega: null })
  }
  db.exec('BEGIN IMMEDIATE')
  expect((await detail()).json().omega).toBeNull()
  db.exec('ROLLBACK')
  expect(read).not.toHaveBeenCalled()
})

it.each([
  'DELETE FROM receipts', `UPDATE receipts SET omega_ack = 'echo-2'`,
  `UPDATE effect_intents SET state = 'Requested'`, `UPDATE effect_intents SET action = 'pause'`,
  `UPDATE audits SET owner = 'other'`, `UPDATE audits SET fingerprint = 'invalid'`,
  `UPDATE audits SET response = (SELECT response FROM audits ORDER BY rowid DESC LIMIT 1)`,
  `UPDATE audits SET response = 'invalid'`, `UPDATE runs SET omega_checkpoint_id = 'fixture'`,
  `UPDATE runs SET omega_run_id = '../other' WHERE omega_run_id = 'echo-1'; UPDATE receipts SET omega_ack = '../other'`,
])('keeps local history without contacting Omega for invalid committed proof (#%#)', async change => {
  const { db, read, detail, run } = await evidenceSite()
  db.exec(change)
  db.exec('PRAGMA query_only = ON')
  const response = await detail()
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ run, omega: null, log: expect.stringContaining('Local echo acknowledged.') })
  expect(read).not.toHaveBeenCalled()
})

it('distinguishes empty history from a missing run and bounds the newest events by sequence', async () => {
  const { app, headers, db, post } = await setup()
  const run: Run = (await post()).json()
  const read = () => app.inject({ url: `${url}/${run.id}`, headers })
  db.prepare('DELETE FROM events WHERE run_id = ?').run(run.id)
  expect((await read()).json()).toEqual({ run, events: [], log: '', crew: [] })
  const insert = db.prepare(`INSERT INTO events VALUES (?, ?, ?, 'start', 'Blocked', ?)`)
  for (let sequence = eventLimit + 1; sequence > 0; sequence--) {
    insert.run(run.id, sequence, run.createdAt, `<line ${sequence}>`)
  }
  const detail = (await read()).json()
  const summaries = Array.from({ length: eventLimit }, (_, i) => `<line ${i + 2}>`)
  expect(detail.events).toEqual(summaries.map((summary, i) => ({
    sequence: i + 2, time: run.createdAt, step: 'start', kind: 'Blocked', summary,
  })))
  expect(detail.log).toBe(summaries.join('\n'))
  insert.run(run.id, eventLimit + 2, run.createdAt, 'x'.repeat(513))
  const unavailable = await read()
  expect(unavailable.statusCode).toBe(503)
  expect(unavailable.json()).toEqual({ error: 'Run detail unavailable' })
})

it('guards event reads, rejects ambiguous cursors and distinguishes missing runs from empty pages', async () => {
  const { app, headers, db, post, expire } = await setup()
  const run: Run = (await post()).json()
  const path = `${url}/${run.id}/events`
  const read = (url = path) => app.inject({ url, headers: { host: headers.host, cookie: headers.cookie } })
  db.prepare('DELETE FROM events WHERE run_id = ?').run(run.id)
  db.exec('PRAGMA query_only = ON')
  expect((await app.inject({ url: path, headers: { host: headers.host } })).statusCode).toBe(401)
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url: path, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  expect((await read(`${url}/invalid/events`)).statusCode).toBe(422)
  expect((await read(`${url}/${run.replayKey}/events`)).statusCode).toBe(404)
  for (const query of ['cursor', 'cursor=', 'cursor=-1', 'cursor=+1', 'cursor=01', 'cursor=0.0', 'cursor=1e2',
    'cursor=0x10', 'cursor=%201', 'cursor=1%0A', 'cursor=9007199254740992', 'cursor=1&cursor=2',
    'cursor=1&limit=2', 'after=2', 'cursor=0%20OR%201']) {
    expect((await read(`${path}?${query}`)).statusCode, query).toBe(422)
  }
  expect((await read()).json()).toEqual({ runId: run.id, events: [], nextCursor: 0 })
  const max = Number.MAX_SAFE_INTEGER
  expect((await read(`${path}?cursor=${max}`)).json()).toEqual({ runId: run.id, events: [], nextCursor: max })
  expire()
  expect((await read()).statusCode).toBe(401)
})

it('pages forward within one run, advancing only to the last published sequence, without writes', async () => {
  const start = vi.fn<StartEcho>().mockResolvedValue({ status: 'Blocked' })
  const { app, headers, db, post } = await setup(start)
  const run: Run = (await post()).json()
  await post({ ...input, replayKey: randomUUID() })
  const path = `${url}/${run.id.toUpperCase()}/events`
  const read = (cursor: number) => app.inject({ url: `${path}?cursor=${cursor}`, headers })
  db.prepare('DELETE FROM events WHERE run_id = ?').run(run.id)
  const insert = db.prepare(`INSERT INTO events VALUES (?, ?, ?, 'start', 'Blocked', ?)`)
  const expected = Array.from({ length: 2 * eventLimit + 3 }, (_, i) => ({
    sequence: i * 2 + 1, time: run.createdAt, step: 'start', kind: 'Blocked', summary: `<line ${i}>`,
  }))
  for (const event of expected.toReversed()) insert.run(run.id, event.sequence, event.time, event.summary)
  db.exec('PRAGMA query_only = ON')
  let cursor = 0
  for (let offset = 0; offset < expected.length; offset += eventLimit) {
    const page = await read(cursor)
    expect(page.statusCode).toBe(200)
    expect(page.headers['cache-control']).toBe('no-store')
    const events = expected.slice(offset, offset + eventLimit)
    expect(page.json()).toEqual({ runId: run.id, events, nextCursor: events.at(-1)!.sequence })
    cursor = page.json().nextCursor
  }
  expect((await read(cursor)).json()).toEqual({ runId: run.id, events: [], nextCursor: cursor })
  expect(start).toHaveBeenCalledTimes(2)
  db.exec('PRAGMA query_only = OFF')
  insert.run(run.id, cursor + 1, run.createdAt, 'x'.repeat(513))
  const invalid = await read(cursor)
  expect(invalid.statusCode).toBe(503)
  expect(invalid.json()).toEqual({ error: 'Run events unavailable' })
})

it('keeps the latest 50 in order and reads every acknowledgment by key after an unknown start', async () => {
  const start = vi.fn<StartEcho>(async id => ({ ...accepted, id: `echo-${id}` }))
  const { app, db, headers, list, post } = await setup(start)
  const confirmed: Run[] = []
  for (let minutes = 1; minutes <= 50; minutes++) {
    const payload = { ...input, replayKey: randomUUID(), limits: { ...limits, minutes } }
    const reply = await post(payload)
    expect(reply.statusCode).toBe(201)
    expect(reply.json()).toMatchObject({ ...payload, status: 'Acknowledged', version: 2 })
    confirmed.push(reply.json())
  }
  expect((await list()).json()).toEqual({ runs: confirmed.toReversed() })

  start.mockResolvedValueOnce({ status: 'Requested' })
  const reply = await post()
  expect(reply.statusCode).toBe(503)
  const unknown: Run = reply.json()
  expect(unknown).toMatchObject({ ...input, status: 'Requested', version: 2 })
  const all = [...confirmed, unknown]
  const recent = all.toReversed().slice(0, 50)
  const changes = () => db.prepare('SELECT total_changes() AS count').get()?.count
  const before = changes()
  expect((await list()).json()).toEqual({ runs: recent })
  for (const run of all) {
    const exact = await app.inject({ url: `${url}?replayKey=${run.replayKey}`, headers })
    expect(exact.statusCode).toBe(200)
    expect(exact.json()).toEqual({ runs: [run] })
  }
  expect((await list()).json()).toEqual({ runs: recent })
  expect(changes()).toBe(before)
  expect(db.prepare('SELECT omega_ack FROM receipts ORDER BY intent_id').all())
    .toEqual(confirmed.map(run => ({ omega_ack: `echo-${run.id}` })))
  expect(start.mock.calls.map(([id]) => id)).toEqual(all.map(run => run.id))
})

it('reserves once before I/O, reads pending replays, rejects changed input and reopens the same receipt', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'og-runs-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  let finish!: (value: EchoResult) => void
  const pending = new Promise<EchoResult>(resolve => { finish = resolve })
  const start = vi.fn<StartEcho>().mockReturnValue(pending)
  const { app, db, post, list } = await setup(start, openLedger(directory))
  const original = post().then(response => response)
  await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1))
  expect(db.isTransaction).toBe(false)
  const requested = (await post()).json()
  expect(requested).toMatchObject({ ...input, status: 'Requested', version: 1 })
  expect((await list()).json()).toEqual({ runs: [requested] })
  expect((await post({ ...input, replayKey: randomUUID() })).statusCode).toBe(409)
  const changed = { ...input, limits: { ...limits, minutes: 1 } }
  expect((await post(changed)).statusCode).toBe(409)
  finish(accepted)
  const response = await original
  expect(response.statusCode).toBe(201)
  expect(response.json()).toEqual({ ...requested, status: 'Acknowledged', version: 2 })
  expect(response.headers['cache-control']).toBe('no-store')
  expect(response.body).not.toContain(accepted.id)
  expect(db.prepare('SELECT omega_ack FROM receipts').all()).toEqual([{ omega_ack: accepted.id }])
  expect(db.prepare('SELECT sequence, kind FROM events ORDER BY sequence').all()).toEqual([
    { sequence: 1, kind: 'Requested' }, { sequence: 2, kind: 'Acknowledged' },
  ])
  await app.close()
  const reopened = await setup(start, openLedger(directory))
  expect((await reopened.list()).json()).toEqual({ runs: [response.json()] })
  expect((await reopened.post({ ...input, limits: { costCents: 100, maxFixes: 1, minutes: 30 } })).json()).toEqual(response.json())
  expect((await reopened.post({ ...input, replayKey: input.replayKey.toUpperCase() })).json()).toEqual(response.json())
  expect((await reopened.post(changed)).statusCode).toBe(409)
  expect(start).toHaveBeenCalledTimes(1)
})

it('keeps missing-adapter and unknown acknowledgment states distinct, without retries', async () => {
  const missing = await setup()
  const blocked = await missing.post()
  expect(blocked.statusCode).toBe(503)
  expect(blocked.json()).toMatchObject({ status: 'Blocked' })
  expect((await missing.post()).json()).toEqual(blocked.json())
  const start = vi.fn<StartEcho>().mockResolvedValue({ status: 'Requested' })
  const { db, list, post } = await setup(start)
  const unknown = await post()
  expect(unknown.statusCode).toBe(503)
  expect(unknown.json()).toMatchObject({ status: 'Requested' })
  expect((await post()).json()).toEqual(unknown.json())
  expect((await post({ ...input, replayKey: randomUUID() })).statusCode).toBe(409)
  expect((await list()).json()).toEqual({ runs: [unknown.json()] })
  expect(db.prepare('SELECT * FROM receipts').all()).toHaveLength(0)
  expect(start).toHaveBeenCalledTimes(1)
})

it('rolls back a failed reservation or receipt atomically; a stranded start is held after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'og-hold-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const start = vi.fn<StartEcho>().mockResolvedValue(accepted)
  const { app, db, post, list } = await setup(start, openLedger(directory))
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON events BEGIN SELECT RAISE(ABORT, 'fixture'); END`)
  expect((await post()).statusCode).toBe(503)
  expect(start).not.toHaveBeenCalled()
  expect((await list()).json()).toEqual({ runs: [] })
  db.exec(`DROP TRIGGER fail; CREATE TRIGGER fail BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'fixture'); END`)
  expect((await post()).statusCode).toBe(503)
  expect(db.prepare('SELECT state FROM effect_intents').all()).toEqual([{ state: 'Requested' }])
  expect(db.prepare('SELECT sequence FROM events').all()).toEqual([{ sequence: 1 }])
  await app.close()
  const reopened = await setup(start, openLedger(directory))
  const replay = await reopened.post()
  expect(replay.statusCode).toBe(503)
  expect(replay.json()).toMatchObject({ status: 'Requested', version: 1 })
  expect((await reopened.list()).json()).toEqual({ runs: [replay.json()] })
  expect(start).toHaveBeenCalledTimes(1)
})

it('guards all seven record identities and refuses stale version transitions', () => {
  const db = new DatabaseSync(':memory:')
  onTestFinished(() => db.close())
  const ledger = createLedger(db)
  const claim = ledger.reserve(startRun.parse(input))
  if (claim.kind !== 'reserved') throw new Error('Expected reservation')
  ledger.finish(claim.run, accepted)
  expect(() => ledger.finish(claim.run, { status: 'Blocked' })).toThrow(/Stale run/)
  db.prepare(`INSERT INTO fixes VALUES ('fix', ?, 'main', 'digest', 'head', 'pending', 1)`).run(claim.run.id)
  db.exec(`INSERT INTO decisions VALUES ('fix', 'head', NULL, NULL, 'reject', 'redacted', 'owner', 'now')`)
  for (const sql of [
    `INSERT INTO runs SELECT 'other', start_key, created_at, fork, base, minutes, cost_cents, max_fixes, 'Blocked', 1, NULL, NULL FROM runs`,
    `INSERT INTO events SELECT * FROM events`,
    `INSERT INTO fixes SELECT 'other', run_id, base, digest, head, gate, version FROM fixes`,
    `INSERT INTO decisions SELECT * FROM decisions`,
    `INSERT INTO effect_intents SELECT NULL, run_id, action, identity, state FROM effect_intents`,
    `INSERT INTO receipts SELECT * FROM receipts`,
    `INSERT INTO audits SELECT * FROM audits`,
  ]) expect(() => db.exec(sql)).toThrow(/UNIQUE constraint/)
  expect(ledger.list()[0]).toMatchObject({ status: 'Acknowledged', version: 2 })
})

type Receipt = ReturnType<typeof workerReceipt.parse>
function fakeWorker() {
  const verified = new Map<string, Receipt>()
  function acknowledge(command: Command) {
    const { runId, workerId, checkpointId, verb, version, replayKey } = command
    const state = { pause: 'Paused', resume: 'Running', cancel: 'Cancelled' } as const
    const receipt: Receipt = { runId, workerId, checkpointId, verb, version, replayKey, status: 'Acknowledged', state: state[verb] }
    verified.set(runId, receipt)
    return receipt
  }
  const dispatch = vi.fn<LoopbackWorker['dispatch']>(async command => acknowledge(command))
  return { verified, canPause: true, dispatch, acknowledge }
}

// A separate fictional worker start, never an upgraded successful echo.
function seedWorker(db: DatabaseSync, worker: ReturnType<typeof fakeWorker>) {
  const start = workerReceipt.parse({ runId: randomUUID(), workerId: randomUUID(), checkpointId: randomUUID(),
    verb: 'start', replayKey: randomUUID(), version: 0, status: 'Acknowledged', state: 'Running' })
  db.prepare(`INSERT INTO runs VALUES (?, ?, ?, ?, ?, 30, 100, 1, 'Acknowledged', 2, ?, ?)`)
    .run(start.runId, start.replayKey, new Date().toISOString(), input.fork, input.base, start.workerId, start.checkpointId)
  const intent = db.prepare(`INSERT INTO effect_intents VALUES (NULL, ?, 'start', ?, 'Acknowledged')`)
    .run(start.runId, start.replayKey)
  db.prepare('INSERT INTO receipts (intent_id, omega_ack) VALUES (?, ?)').run(intent.lastInsertRowid, JSON.stringify(start))
  worker.verified.set(start.runId, start)
  return start
}

const control = (version = 2) => ({ version, replayKey: randomUUID() })
const receiptPath = (id: string, { version, replayKey }: ReturnType<typeof control>, verb = 'pause') =>
  `${url}/${id}/control-receipt?verb=${verb}&version=${version}&replayKey=${replayKey}`

it.each([false, true])('buildSite never registers controls, even with a saved worker receipt (echo: %s)', async withEcho => {
  const db = new DatabaseSync(':memory:')
  const echo = vi.fn<StartEcho>()
  const app = buildSite(createOwner('fixture'), db, withEcho ? echo : undefined)
  const { headers } = await listenAsOwner(app)
  const { runId, workerId, checkpointId } = seedWorker(db, fakeWorker())
  const path = `${url}/${runId}`
  db.exec('PRAGMA query_only = ON')
  const detail = await app.inject({ url: path, headers })
  expect(detail.statusCode).toBe(200)
  expect(detail.headers['open-guard-control-limit']).toBe('no-guarded-call')
  expect(detail.json()).not.toHaveProperty('controls')
  for (const value of [workerId, checkpointId, 'Running']) expect(detail.body).not.toContain(value)

  expect(app.hasRoute({ method: 'GET', url: `${url}/:id` })).toBe(true)
  expect(app.hasRoute({ method: 'GET', url: `${url}/:id/control-receipt` })).toBe(false)
  for (const verb of ['pause', 'resume', 'cancel']) {
    expect(app.hasRoute({ method: 'POST', url: `${url}/:id/${verb}` })).toBe(false)
    const miss = await app.inject({ method: 'POST', url: `${path}/${verb}`, headers, payload: control() })
    expect(miss.statusCode).toBe(404)
    expect(miss.json()).toEqual({ error: 'Not found' })
  }
  expect(echo).not.toHaveBeenCalled()
})

it('leaves controls unregistered by default and never controls terminal echoes, blocked or unknown starts', async () => {
  const normal = await setup(async () => accepted)
  const run = (await normal.post()).json()
  expect((await normal.app.inject({ url: receiptPath(run.id, control()), headers: normal.headers })).statusCode).toBe(404)
  for (const verb of ['pause', 'resume', 'cancel']) {
    const reply = await normal.app.inject({ method: 'POST', url: `${url}/${run.id}/${verb}`, headers: normal.headers, payload: control() })
    expect(reply.statusCode).toBe(404)
  }
  const worker = fakeWorker()
  const start = vi.fn<StartEcho>().mockResolvedValueOnce(accepted).mockResolvedValueOnce({ status: 'Blocked' })
    .mockResolvedValueOnce({ status: 'Requested' })
  const { app, headers, post, db } = await setup(start, undefined, worker)
  const proof = seedWorker(db, worker)
  for (const status of ['Acknowledged', 'Blocked', 'Requested']) {
    const row: Run = (await post({ ...input, replayKey: randomUUID() })).json()
    expect(row.status).toBe(status)
    worker.verified.set(row.id, { ...proof, runId: row.id, workerId: accepted.id, replayKey: row.replayKey })
    expect((await app.inject({ url: `${url}/${row.id}`, headers })).json()).not.toHaveProperty('controls')
    const reply = await app.inject({ method: 'POST', url: `${url}/${row.id}/cancel`, headers, payload: control() })
    expect(reply.statusCode).toBe(409)
  }
  expect(worker.dispatch).not.toHaveBeenCalled()
  expect(db.prepare(`SELECT * FROM audits WHERE action = 'control'`).all()).toEqual([])
})

it('projects controls only for the owner and the exact verified fixture without writing or leaking worker data', async () => {
  const worker = fakeWorker()
  const { app, db, headers, expire, list } = await setup(undefined, undefined, worker)
  const start = seedWorker(db, worker)
  const other = seedWorker(db, worker)
  const { runId } = start
  const path = `${url}/${runId}`
  const read = () => app.inject({ url: path, headers: { host: headers.host, cookie: headers.cookie } })
  db.exec('PRAGMA query_only = ON')
  expect((await app.inject({ url: path, headers: { host: headers.host } })).statusCode).toBe(401)
  const detail = await read()
  expect(detail.statusCode).toBe(200)
  expect(detail.headers['cache-control']).toBe('no-store')
  expect(detail.headers['open-guard-control-limit']).toBeUndefined()
  for (const value of [start.workerId, start.checkpointId, other.runId]) expect(detail.body).not.toContain(value)
  const identity = { runId, version: 2 }
  expect(detail.json().controls).toEqual({ ...identity, verified: { state: 'Running', canPause: true } })
  expect((await list()).json().runs).toContainEqual(detail.json().run)
  worker.canPause = false
  expect((await read()).json().controls).toEqual({ ...identity, verified: { state: 'Running', canPause: false } })
  worker.canPause = true
  for (const change of [other, { checkpointId: other.checkpointId }, { workerId: other.workerId }, { version: 2 },
    { state: 'Paused' }, { replayKey: other.replayKey }, { extra: 'private' }]) {
    worker.verified.set(runId, { ...start, ...change } as Receipt)
    expect((await read()).json().controls).toEqual(identity)
  }
  worker.verified.delete(runId)
  expect((await read()).json().controls).toEqual(identity)
  expire()
  expect((await read()).statusCode).toBe(401)
  expect(worker.dispatch).not.toHaveBeenCalled()
})

it('keeps the committed detail readable when no further two-version control can fit', async () => {
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, undefined, worker)
  const start = seedWorker(db, worker)
  const version = Number.MAX_SAFE_INTEGER - 1
  const ack: Receipt = { ...start, version: version - 2, verb: 'resume', replayKey: randomUUID() }
  db.prepare('UPDATE runs SET version = ? WHERE id = ?').run(version, start.runId)
  const intent = db.prepare(`INSERT INTO effect_intents VALUES (NULL, ?, 'resume', ?, 'Acknowledged')`)
    .run(start.runId, ack.replayKey)
  db.prepare('INSERT INTO receipts (intent_id, omega_ack) VALUES (?, ?)').run(intent.lastInsertRowid, JSON.stringify(ack))
  worker.verified.set(start.runId, ack)
  const path = `${url}/${start.runId}`
  db.exec('PRAGMA query_only = ON')
  const read = await app.inject({ url: path, headers })
  expect(read.statusCode).toBe(200)
  expect(read.json().controls).toEqual({ runId: start.runId, version,
    latest: { verb: 'resume', replayKey: ack.replayKey, status: 'Acknowledged', state: 'Running' } })
  const denied = await app.inject({ method: 'POST', url: `${path}/pause`, headers, payload: control(version) })
  expect(denied.statusCode).toBe(422)
  expect(worker.dispatch).not.toHaveBeenCalled()
})

it('reads one exact prior ACK after a superseding resume, owner-only, with no writes or worker state', async () => {
  const worker = fakeWorker()
  const { app, db, headers, expire } = await setup(undefined, undefined, worker)
  const start = seedWorker(db, worker)
  const other = seedWorker(db, worker)
  const { runId } = start
  const pause = control()
  const resume = control(4)
  for (const [verb, payload] of [['pause', pause], ['resume', resume]] as const) {
    const result = await app.inject({ method: 'POST', url: `${url}/${runId}/${verb}`, headers, payload })
    expect(result.statusCode).toBe(200)
  }
  worker.verified.clear()
  db.exec('PRAGMA query_only = ON')
  const exact = receiptPath(runId, pause)
  const read = (url = exact) => app.inject({ url, headers: { host: headers.host, cookie: headers.cookie } })
  expect((await app.inject({ url: exact, headers: { host: headers.host } })).statusCode).toBe(401)
  for (const change of [{ host: 'localhost' }, { origin: 'null' }]) {
    expect((await app.inject({ url: exact, headers: { ...headers, ...change } })).statusCode).toBe(403)
  }
  for (const bad of [receiptPath('invalid', pause), receiptPath(runId, pause, 'start'), exact + '&extra=1',
    exact + '&verb=pause', exact + '&version=2', exact + `&replayKey=${pause.replayKey}`, exact.split('?')[0]!,
    exact.replace(pause.replayKey, 'invalid'), ...['', '0', '3', '02', '2e0', '2.0', '9007199254740990']
      .map(value => exact.replace('version=2', `version=${value}`))]) {
    expect((await read(bad)).statusCode, bad).toBe(422)
  }
  for (const wrong of [receiptPath(other.runId, pause), receiptPath(runId, pause, 'resume'),
    receiptPath(runId, control()), receiptPath(runId, { ...pause, version: 4 })]) {
    expect((await read(wrong)).statusCode).toBe(404)
  }
  const found = await read()
  expect(found.statusCode).toBe(200)
  expect(found.headers['cache-control']).toBe('no-store')
  expect(found.json()).toEqual({ ...pause, runId, startKey: start.replayKey, verb: 'pause', status: 'Acknowledged' })
  const current = (await read(`${url}/${runId}`)).json()
  expect(current.controls).toEqual({ runId, version: 6, latest: {
    verb: 'resume', state: 'Running', status: 'Acknowledged', replayKey: resume.replayKey } })
  expire()
  expect((await read()).statusCode).toBe(401)
  expect(worker.dispatch).toHaveBeenCalledTimes(2)
})

it('rejects missing, ambiguous, or inconsistent proof even with a matching in-memory worker', async () => {
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, undefined, worker)
  const { runId } = seedWorker(db, worker)
  const pause = control()
  const sent = await app.inject({ method: 'POST', url: `${url}/${runId}/pause`, headers, payload: pause })
  expect(sent.statusCode).toBe(200)
  const read = () => app.inject({ url: receiptPath(runId, pause), headers })
  expect((await read()).statusCode).toBe(200)
  for (const sql of [
    `UPDATE audits SET fingerprint = 'private'`, `UPDATE audits SET response = '{}'`, `DELETE FROM audits`,
    `UPDATE effect_intents SET state = 'Requested' WHERE action = 'pause'`,
    `INSERT INTO effect_intents SELECT NULL, run_id, 'resume', identity, 'Requested' FROM effect_intents WHERE action = 'pause'`,
    `DELETE FROM receipts`, `UPDATE runs SET omega_checkpoint_id = 'private'`,
    `UPDATE receipts SET omega_ack = json_set(omega_ack, '$.version', 4)`,
    `UPDATE receipts SET omega_ack = json_set(omega_ack, '$.state', 'Running')`,
    `UPDATE receipts SET omega_ack = 'private'`,
  ]) {
    db.exec(`SAVEPOINT corrupt; ${sql}`)
    const response = await read()
    expect([404, 503], sql).toContain(response.statusCode)
    expect(response.body).not.toContain('private')
    db.exec('ROLLBACK TO corrupt; RELEASE corrupt')
  }
  // A missing audit must not turn the already dispatched Pause into a fresh refusal.
  db.exec('DELETE FROM audits')
  const replay = await app.inject({ method: 'POST', url: `${url}/${runId}/pause`, headers, payload: pause })
  expect(replay.statusCode).toBe(409)
  expect(replay.json()).toEqual({ error: 'Conflicting or unavailable control' })
  expect(worker.dispatch).toHaveBeenCalledTimes(1)
})

it('requires owner, exact locality, CSRF, a strict request and matching verified worker state before reserving', async () => {
  const worker = fakeWorker()
  const { app, db, headers, challenge, expire } = await setup(undefined, undefined, worker)
  const proof = seedWorker(db, worker)
  const path = `${url}/${proof.runId}/pause`
  const body = control()
  const send = (payload: object = body, url = path, change = {}) =>
    app.inject({ method: 'POST', url, headers: { ...headers, ...change }, payload })
  const changes = () => db.prepare('SELECT total_changes() AS count').get()?.count
  const before = changes()
  for (const change of [challenge, { cookie: '' }, { 'x-csrf-token': '' }, { origin: 'null' }, { host: 'localhost' }]) {
    expect((await send(body, path, change)).statusCode).toBe(403)
  }
  for (const change of [{ version: 0 }, { version: 2.5 }, { version: '2' }, { version: Number.MAX_SAFE_INTEGER },
    { replayKey: 'no' }, { replayKey: undefined }, { workerId: proof.workerId }, { verb: 'cancel' }]) {
    expect((await send({ ...body, ...change })).statusCode).toBe(422)
  }
  expect((await send(body, path + '?other=1')).statusCode).toBe(422)
  expect((await send(body, `${url}/bad/pause`)).statusCode).toBe(422)
  expect((await send(body, `${url}/${randomUUID()}/pause`)).statusCode).toBe(404)
  expect((await send(body, `${url}/${proof.runId}/restart`)).statusCode).toBe(404)
  expect((await send(body, `${url}/${proof.runId}/resume`)).statusCode).toBe(409)
  expect((await send(control(1))).statusCode).toBe(409)
  worker.canPause = false
  const refused = await send()
  expect(refused.statusCode).toBe(409)
  expect(refused.json()).toEqual({ error: 'Control not reserved', control: {
    ...body, runId: proof.runId, startKey: proof.replayKey, verb: 'pause' } })
  worker.canPause = true
  for (const change of [{ runId: randomUUID() }, { workerId: randomUUID() }, { checkpointId: randomUUID() },
    { state: 'Paused' }, { state: 'Succeeded' }, { version: 4 }, { status: 'Requested' }]) {
    worker.verified.set(proof.runId, { ...proof, ...change } as Receipt)
    expect((await send()).statusCode).toBe(409)
  }
  worker.verified.clear()
  expect((await send()).statusCode).toBe(409)
  expect(changes()).toBe(before)
  expect(worker.dispatch).not.toHaveBeenCalled()
  worker.verified.set(proof.runId, proof)
  expect((await send()).statusCode).toBe(200)
  expire()
  expect((await send()).statusCode).toBe(403)
  expect(worker.dispatch).toHaveBeenCalledTimes(1)
})

it('commits Requested before one dispatch, binds the run and verb, and replays exact historical outcomes after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'og-control-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, openLedger(directory), worker)
  const { runId, workerId, checkpointId } = seedWorker(db, worker)
  const other = seedWorker(db, worker)
  const send = (verb: string, payload: object, id = runId) =>
    app.inject({ method: 'POST', url: `${url}/${id}/${verb}`, headers, payload })
  let complete!: () => void
  worker.dispatch.mockImplementationOnce(command => new Promise<Receipt>(resolve => {
    complete = () => resolve(worker.acknowledge(command))
  }))
  const pause = control()
  const pending = send('pause', pause).then(response => response)
  await vi.waitFor(() => expect(worker.dispatch).toHaveBeenCalledTimes(1))
  expect(worker.dispatch.mock.calls[0]![0]).toEqual({ ...pause, runId, workerId, checkpointId, from: 'Running', verb: 'pause' })
  expect(db.isTransaction).toBe(false)
  const replay = await send('pause', { ...pause, replayKey: pause.replayKey.toUpperCase() })
  expect(replay.statusCode).toBe(503)
  expect(replay.json()).toMatchObject({ id: runId, status: 'Requested', version: 3 })
  expect(replay.json().control).toEqual({ verb: 'pause', replayKey: pause.replayKey })
  const read = async () => (await app.inject({ url: `${url}/${runId}`, headers })).json()
  const requested = await read()
  expect(requested.run.status).toBe('Acknowledged') // start only
  expect(requested.controls).toEqual({ runId, version: 3, latest: { ...replay.json().control, status: 'Requested' } })
  expect((await send('cancel', control(3))).statusCode).toBe(409)
  expect((await send('pause', pause, other.runId)).statusCode).toBe(409)
  const conflict = await send('cancel', pause)
  expect(conflict.statusCode).toBe(409)
  expect(conflict.json()).toEqual({ error: 'Conflicting or unavailable control' })
  expect((await send('pause', { ...pause, version: 3 })).statusCode).toBe(409)
  complete()
  const paused = await pending
  expect(paused.statusCode).toBe(200)
  expect(paused.json()).toMatchObject({ version: 4, status: 'Acknowledged', control: { state: 'Paused' } })
  expect(paused.body).not.toContain(workerId)
  expect(paused.body).not.toContain(checkpointId)
  expect((await read()).controls).toEqual({ runId, version: 4, latest: { ...paused.json().control, status: 'Acknowledged' },
    verified: { state: 'Paused', canPause: false } })
  expect((await send('pause', control(4))).statusCode).toBe(409)
  expect((await send('resume', control(4))).json()).toMatchObject({ version: 6, control: { state: 'Running' } })
  expect((await read()).controls.verified).toEqual({ state: 'Running', canPause: true })
  const cancel = control(6)
  expect((await send('cancel', cancel)).json()).toMatchObject({ version: 8, control: { state: 'Cancelled' } })
  const cancelled = { runId, version: 8, latest: { verb: 'cancel', replayKey: cancel.replayKey, status: 'Acknowledged', state: 'Cancelled' } }
  expect((await read()).controls).toEqual(cancelled)
  expect((await send('pause', control(8))).statusCode).toBe(409)
  expect(db.prepare('SELECT version FROM runs WHERE id = ?').get(other.runId)).toEqual({ version: 2 })
  expect(db.prepare('SELECT step, kind FROM events WHERE run_id = ? ORDER BY sequence').all(runId)).toEqual(
    ['pause', 'resume', 'cancel'].flatMap(step => [{ step, kind: 'Requested' }, { step, kind: 'Acknowledged' }]))
  await app.close()
  worker.verified.clear()
  const reopened = await setup(undefined, openLedger(directory), worker)
  const old = await reopened.app.inject({ method: 'POST', url: `${url}/${runId}/pause`, headers: reopened.headers, payload: pause })
  expect(old.json()).toEqual(paused.json())
  const prior = await reopened.app.inject({ url: receiptPath(runId, pause), headers: reopened.headers })
  expect(prior.json()).toEqual({ ...pause, runId, startKey: paused.json().replayKey, verb: 'pause', status: 'Acknowledged' })
  expect((await reopened.app.inject({ url: `${url}/${runId}`, headers: reopened.headers })).json().controls).toEqual(cancelled)
  expect(worker.dispatch).toHaveBeenCalledTimes(3)
})

it('holds lost, invalid and cross-run receipts without exposing worker output or sending again after restart', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'og-unconfirmed-'))
  onTestFinished(() => rmSync(directory, { recursive: true, force: true }))
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, openLedger(directory), worker)
  const held = []
  for (const change of [null, { runId: randomUUID() }, { workerId: randomUUID() }, { checkpointId: randomUUID() },
    { version: 3 }, { verb: 'cancel' }, { replayKey: randomUUID() }, { state: 'Running' }, { status: 'Requested' },
    { message: 'private-fixture' }]) {
    const proof = seedWorker(db, worker)
    const path = `${url}/${proof.runId}/pause`
    const payload = control()
    worker.dispatch.mockImplementationOnce(async command => {
      if (!change) throw new Error('private-fixture')
      return { ...worker.acknowledge(command), ...change } as Receipt
    })
    const response = await app.inject({ method: 'POST', url: path, headers, payload })
    expect(response.statusCode).toBe(503)
    expect(response.json()).toMatchObject({ status: 'Requested', version: 3 })
    expect(response.body).not.toContain('private-fixture')
    held.push({ path, payload, view: response.json() })
  }
  expect(db.prepare(`SELECT count(*) AS n FROM receipts`).get()?.n).toBe(held.length) // only fixture starts
  await app.close()
  const reopened = await setup(undefined, openLedger(directory), worker)
  for (const { path, payload, view } of held) {
    const send = (payload: object) => reopened.app.inject({ method: 'POST', url: path, headers: reopened.headers, payload })
    const read = await reopened.app.inject({ url: `${url}/${view.id}`, headers: reopened.headers })
    expect(read.json().controls).toEqual({ runId: view.id, version: 3, latest: { ...view.control, status: 'Requested' } })
    expect((await send(payload)).json()).toEqual(view)
    expect((await send(control(3))).statusCode).toBe(409)
  }
  expect(worker.dispatch).toHaveBeenCalledTimes(held.length)
})

it('times out an unresponsive control and ignores its late exact receipt without redispatch', async () => {
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, undefined, worker)
  const { runId } = seedWorker(db, worker)
  const path = `${url}/${runId}`
  const pause = control()
  const send = (payload = pause) => app.inject({ method: 'POST', url: `${path}/pause`, headers, payload })
  let started!: () => void
  const dispatched = new Promise<void>(resolve => { started = resolve })
  let complete!: (receipt: Receipt) => void
  const late = new Promise<Receipt>(resolve => { complete = resolve })
  worker.dispatch.mockImplementationOnce(() => { started(); return late })
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  try {
    let settled = false
    const request = send().then(response => { settled = true; return response })
    await dispatched
    const [command, signal] = worker.dispatch.mock.calls[0]!
    await vi.advanceTimersByTimeAsync(3999)
    expect(signal.aborted).toBe(false)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    expect(signal.reason.name).toBe('TimeoutError')
    const held = await request
    expect(held.statusCode).toBe(503)
    expect(held.json()).toMatchObject({ id: runId, status: 'Requested', version: 3 })
    expect(held.json().control).toEqual({ verb: 'pause', replayKey: pause.replayKey })

    // Even the worker's verified map now points at the matching Paused receipt.
    complete(worker.acknowledge(command))
    await vi.advanceTimersByTimeAsync(4000)
    const snapshot = await app.inject({ url: path, headers })
    expect(snapshot.json().controls).toEqual({ runId, version: 3, latest: { ...held.json().control, status: 'Requested' } })
    expect(snapshot.body).not.toContain('Paused')
    expect((await app.inject({ url: receiptPath(runId, pause), headers })).statusCode).toBe(404)
    expect((await send()).json()).toEqual(held.json())
    expect((await send(control(3))).statusCode).toBe(409)
    expect(worker.dispatch).toHaveBeenCalledTimes(1)
    expect(db.prepare(`SELECT state FROM effect_intents WHERE action = 'pause'`).get()).toEqual({ state: 'Requested' })
    expect(db.prepare('SELECT count(*) AS n FROM receipts').get()?.n).toBe(1) // only the start
    expect(db.prepare('SELECT step, kind FROM events').all()).toEqual([{ step: 'pause', kind: 'Requested' }])
  } finally {
    vi.useRealTimers()
  }
})

it('rolls back a failed reservation before sending and holds a failed receipt commit', async () => {
  const worker = fakeWorker()
  const { app, db, headers } = await setup(undefined, undefined, worker)
  const { runId } = seedWorker(db, worker)
  const payload = control()
  const send = () => app.inject({ method: 'POST', url: `${url}/${runId}/cancel`, headers, payload })
  db.exec(`CREATE TRIGGER fail BEFORE INSERT ON audits BEGIN SELECT RAISE(ABORT, 'fixture'); END`)
  expect((await send()).statusCode).toBe(503)
  expect(worker.dispatch).not.toHaveBeenCalled()
  db.exec(`DROP TRIGGER fail; CREATE TRIGGER fail BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'fixture'); END`)
  const held = await send()
  expect(held.json()).toMatchObject({ status: 'Requested', version: 3 })
  expect((await send()).json()).toEqual(held.json())
  expect(db.prepare('SELECT kind FROM events').all()).toEqual([{ kind: 'Requested' }])
  expect(worker.dispatch).toHaveBeenCalledTimes(1)
})
