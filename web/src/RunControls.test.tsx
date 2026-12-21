// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { target, type Run } from '../../server/src/run-contract'
import { App } from './App'

const run: Run = { ...target, id: randomUUID(), replayKey: randomUUID(), version: 2, status: 'Acknowledged',
  createdAt: '2026-01-01T00:00:00.000Z', limits: { minutes: 30, costCents: 100, maxFixes: 1 } }
const api = `/api/runs/${run.id}`
const running = { state: 'Running', canPause: true }
const button = (name: string) => screen.getByRole('button', { name })
const advance = async (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const posts = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')
const marker = `open-guard:pending-control:${run.id}`
const prior = `${api}/control-receipt?verb=pause&version=2&replayKey=`
const lookups = () => vi.mocked(fetch).mock.calls.filter(([path]) => String(path).includes('/control-receipt'))
const mount = () => render(<StrictMode><App /></StrictMode>)

function fixture() {
  const fake = { version: 2, controls: { verified: running } as object, fail: false, lost: false,
    receipt: vi.fn<() => Response | Promise<Response>>(() => new Response(null, { status: 404 })) }
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (path === '/api/session') return Response.json({ unlocked: true, csrf: 'fixture', serverNow: 1, expiresAt: 3600001 })
    if (init?.method === 'POST') {
      const { replayKey, version } = JSON.parse(String(init.body))
      const verb = path.split('/').at(-1)!
      if (fake.lost) throw new Error('lost before reservation')
      const state = verb === 'pause' ? 'Paused' : verb === 'resume' ? 'Running' : 'Cancelled'
      fake.version = version + 2
      fake.controls = { latest: { verb, replayKey, status: 'Acknowledged', state },
        verified: state === 'Cancelled' ? undefined : { state, canPause: state === 'Running' } }
      throw new Error('lost after commit')
    }
    if (path === `${api}/events?cursor=0`) return Response.json({ runId: run.id, events: [], nextCursor: 0 })
    if (path.startsWith(`${api}/control-receipt?`)) return fake.receipt()
    if (path !== api || fake.fail) return new Response(null, { status: 503 })
    return Response.json({ run: { ...run, version: fake.version }, events: [], log: '', crew: [],
      controls: { runId: run.id, version: fake.version, ...fake.controls } })
  }))
  return fake
}

beforeEach(() => {
  vi.useFakeTimers()
  history.replaceState(null, '', `/runs/${run.id}`)
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  sessionStorage.clear()
  history.replaceState(null, '', '/')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function review(name: string) {
  const opener = button(name)
  opener.focus()
  fireEvent.click(opener)
  const dialog = screen.getByRole('dialog', { name: `${name}?` })
  const safe = within(dialog).getByRole('button', { name: name === 'Cancel run' ? 'Keep run' : 'Back' })
  expect(document.activeElement).toBe(safe)
  return { dialog, opener, confirm: within(dialog).getByRole('button', { name }) }
}

const reason = 'Omega has no guarded control call in this build'
const limited = { headers: { 'Open-Guard-Control-Limit': 'no-guarded-call' } }

it.each(['Blocked', 'Requested', 'Acknowledged'])('explains unavailable controls without treating %s as worker state', async status => {
  const saved = vi.spyOn(Storage.prototype, 'setItem')
  vi.stubGlobal('fetch', vi.fn(async (path: string) => {
    if (path === '/api/session') return Response.json({ unlocked: true, csrf: 'fixture', serverNow: 1, expiresAt: 3600001 })
    if (path === api) return Response.json({ run: { ...run, status }, events: [], log: '', crew: [] }, limited)
    if (path === `${api}/events?cursor=0`) return Response.json({ runId: run.id, events: [], nextCursor: 0 })
    throw new Error('Unexpected request')
  }))
  mount()
  await advance()
  const region = within(screen.getByRole('region', { name: 'Run controls' }))
  expect(region.getByText(reason)).toBeTruthy()
  expect(region.getByText(/No current worker state/)).toBeTruthy()
  expect(screen.getByText(status)).toBeTruthy()
  for (const name of ['Pause run', 'Resume run', 'Cancel run']) {
    const action = region.getByRole('button', { name, description: reason })
    expect(action.matches('button:disabled')).toBe(true)
    fireEvent.click(action)
    expect(screen.queryByRole('dialog')).toBeNull()
  }
  await advance(4000)
  expect(posts()).toHaveLength(0)
  expect(lookups()).toHaveLength(0)
  expect(saved).not.toHaveBeenCalled()
})

it('rejects an injected capability on a read-only snapshot or a subsequent poll', async () => {
  const fake = fixture()
  const data = { run, events: [], log: '', crew: [] }
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ unlocked: true, csrf: 'fixture', serverNow: 1, expiresAt: 3600001 }))
    .mockResolvedValueOnce(Response.json({ ...data, controls: { runId: run.id, version: 2, ...fake.controls } }, limited))
    .mockResolvedValueOnce(Response.json({ ...data, run: { ...run, status: 'Requested', version: 1 } }, limited))
  mount()
  await advance()
  expect(screen.getByRole('alert').textContent).toContain('Could not load')
  fireEvent.click(button('Retry'))
  await advance(2000)
  expect(screen.getByRole('alert').textContent).toContain('out of date')
  expect(screen.getByText(reason)).toBeTruthy()
  expect(button('Pause run').matches(':disabled')).toBe(true)
  expect(posts()).toHaveLength(0)
})

