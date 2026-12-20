import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished, vi } from 'vitest'
import { buildServer } from '../src/app.js'
import { createLedger, openLedger } from '../src/ledger.js'
import type { EchoResult, StartEcho } from '../src/omega.js'
import { createOwner } from '../src/owner.js'
import { listSize, maxCostCents, maxMinutes, startRun, type Run } from '../src/run-contract.js'

const url = '/api/runs'
const limits = { minutes: 30, costCents: 100, maxFixes: 1 }
const input = { fork: 'Vaibhav91one/botui', base: 'main', limits, replayKey: randomUUID() }
const accepted = { status: 'Acknowledged', id: 'echo-1' } as const

async function setup(start?: StartEcho, db = new DatabaseSync(':memory:')) {
  let now = Date.now()
  const app = buildServer(createOwner('fixture', () => now), db, start)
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
  return { app, db, headers, challenge, list, post, expire: () => { now += 8 * 3600_000 } }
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
  expect((await read(`${url}?replayKey=${input.replayKey.toUpperCase()}`)).json()).toEqual({ runs: [first] })
  expect((await read(`${url}?replayKey=${randomUUID()}`)).json()).toEqual({ runs: [] })
  expire()
  expect((await read()).statusCode).toBe(401)
  expect(changes()).toBe(before)
  expect(start).toHaveBeenCalledTimes(listSize + 1)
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
