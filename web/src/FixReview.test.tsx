// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fixtureRunHeader, reviewWindowHeader } from '../../server/src/fix-review-contract'
import { target } from '../../server/src/run-contract'
import { App } from './App'

const runId = randomUUID(), fixId = randomUUID()
const path = `/runs/${runId}/fixes/${fixId}`
const api = `/api${path}`
const revision = { runId, fixId, head: 'c'.repeat(40), intentId: 2, version: 1 }
const patch = { runId, fork: target.fork, baseRef: target.base, baseSha: 'a'.repeat(40), patchDigest: 'b'.repeat(64),
  packageName: 'widget', fromVersion: '1.0.0', toVersion: '1.0.1' }
const gate = { kind: 'passed', observedAtMs: 100, analysis: { projectId: 'fixture-project-1', policyId: 'fixture-policy-1',
  analysisId: 'fixture-analysis-1', analyzedAtMs: 90 } }
const detail = { kind: 'detail', ...revision, gate, patch, receipt: null, historicalReceipt: null }
const saved = { ...revision, status: 'Recorded', decidedAtMs: 150, choice: 'reject', replayKey: randomUUID() }
const read = (change = {}) => Response.json({ ...detail, ...change }, { headers: { [reviewWindowHeader]: '1000' } })
const fail = (status: number) => new Response(null, { status })
const button = (name: string) => screen.getByRole('button', { name })
const advance = async (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
function setup(...responses: (Response | Promise<Response>)[]) {
  history.replaceState(null, '', path)
  const calls = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === '/api/session') return Response.json({ unlocked: true, csrf: 'fixture', serverNow: 1, expiresAt: 3600001 },
      { headers: { [fixtureRunHeader]: runId } })
    return responses.shift() ?? fail(init?.method === 'POST' ? 503 : 404)
  })
  vi.stubGlobal('fetch', calls)
  render(<StrictMode><App /></StrictMode>)
  return calls.mock.calls
}
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true }, close(this: HTMLDialogElement) { this.open = false },
  })
})
afterEach(() => {
  cleanup()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})
function confirm(name = 'Approve') {
  fireEvent.click(button(name))
  const dialog = within(screen.getByRole('dialog'))
  const input = dialog.getByRole('textbox')
  const submit = dialog.getByRole('button', { name: `${name} ${revision.head}` })
  fireEvent.click(submit)
  expect(document.activeElement).toBe(input)
  fireEvent.change(input, { target: { value: 'Reviewed locally' } })
  fireEvent.click(submit)
}

it('labels both versions outside the literal synthetic change', async () => {
  setup(read())
  await advance()
  const section = within(screen.getByRole('region', { name: 'Synthetic dependency change' }))
  expect(section.getAllByRole('term').map(el => el.textContent)).toEqual(['Before', 'After'])
  expect(section.getAllByRole('definition').map(el => el.textContent)).toEqual(['1.0.0', '1.0.1'])
  const diff = section.getByRole('region', { name: 'Dependency diff' })
  expect(diff.textContent).toBe('- widget@1.0.0\n+ widget@1.0.1')
  expect(diff.querySelector('dl')).toBeNull()
})

it('retires an open approval at expiry and rechecks only by GET', async () => {
  const calls = setup(read(), read({ gate: { kind: 'blocked' } }))
  await advance()
  expect(button('Approve').dataset.slot).toBe('button')
  fireEvent.click(button('Approve'))
  expect(document.activeElement).toBe(button('Back'))
  await advance(1000)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(button('Approve').matches(':disabled')).toBe(true)
  fireEvent.click(button('Recheck gate'))
  await advance()
  expect(button('Recheck gate').dataset.slot).toBe('button')
  expect(calls.slice(1).map(([path, options]) => [path, options?.method])).toEqual([[api, undefined], [api, undefined]])
})

it('requires fresh review after a conflict and keeps a historical rejection final on a later pass', async () => {
  const calls = setup(read({ gate: { kind: 'blocked' } }), fail(409), read({ version: 2, historicalReceipt: saved }))
  await advance()
  expect(button('Reject').className).toBe('destructive')
  confirm('Reject')
  await advance()
  expect(calls[2]?.[0]).toBe(`${api}/decision`)
  expect(JSON.parse(String(calls[2]?.[1]?.body))).toMatchObject({ ...revision, choice: 'reject', reason: 'Reviewed locally' })
  expect(new Headers(calls[2]?.[1]?.headers).get('X-CSRF-Token')).toBe('fixture')
  expect(screen.getByRole('alert').textContent).toContain('Review the refreshed')
  expect(screen.getByRole('status').textContent).toContain('earlier decision is final')
  expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull()
})