it.each([320, 1440])('reviews exact controls, dismisses safely and reconciles lost responses at %i', async width => {
  vi.stubGlobal('innerWidth', width)
  fixture()
  mount()
  await advance()
  expect(screen.queryByText('Acknowledged')).toBeNull()
  expect(screen.getByText('Test fixture only.')).toBeTruthy()
  expect(screen.queryByText(reason)).toBeNull()
  expect(screen.queryByText('Resume run')).toBeNull()
  const { dialog, opener, confirm } = review('Cancel run')
  expect(dialog.textContent).toContain('Prior drafts remain')
  expect(confirm.hasAttribute('data-slot')).toBe(false)
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
  await advance()
  expect(document.activeElement).toBe(opener)
  expect(posts()).toHaveLength(0)
  for (const [name, state] of [['Pause run', 'Run paused.'], ['Resume run', 'Run resumed.'], ['Cancel run', 'Run cancelled.']] as const) {
    const action = review(name).confirm
    fireEvent.click(action)
    fireEvent.click(action)
    await advance()
    expect(screen.getByRole('status').textContent).toContain(state)
    expect(sessionStorage.getItem(marker)).toBeNull()
  }
  expect(lookups()).toHaveLength(0)
  expect(posts().map(([path]) => path)).toEqual(['pause', 'resume', 'cancel'].map(verb => `${api}/${verb}`))
  expect(posts().map(([, init]) => JSON.parse(String(init?.body)).version)).toEqual([2, 4, 6])
  for (const [, init] of posts()) expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error',
    headers: { 'X-CSRF-Token': 'fixture', 'Content-Type': 'application/json' } })
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  const count = vi.mocked(fetch).mock.calls.length
  await advance(6000)
  expect(fetch).toHaveBeenCalledTimes(count)
})

