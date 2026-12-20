import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { echoClient } from '../src/omega.js'

const runId = randomUUID()
const synthetic = randomUUID()
const ack = {
  id: 'echo_123', status: 'succeeded', entryId: 'open-guard-echo', model: { effective: 'echo' },
  metadata: { openGuardRunId: runId },
}

async function fixture(answer: (response: ServerResponse) => void) {
  const calls: object[] = []
  const directory = mkdtempSync(join(tmpdir(), 'og-echo-'))
  const path = join(directory, 'synthetic')
  writeFileSync(path, synthetic + '\n', { mode: 0o600 })
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const chunk of request) body += chunk
    calls.push({
      url: request.url, method: request.method, authorized: request.headers.authorization === `Bearer ${synthetic}`,
      idempotency: request.headers['idempotency-key'], body: JSON.parse(body),
    })
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    answer(response)
  })
  onTestFinished(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected test listener')
  const start = echoClient(path, address.port)
  return { path, port: address.port, calls, dispatch: () => start(runId, Date.now() + 60_000) }
}

it('sends exactly one authenticated, pinned echo start and projects only the matching acknowledgment', async () => {
  const { calls, dispatch } = await fixture(response => response.end(JSON.stringify({ ...ack, output: synthetic })))
  expect(await dispatch()).toEqual({ status: 'Acknowledged', id: ack.id })
  expect(calls).toEqual([{
    method: 'POST', url: '/studio/v1/runs', authorized: true, idempotency: runId,
    body: { entry: 'open-guard-echo', model: 'echo', preset: null, input: { message: 'ping' }, durability: 'sync', metadata: ack.metadata },
  }])
})

it('does not send without a private token file or after the time limit', async () => {
  const { path, dispatch, port, calls } = await fixture(response => response.end())
  for (const file of [undefined, 'relative', path + '.missing']) {
    expect(await echoClient(file, port)(runId, Date.now() + 1000)).toEqual({ status: 'Blocked' })
  }
  expect(await echoClient(path, port)(runId, Date.now() - 1)).toEqual({ status: 'Blocked' })
  for (const text of ['', 'two\nlines', 'a'.repeat(4097)]) {
    writeFileSync(path, text)
    expect(await dispatch()).toEqual({ status: 'Blocked' })
  }
  writeFileSync(path, synthetic)
  chmodSync(path, 0o644)
  expect(await dispatch()).toEqual({ status: 'Blocked' })
  expect(calls).toHaveLength(0)
})

it.each([
  { ...ack, status: 'running' }, { ...ack, status: 'failed' }, { ...ack, entryId: 'other' },
  { ...ack, model: { effective: 'other' } }, { ...ack, metadata: {} }, { ...ack, metadata: { openGuardRunId: randomUUID() } },
  { ...ack, id: synthetic }, { ...ack, id: '' }, { ...ack, output: 'a'.repeat(65536) }, { error: synthetic },
])('holds an unconfirmed or mismatched receipt without reflecting the response (#%#)', async body => {
  const { dispatch, calls } = await fixture(response => response.end(JSON.stringify(body)))
  expect(await dispatch()).toEqual({ status: 'Requested' })
  expect(calls).toHaveLength(1)
})

it.each([307, 401, 503])('does not follow a redirect, expose errors or repeat after HTTP %i', async status => {
  const { dispatch, calls } = await fixture(response => {
    response.writeHead(status, { Location: '/other' })
    response.end(synthetic)
  })
  expect(await dispatch()).toEqual({ status: 'Requested' })
  expect(calls).toHaveLength(1)
})

it('treats a lost reply as uncertain, never as refusal or success', async () => {
  const { dispatch, calls } = await fixture(response => response.destroy())
  expect(await dispatch()).toEqual({ status: 'Requested' })
  expect(calls).toHaveLength(1)
})