it.each(['Approve', 'Reject'])('holds %s after 409 across passing replays, older reads and repeated input until fresh proof', async action => {
  const same = () => read({ version: 2 })
  const calls = setup(same(), fail(409), same(), same(), read(), fail(503), same(),
    read({ version: 3, fixId: randomUUID() }), read({ version: 3, intentId: 3 }),
    read({ version: 3, patch: { ...patch, toVersion: '1.0.2' } }), Response.json({ ...detail, version: 3 }), read({ version: 3 }))
  await advance()
  const opener = button(action)
  fireEvent.click(opener)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Reviewed locally' } })
  const submit = button(`${action} ${revision.head}`)
  fireEvent.click(submit)
  fireEvent.click(submit)
  await advance()
  function held() {
    expect(screen.getByRole('status').textContent).toContain('Decisions are on hold')
    expect(screen.queryByText('Passed')).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /Approve|Reject|Retry|Check receipt/ })).toBeNull()
    expect(button('Recheck gate').dataset.slot).toBe('button')
  }
  held()
  fireEvent.click(opener)
  fireEvent.click(submit)
  fireEvent(window, new Event('focus'))
  fireEvent(document, new Event('visibilitychange'))
  await advance()
  held()
  for (let i = 0; i < 8; i++) {
    const check = button('Recheck gate')
    fireEvent.click(check)
    fireEvent.click(check)
    await advance()
    if (i < 7) held()
  }
  expect(button('Approve').dataset.slot).toBe('button')
  expect(button('Reject')).toBeTruthy()
  expect(screen.getByText('Version 3 · Intent 2')).toBeTruthy()
  expect(calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
  expect(calls.slice(3).filter(([url]) => url !== '/api/session').map(([url, init]) => [url, init?.method ?? 'GET']))
    .toEqual(Array(10).fill([api, 'GET']))
})

it.each(['receipt', 'fresh red gate'])('keeps a newer unavailable review on hold across reload until %s', async resolution => {
  const unavailable = { gate: { kind: 'blocked' } }
  const newer = { ...unavailable, version: 2 }
  const calls = setup(read(unavailable), fail(409), read(newer))
  await advance()
  function canReject() {
    expect(button('Recheck gate').dataset.slot).toBe('button')
    expect(button('Reject').className).toBe('destructive')
    expect(button('Approve').matches(':disabled')).toBe(true)
  }
  canReject()
  confirm('Reject')
  await advance()
  const key = `open-guard:pending-fix:${runId}`
  const { reason, ...binding } = JSON.parse(String(calls[2]?.[1]?.body))
  function held() {
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ ...binding, conflicted: true })
    expect(screen.getByText('Decision conflict on version 1.')).toBeTruthy()
    expect(screen.getByText('Unavailable').parentElement?.textContent).toContain('Version 2')
    expect(screen.getByRole('status').textContent).toContain('exact receipt or a newer review version with fresh, verified gate evidence')
    expect(screen.queryByRole('button', { name: /Approve|Reject|Retry|Check receipt/ })).toBeNull()
    expect(button('Recheck gate').dataset.slot).toBe('button')
  }
  expect(sessionStorage.getItem(key)).not.toContain(reason)
  held()
  cleanup()
  const receipt = { ...binding, status: 'Recorded', decidedAtMs: 200 }
  const reopened = setup(read(newer), resolution === 'receipt' ? read({ ...newer, historicalReceipt: receipt }) :
    read({ version: 3, gate: { ...gate, kind: 'red' } }))
  await advance()
  held()
  fireEvent.click(button('Recheck gate'))
  await advance()
  expect(sessionStorage.getItem(key)).toBeNull()
  if (resolution === 'receipt') {
    expect(screen.getByRole('status').textContent).toContain('earlier decision is final')
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull()
  } else {
    expect(screen.getByText('Failed')).toBeTruthy()
    canReject()
  }
  expect([...calls, ...reopened].filter(([url]) => url.startsWith(api)).map(([, init]) => init?.method ?? 'GET'))
    .toEqual(['GET', 'POST', 'GET', 'GET', 'GET'])
})