it('holds the same command across an old read, reload, Requested and unrelated acknowledgements', async () => {
  const fake = fixture()
  fake.lost = true
  const first = mount()
  await advance()
  fireEvent.click(review('Pause run').confirm)
  await advance()
  const { replayKey } = JSON.parse(String(posts()[0]![1]!.body))
  const latest = { verb: 'pause', replayKey, status: 'Requested' }
  const held = () => {
    expect(screen.getByText(/Pause: Requested/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
    expect(sessionStorage.getItem(marker)).toContain(replayKey)
    expect(document.body.textContent).not.toContain(replayKey)
    expect(posts()).toHaveLength(1)
  }
  held()
  first.unmount()
  mount()
  await advance()
  held()
  fake.version = 3
  fake.controls = { latest }
  fireEvent.click(button('Refresh status'))
  await advance()
  held()
  fake.version = 4
  const ack = { ...latest, status: 'Acknowledged', state: 'Paused' }
  for (const change of [{ replayKey: randomUUID() }, { verb: 'cancel', state: 'Cancelled' }, { state: 'Running' }]) {
    fake.controls = { latest: { ...ack, ...change } }
    await advance(2000)
    held()
    expect(screen.queryByText(/Run paused/)).toBeNull()
  }
  fake.controls = { latest: ack, verified: { state: 'Paused', canPause: false } }
  fireEvent.click(button('Retry'))
  await advance()
  expect(button('Resume run')).toBeTruthy()
  expect(sessionStorage.getItem(marker)).toBeNull()
  expect(posts()).toHaveLength(1)
})

async function failReadback() {
  const confirm = review('Pause run').confirm
  vi.spyOn(Storage.prototype, 'getItem').mockReturnValueOnce(null)
    .mockImplementationOnce(() => { throw new Error('private') })
  fireEvent.click(confirm)
  await advance()
  const value = sessionStorage.getItem(marker)!
  expect(JSON.parse(value)).toEqual({ runId: run.id, startKey: run.replayKey, version: 2, verb: 'pause', replayKey: expect.any(String) })
  expect(screen.getByRole('alert').textContent).toContain('Could not verify tab storage')
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  expect(posts()).toHaveLength(0)
  return value
}

it('recovers only the never-sent control after failed verification and transient removal failure on read-only Retry', async () => {
  fixture()
  mount()
  await advance()
  const saved = await failReadback()
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  fireEvent.click(button('Retry'))
  await advance()
  expect(sessionStorage.getItem(marker)).toBe(saved)
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  expect(screen.queryByText(/Pause: Requested/)).toBeNull()
  fireEvent.click(button('Retry'))
  await advance()
  expect(sessionStorage.getItem(marker)).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  review('Pause run')
  expect(posts()).toHaveLength(0)
  expect(lookups()).toHaveLength(0)
  expect(vi.mocked(fetch).mock.calls.filter(([path]) => path === api)).toHaveLength(3)
})

it('does not clear or overwrite a different marker, and never infers never-sent proof after reload', async () => {
  fixture()
  const page = mount()
  await advance()
  const saved = await failReadback()
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  for (const change of [{ verb: 'cancel' }, { version: 4 }, { replayKey: randomUUID() }, { startKey: randomUUID() }, { runId: randomUUID() }]) {
    const replacement = JSON.stringify({ ...JSON.parse(saved), ...change })
    sessionStorage.setItem(marker, replacement)
    fireEvent.click(button('Retry'))
    await advance()
    expect(sessionStorage.getItem(marker)).toBe(replacement)
    expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  }
  page.unmount()
  sessionStorage.setItem(marker, saved)
  mount()
  await advance(4000)
  expect(screen.getByText(/Pause: Requested/)).toBeTruthy()
  expect(sessionStorage.getItem(marker)).toBe(saved)
  expect(remove).not.toHaveBeenCalled()
  expect(posts()).toHaveLength(0)
  expect(lookups()).toHaveLength(0)
})

const pause = { runId: run.id, startKey: run.replayKey, verb: 'pause', version: 2, replayKey: randomUUID() }
const refusal = { error: 'Control not reserved', control: pause }

async function postPause(status: number, body: object) {
  fixture()
  mount()
  await advance()
  vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(pause.replayKey)
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(body, { status }))
  fireEvent.click(review('Pause run').confirm)
  await advance()
  const saved = sessionStorage.getItem(marker)!
  expect(JSON.parse(saved)).toEqual(pause)
  return saved
}

it.each([[409, refusal], [422, { error: 'Invalid control request' }]] as const)(
  'recovers a refused control (%i) after removal fails with a read-only Retry', async (status, body) => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
    await postPause(status, body)
    expect(screen.getByText(/Could not verify tab storage/)).toBeTruthy()
    expect(screen.queryByText(/Pause: Requested/)).toBeNull()
    expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
    fireEvent.click(button('Retry'))
    await advance()
    expect(sessionStorage.getItem(marker)).toBeNull()
    expect(button('Pause run')).toBeTruthy()
    expect(vi.mocked(fetch).mock.calls.filter(([path]) => path === api)).toHaveLength(2)
    expect(lookups()).toHaveLength(0)
    expect(posts()).toHaveLength(1)
  })

it('retains guard refusal proof across re-unlock but never removes a competing marker', async () => {
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  const saved = await postPause(403, { error: 'Request denied' })
  expect(screen.getByText(/Access denied/)).toBeTruthy()
  const other = JSON.stringify({ ...pause, verb: 'cancel' })
  sessionStorage.setItem(marker, other)
  fireEvent.click(button('Check again'))
  await advance()
  expect(sessionStorage.getItem(marker)).toBe(other)
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  sessionStorage.setItem(marker, saved)
  fireEvent.click(button('Retry'))
  await advance()
  expect(sessionStorage.getItem(marker)).toBeNull()
  expect(button('Pause run')).toBeTruthy()
  expect(posts()).toHaveLength(1)
})

