import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { echoReader, type ReadEcho } from '../src/omega.js'
import { readOmegaSnapshot } from '../src/omega-snapshot.js'

const runId = randomUUID()
const synthetic = randomUUID()
const workerId = 'echo_123'
const path = `/studio/v1/runs/${workerId}`
const times = { startedAt: '2026-01-01T10:00:00.000Z', endedAt: '2026-01-01T10:00:02.000Z' }
const ask = (id: string) => ({ callId: id, toolName: 'ask_agent', result: { text: synthetic },
  ask: { status: 'done', open: false, agentId: 'agent_private', runId: `child_${id}`, agentName: synthetic } })
const run = {
  id: workerId, traceId: 'trace-private', threadId: null, entryId: 'open-guard-echo', ...times,
  status: 'succeeded', model: { requested: 'echo', effective: 'echo', source: 'run' },
  metadata: { openGuardRunId: runId, extra: synthetic }, output: synthetic, steps: [{ output: synthetic }],
  askCalls: [ask('a'), ask('b'), { ...ask('c'), toolName: 'ask_agent_result' },
    { ...ask('d'), ask: { ...ask('d').ask, agentId: 'refused_agent', status: 'refused' } }],
}
const spans = ['run', 'step', 'model', 'tool'].map(kind => ({ kind, status: 'succeeded', ...times }))
const trace = { runId: workerId, traceId: run.traceId, events: 7,
  spans: spans.map(row => ({ ...row, id: `${row.kind}:${workerId}`, name: synthetic, detail: synthetic, nodeId: synthetic })) }
const snapshot = (read: ReadEcho) => readOmegaSnapshot(read, runId, workerId, () => true)

async function fixture(answer: (response: ServerResponse, index: number) => void) {
  const calls: object[] = []
  const directory = mkdtempSync(join(tmpdir(), 'og-read-'))
  const file = join(directory, 'synthetic')
  writeFileSync(file, synthetic, { mode: 0o600 })
  const server = createServer(async (request, response) => {
    let bytes = 0
    for await (const chunk of request) bytes += chunk.length
    calls.push({ method: request.method, path: request.url, bytes, peer: request.socket.localAddress,
      authorized: request.headers.authorization === `Bearer ${synthetic}`, accept: request.headers.accept,
      writeKey: request.headers['idempotency-key'], cookie: request.headers.cookie })
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('X-Private', synthetic)
    answer(response, calls.length)
  })
  onTestFinished(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected loopback listener')
  return { read: echoReader(file, address.port), port: address.port, calls }
}

it('makes only two exact loopback GETs, returning technical metadata and distinct completed participants only', async () => {
  const { read, calls } = await fixture((res, index) => res.end(JSON.stringify(index === 1 ? run : trace)))
  expect(await snapshot(read)).toStrictEqual({ runId, status: 'succeeded', ...times, steps: 1,
    crew: { participants: 1, completedCalls: 2 }, trace: { events: 7, spans } })
  expect(calls).toStrictEqual([path, `${path}/trace`].map(path => ({ method: 'GET', path, bytes: 0,
    peer: '127.0.0.1', authorized: true, accept: 'application/json', writeKey: undefined, cookie: undefined })))
})

it('never sends to a supplied path, origin, or without a configured token', async () => {
  const { read, calls, port } = await fixture(res => res.end())
  for (const id of ['../other', '//other.invalid', 'x?include=request', 'x%2fother', 'x\n', synthetic]) {
    expect(await readOmegaSnapshot(read, runId, id, () => true)).toBeNull()
  }
  expect(await snapshot(echoReader(undefined, port))).toBeNull()
  expect(calls).toEqual([])
})

it.each([
  { id: 'other' }, { entryId: 'other' }, { metadata: {} }, { metadata: { openGuardRunId: randomUUID() } },
  { model: { ...run.model, effective: 'other' } }, { model: { ...run.model, requested: 'other' } },
  { model: { ...run.model, source: 'preset' } }, { status: 'running' }, { endedAt: null },
  { endedAt: '2025-01-01T00:00:00Z' }, { traceId: '' }, { steps: Array(101).fill({}) },
])('stops before trace on mismatched or unverifiable run (#%#)', async change => {
  const read = vi.fn<ReadEcho>().mockResolvedValue({ ...run, ...change })
  expect(await snapshot(read)).toBeNull()
  expect(read).toHaveBeenCalledTimes(1)
})

it.each([
  { runId: 'other' }, { traceId: 'other' }, { events: -1 }, { events: 0 }, { spans: [] },
  { spans: [{ ...spans[0], kind: synthetic }] }, { spans: [{ ...spans[0], status: 'running' }] },
  { spans: [{ ...spans[0], endedAt: synthetic }] }, { spans: Array(101).fill(spans[0]) },
])('keeps only verified run data for invalid trace (#%#)', async change => {
  const read = vi.fn<ReadEcho>().mockResolvedValueOnce(run).mockResolvedValueOnce({ ...trace, ...change })
  expect(await snapshot(read)).toEqual({ runId, status: 'succeeded', ...times, steps: 1,
    crew: { participants: 1, completedCalls: 2 }, trace: null })
  expect(read).toHaveBeenCalledTimes(2)
})

it.each([undefined, [ask('a'), ask('a')], [{ ...ask('a'), ask: { ...ask('a').ask, runId: null } }],
  [{ ...ask('a'), ask: { ...ask('a').ask, agentId: '<label>' } }]])('never infers an empty roster from missing or invalid evidence (#%#)', async askCalls => {
  const read = vi.fn<ReadEcho>().mockResolvedValueOnce({ ...run, askCalls }).mockResolvedValueOnce(trace)
  expect(await snapshot(read)).toMatchObject({ crew: null, trace: { events: 7 } })
})

it.each(['redirect', 'error', 'oversize', 'invalid', 'wrong type', 'disconnect'])('does not follow or retry a %s response', async failure => {
  const { read, calls } = await fixture(res => {
    if (failure === 'redirect') res.writeHead(307, { Location: '/other' }).end(synthetic)
    if (failure === 'error') res.writeHead(503).end(synthetic)
    if (failure === 'invalid') res.end(synthetic)
    if (failure === 'wrong type') res.writeHead(200, { 'Content-Type': 'text/plain' }).end(JSON.stringify(run))
    if (failure === 'oversize') {
      res.write(' '.repeat(65536))
      res.end(JSON.stringify(run))
    }
    if (failure === 'disconnect') res.destroy()
  })
  expect(await snapshot(read)).toBeNull()
  expect(calls).toHaveLength(1)
})

it.each(['oversize', 'timeout', 'redirect'])('keeps the run but not the trace after %s, without a third request', async failure => {
  const { read, calls } = await fixture((res, index) => {
    if (index === 1) return res.end(JSON.stringify(run))
    if (failure === 'timeout') return res.write('{')
    if (failure === 'redirect') return res.writeHead(302, { Location: '/other' }).end()
    res.end(JSON.stringify({ ...trace, padding: 'x'.repeat(65536) }))
  })
  expect(await snapshot(read)).toMatchObject({ steps: 1, trace: null })
  expect(calls).toHaveLength(2)
})

it('aborts even an uncooperative first read and never follows its late reply', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  let finish!: (reply: unknown) => void
  const read = vi.fn<ReadEcho>(() => new Promise(resolve => { finish = resolve }))
  const response = snapshot(read)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await response).toBeNull()
  expect(read.mock.calls[0]![2].aborted).toBe(true)
  finish(run)
  await vi.advanceTimersByTimeAsync(1)
  expect(read).toHaveBeenCalledTimes(1)
})