it('restores the conflicted binding on reopen and accepts an exact receipt without reopening the slot', async () => {
  const calls = setup(read(), fail(409), read())
  await advance()
  confirm()
  await advance()
  const { reason, ...binding } = JSON.parse(String(calls[2]?.[1]?.body))
  const marker = sessionStorage.getItem(`open-guard:pending-fix:${runId}`)
  expect(marker).toContain(binding.replayKey)
  expect(marker).not.toContain(reason)
  cleanup()
  const receipt = { ...binding, status: 'Recorded', decidedAtMs: 200 }
  const reopened = setup(read({ version: 2, head: 'd'.repeat(40) }), read(), read({ receipt }),
    read({ version: 2, historicalReceipt: receipt }), read({ version: 3 }))
  await advance()
  for (let i = 0; i < 4; i++) {
    expect(screen.queryByRole('button', { name: /Approve|Reject|Retry/ })).toBeNull()
    fireEvent.click(button('Recheck gate'))
    await advance()
    if (i === 0) expect(screen.getByRole('status').textContent).toContain('on hold')
    if (i === 1) expect(screen.getByRole('status').textContent).toContain('Approved')
    if (i >= 2) expect(screen.getByRole('status').textContent).toContain('earlier decision is final')
  }
  expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull()
  expect(reopened.some(([, init]) => init?.method === 'POST')).toBe(false)
})

it.each([429, 503, 200])('holds uncertain %i and recovers only the exact receipt, without a second POST', async code => {
  let resolve!: (r: Response) => void
  const late = new Promise<Response>(done => { resolve = done })
  const calls = setup(read(), code === 200 ? Response.json(saved) : fail(code), Response.json([saved, saved]), late)
  await advance()
  confirm()
  await advance()
  expect(screen.getByRole('status').textContent).toContain('Requested')
  const { reason, ...identity } = JSON.parse(String(calls[2]?.[1]?.body))
  expect(sessionStorage.getItem(`open-guard:pending-fix:${runId}`)).not.toContain(reason)
  fireEvent.click(button('Check receipt'))
  fireEvent.click(button('Check receipt'))
  resolve(Response.json({ ...identity, status: 'Recorded', decidedAtMs: 200 }))
  await advance()
  expect(screen.getByRole('status').textContent).toContain('Approved')
  expect(calls.filter(([, options]) => options?.method === 'POST')).toHaveLength(1)
  expect(calls.slice(3).every(([url]) => url.startsWith(`${api}/receipt?`) && url.includes(identity.replayKey))).toBe(true)
})

it('ignores a late exact POST after navigation and reconciles on reopen without repeating it', async () => {
  let resolve!: (r: Response) => void
  const late = new Promise<Response>(done => { resolve = done })
  const calls = setup(read(), late)
  await advance()
  confirm()
  await advance()
  const { reason, ...identity } = JSON.parse(String(calls[2]?.[1]?.body))
  expect(reason).toBe('Reviewed locally')
  const receipt = { ...identity, status: 'Recorded', decidedAtMs: 200 }
  cleanup()
  expect(calls[2]?.[1]?.signal?.aborted).toBe(true)
  resolve(Response.json(receipt))
  await advance()
  const key = `open-guard:pending-fix:${runId}`
  expect(sessionStorage.getItem(key)).toContain(identity.replayKey)
  const reopened = setup(read({ version: 2, historicalReceipt: receipt }))
  await advance()
  expect(screen.getByRole('status').textContent).toContain('earlier decision is final')
  expect(sessionStorage.getItem(key)).toBeNull()
  expect(reopened.some(([, options]) => options?.method === 'POST')).toBe(false)
})

it('discards the old confirmation and requires a new reason and key on a refreshed version', async () => {
  const calls = setup(read(), fail(409), read({ version: 2 }))
  await advance()
  confirm()
  await advance()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(calls.map(([path]) => path)).toEqual(['/api/session', api, `${api}/decision`, api])
  fireEvent.click(button('Approve'))
  const input = screen.getByRole<HTMLInputElement>('textbox')
  expect(input.value).toBe('')
  fireEvent.change(input, { target: { value: 'Reviewed again' } })
  fireEvent.click(button(`Approve ${revision.head}`))
  await advance()
  const first = JSON.parse(String(calls[2]?.[1]?.body))
  const next = JSON.parse(String(calls[4]?.[1]?.body))
  expect(next).toMatchObject({ ...revision, version: 2, choice: 'approve', reason: 'Reviewed again' })
  expect(next.replayKey).not.toBe(first.replayKey)
})

it.each([401, 403])('removes protected content after %i on receipt lookup', async code => {
  setup(read(), fail(503), fail(code))
  await advance()
  confirm()
  await advance()
  expect(location.pathname).toBe('/unlock')
  expect(document.body.textContent).not.toContain(revision.head)
})

it.each([{ receipt: saved, historicalReceipt: saved }, { patch: { ...patch, runId: randomUUID() } },
  { gate: { ...gate, observedAtMs: 20 } }, { fixId: randomUUID() }])('withholds decisions on inconsistent detail %#', async change => {
  setup(read(change))
  await advance()
  expect(screen.getByRole('alert')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull()
})