it.each([
  [409, { error: 'Conflicting or unavailable control' }],
  [409, { ...refusal, control: { ...pause, replayKey: randomUUID() } }],
  [422, { error: 'Invalid control request', extra: true }],
  [503, refusal],
] as const)('keeps an ambiguous control (%i, case %#) on hold through status reads', async (status, body) => {
  const remove = vi.spyOn(Storage.prototype, 'removeItem')
  const saved = await postPause(status, body)
  fireEvent.click(button('Refresh status'))
  await advance(4000)
  expect(sessionStorage.getItem(marker)).toBe(saved)
  expect(remove).not.toHaveBeenCalled()
  expect(screen.getByText(/Pause: Requested/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  expect(posts()).toHaveLength(1)
})

const pauseAck = (replayKey: string) => ({ runId: run.id, startKey: run.replayKey, verb: 'pause', version: 2, replayKey, status: 'Acknowledged' })
const resumed = () => ({ verified: running, latest: { verb: 'resume', replayKey: randomUUID(), status: 'Acknowledged', state: 'Running' } })

it.each(['original', 'observing'])('skips the Pause ACK and retains the authoritative v6 Resume in the %s tab', async tab => {
  const fake = fixture()
  const original = tab === 'original'
  let replayKey: string = randomUUID()
  if (!original) {
    fake.version = 3
    fake.controls = { latest: { verb: 'pause', replayKey, status: 'Requested' } }
  }
  mount()
  await advance()
  if (original) {
    // Interleave the other tab's Resume before the lost POST's very first detail GET.
    fake.lost = true
    fireEvent.click(review('Pause run').confirm)
    replayKey = JSON.parse(String(posts()[0]![1]!.body)).replayKey
    expect(sessionStorage.getItem(marker)).toContain(replayKey)
  } else {
    expect(screen.getByText(/Pause: Requested/)).toBeTruthy()
    expect(sessionStorage.getItem(marker)).toBeNull()
  }
  fake.version = 6
  fake.controls = resumed()
  fake.receipt.mockImplementation(() => Response.json(pauseAck(replayKey)))
  await advance(original ? 0 : 2000)
  expect(screen.getByText('Version 6')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Run resumed. Worker state: Running')
  expect(button('Pause run')).toBeTruthy()
  expect(screen.queryByText('Resume run')).toBeNull()
  expect(sessionStorage.getItem(marker)).toBeNull()
  await advance(4000)
  expect(lookups()).toHaveLength(1)
  const [path, init] = lookups()[0]!
  expect(path).toBe(prior + replayKey)
  expect(init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' })
  expect(init?.method).toBeUndefined()
  expect(posts()).toHaveLength(original ? 1 : 0)
})

it('does not release on a later version, missing or mismatched proof, or use an old ACK as a capability', async () => {
  const fake = fixture()
  fake.lost = true
  mount()
  await advance()
  fireEvent.click(review('Pause run').confirm)
  await advance()
  const saved = sessionStorage.getItem(marker)!
  const ack = pauseAck(JSON.parse(saved).replayKey)
  expect(lookups()).toHaveLength(0)
  fake.version = 6
  const current = resumed()
  fake.controls = current
  for (const change of [null, { runId: randomUUID() }, { startKey: randomUUID() }, { verb: 'resume' },
    { version: 4 }, { replayKey: randomUUID() }, { status: 'Requested' }, { extra: 'private' }]) {
    if (change) fake.receipt.mockReturnValueOnce(Response.json({ ...ack, ...change }))
    await advance(2000)
    expect(screen.getByText(/Pause: Requested/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
    expect(screen.queryByText(/Run not found/)).toBeNull()
    expect(sessionStorage.getItem(marker)).toBe(saved)
  }
  fake.controls = { latest: current.latest }
  fake.receipt.mockReturnValueOnce(Response.json(ack))
  fireEvent.click(button('Retry'))
  await advance()
  expect(sessionStorage.getItem(marker)).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Run resumed. Current worker state unknown.')
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  expect(posts()).toHaveLength(1)
})

it('transfers an exact prior hold to the superseding Requested command, not to its assumed outcome', async () => {
  const fake = fixture()
  const key = randomUUID()
  const next = { verb: 'resume', replayKey: randomUUID(), status: 'Requested' }
  fake.version = 3
  fake.controls = { latest: { verb: 'pause', replayKey: key, status: 'Requested' } }
  mount()
  await advance()
  fake.version = 5
  fake.controls = { latest: next }
  fake.receipt.mockReturnValueOnce(Response.json(pauseAck(key)))
  await advance(6000)
  expect(screen.getByText(/Resume: Requested/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  expect(lookups()).toHaveLength(1)
  expect(posts()).toHaveLength(0)
})

it('closes a stale review, requires exact capability and never treats a start as worker state', async () => {
  const fake = fixture()
  mount()
  await advance()
  review('Pause run')
  fake.fail = true
  await advance(2000)
  expect(screen.queryByRole('dialog')).toBeNull()
  fake.fail = false
  for (const controls of [{}, { runId: randomUUID(), verified: running }, { version: 4, verified: running }]) {
    fake.controls = controls
    await advance(2000)
    expect(screen.queryByRole('button', { name: /run$/i })).toBeNull()
  }
  fake.controls = { verified: { ...running, canPause: false } }
  await advance(2000)
  expect(button('Cancel run')).toBeTruthy()
  expect(screen.queryByText('Pause run')).toBeNull()
  expect(posts()).toHaveLength(0)
})
