// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { App } from './App'
import { Runs } from './Runs'

const run = {
  id: randomUUID(), replayKey: randomUUID(), status: 'Acknowledged', version: 2,
  createdAt: new Date().toISOString(), fork: 'Vaibhav91one/botui', base: 'main',
  limits: { minutes: 30, costCents: 125, maxFixes: 1 },
}
const button = (name: string) => screen.getByRole('button', { name })
const marker = 'open-guard:pending-start'
const exact = (key: string) => `/api/runs?replayKey=${key}`
const list = (...runs: object[]) => Response.json({ runs })
const disabled = () => button('Review limits').getAttribute('aria-disabled')

function memoryStorage(): Storage {
  const items = new Map<string, string>()
  return {
    get length() { return items.size },
    key: index => [...items.keys()][index] ?? null,
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => { items.set(key, value) },
    removeItem: key => { items.delete(key) },
    clear: () => items.clear(),
  }
}

let tab: Storage
let local: Storage
beforeEach(() => {
  tab = memoryStorage()
  local = memoryStorage()
  vi.stubGlobal('sessionStorage', tab)
  vi.stubGlobal('localStorage', local)
})

function renderRuns() {
  return render(<Runs csrf="fixture" loseAccess={vi.fn()}
    sessionSignal={new AbortController().signal} cleanupKey={{ current: null }} />)
}

async function confirm(user: ReturnType<typeof userEvent.setup>) {
  // jsdom does not implement native modal dialogs.
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true },
    close(this: HTMLDialogElement) { this.open = false },
  })
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })
  await user.type(screen.getByLabelText(/Time limit/), '30')
  await user.type(screen.getByLabelText(/Cost limit/), '1.25')
  await user.click(button('Review limits'))
  await user.click(button('Start run'))
}

function setup(...responses: Response[]) {
  const fetch = vi.fn(async () => responses.shift())
  vi.stubGlobal('fetch', fetch)
  renderRuns()
  return userEvent.setup()
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('distinguishes malformed initial data from an empty list and retries only the read', async () => {
  const user = setup(Response.json({ runs: [{ ...run, status: 'other' }] }), Response.json({ runs: [] }))
  expect(screen.getByText('Loading recent runs…')).toBeTruthy()
  await screen.findByText(/Could not load/)
  expect(screen.queryByText('No runs yet.')).toBeNull()
  expect(button('Review limits').getAttribute('aria-disabled')).toBe('true')
  await user.click(button('Retry'))
  await screen.findByText('No runs yet.')
  expect(button('Review limits').getAttribute('aria-disabled')).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([path, init]) => [path, init?.method])).toEqual([
    ['/api/runs', undefined], ['/api/runs', undefined],
  ])
})

it('keeps the last confirmed snapshot on older versions or an unavailable read', async () => {
  const good = () => Response.json({ runs: [run] })
  const user = setup(good(), Response.json({ runs: [{ ...run, version: 1, status: 'Requested' }] }),
    new Response('private provider detail', { status: 503 }), good())
  await screen.findByText('Acknowledged')
  await user.click(button('Refresh list'))
  await screen.findByText(/out of date/)
  await user.click(button('Retry'))
  expect(screen.queryByText('private provider detail')).toBeNull()
  expect(screen.queryByText('Requested')).toBeNull()
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(button('Review limits').getAttribute('aria-disabled')).toBe('true')
  await user.click(button('Retry'))
  expect(screen.queryByRole('alert')).toBeNull()
})

it('saves only the UUID before dispatch, keeps healthy rows on a miss and only reads after reload and Retry', async () => {
  let key = ''
  let saved = false
  let posts = 0
  let checks = 0
  const newer = { ...run, id: randomUUID(), replayKey: randomUUID(), status: 'Blocked' }
  vi.stubGlobal('fetch', vi.fn(async (path: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts++
      key = JSON.parse(String(init.body)).replayKey
      saved = tab.length === 1 && tab.getItem(marker) === key
      throw new Error('Interrupted before reservation')
    }
    if (path === exact(key)) {
      checks++
      return list()
    }
    if (path === '/api/runs') return !posts ? list() : !checks ? list(run) : list(newer, run)
    throw new Error('Unexpected request')
  }))
  const user = userEvent.setup()
  const page = renderRuns()
  await screen.findByText('No runs yet.')
  await confirm(user)
  await screen.findByText(/No receipt yet/)
  expect(saved).toBe(true)
  expect(local.length).toBe(0)
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(disabled()).toBe('true')
  page.unmount()
  renderRuns()
  await screen.findByText(/No receipt yet/)
  expect(screen.getByText('Blocked')).toBeTruthy()
  await user.click(button('Retry'))
  await user.click(button('Review limits'))
  expect(screen.getByText(/Retry only checks/)).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(disabled()).toBe('true')
  expect(tab.getItem(marker)).toBe(key)
  expect(document.body.textContent?.includes(key)).toBe(false)
  expect({ posts, checks }).toEqual({ posts: 1, checks: 3 })
})

it('verifies the exact receipt outside the latest 50 without replacing any recent rows', async () => {
  tab.setItem(marker, run.replayKey)
  const recent = Array.from({ length: 50 }, () => ({ ...run, id: randomUUID(), replayKey: randomUUID(), status: 'Blocked' }))
  setup(list(...recent), list(run))
  await screen.findByText(/Local echo acknowledged/)
  expect(screen.getAllByRole('listitem')).toHaveLength(50)
  expect(screen.queryByText(run.id)).toBeNull()
  expect(disabled()).toBe('false')
  expect(tab.getItem(marker)).toBeNull()
  expect(vi.mocked(fetch).mock.calls.map(([path, init]) => [path, init?.method, init?.cache])).toEqual([
    ['/api/runs', undefined, 'no-store'], [exact(run.replayKey), undefined, 'no-store'],
  ])
})

it('keeps an empty list healthy through a missing receipt and rejects inconsistent exact results', async () => {
  tab.setItem(marker, run.replayKey)
  const requested = { ...run, status: 'Requested' }
  const user = setup(list(), list(), list(), list(requested),
    list(), list({ ...run, replayKey: randomUUID() }), list(), list({ ...run, id: randomUUID(), version: 3 }),
    list(), list({ ...requested, version: 1 }), list(), list(run), list(), list({ ...run, version: 3 }))
  await screen.findByText(/No receipt yet/)
  expect(screen.queryByText('No runs yet.')).toBeNull()
  await user.click(button('Retry'))
  await screen.findByText(/Acknowledgment unknown/)
  for (const label of ['Refresh list', 'Retry', 'Retry', 'Retry']) {
    await user.click(button(label))
    expect(screen.getByText(/Could not verify the last start/)).toBeTruthy()
    expect(screen.queryByText(/Local echo acknowledged/)).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(tab.getItem(marker)).toBe(run.replayKey)
    expect(disabled()).toBe('true')
  }
  await user.click(button('Retry'))
  await screen.findByText(/Local echo acknowledged/)
  expect(disabled()).toBe('false')
  expect(tab.length).toBe(0)
})

it.each(['throws', 'silently fails'])('does not POST if saving the key %s; Retry is read-only', async failure => {
  const user = setup(list(), list())
  await screen.findByText('No runs yet.')
  vi.spyOn(tab, 'setItem').mockImplementationOnce(() => {
    if (failure === 'throws') throw new Error('fixture detail')
  })
  await confirm(user)
  await screen.findByText(/Could not save the start/)
  expect(screen.queryByText(/fixture detail/)).toBeNull()
  expect(disabled()).toBe('true')
  expect(fetch).toHaveBeenCalledTimes(1)
  await user.click(button('Retry'))
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual([undefined, undefined])
  await user.click(button('Review limits'))
  expect(screen.getByRole('dialog')).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(2)
  await user.click(button('Back'))
})

function failVerification() {
  // The empty preflight read succeeds, as does the write. Only readback fails.
  vi.spyOn(tab, 'getItem').mockReturnValueOnce(null).mockImplementationOnce(() => { throw new Error('blocked') })
}

it('recovers a never-sent write by UUID on read-only Retry, even if cleanup temporarily fails', async () => {
  const user = setup(list(), list(run), list(run))
  await screen.findByText('No runs yet.')
  failVerification()
  await confirm(user)
  await screen.findByText(/Could not save the start/)
  const key = tab.getItem(marker)
  expect(key).toBeTruthy()
  expect(disabled()).toBe('true')
  expect(fetch).toHaveBeenCalledTimes(1)
  vi.spyOn(tab, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  await user.click(button('Retry'))
  await screen.findByText(/Could not verify tab storage/)
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(tab.getItem(marker)).toBe(key)
  expect(disabled()).toBe('true')
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBeNull()
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([path, init]) => [path, init?.method])).toEqual([
    ['/api/runs', undefined], ['/api/runs', undefined], ['/api/runs', undefined],
  ])
})

it('never removes a replacement marker on recovery, and loses proof on reload', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn(async () => list()))
  const page = renderRuns()
  await screen.findByText('No runs yet.')
  failVerification()
  await confirm(user)
  const key = tab.getItem(marker)!
  expect(key).toBeTruthy()
  tab.setItem(marker, run.replayKey)
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBe(run.replayKey)
  expect(disabled()).toBe('true')
  page.unmount()
  tab.setItem(marker, key)
  renderRuns()
  await screen.findByText(/No receipt yet/)
  expect(tab.getItem(marker)).toBe(key)
  expect(disabled()).toBe('true')
  expect(vi.mocked(fetch).mock.calls.at(-1)?.[0]).toBe(exact(key))
  expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true)
})

it.each(['remove', 'readback'])('retries cleanup after pre-reservation validation rejects a start (%s)', async failure => {
  const user = setup(list(), new Response(null, { status: 422 }), list(), list())
  await screen.findByText('No runs yet.')
  const remove = tab.removeItem
  vi.spyOn(tab, 'removeItem').mockImplementationOnce(key => {
    if (failure === 'remove') throw new Error('blocked')
    remove(key)
    vi.spyOn(tab, 'getItem').mockImplementationOnce(() => { throw new Error('blocked') })
  })
  await confirm(user)
  await screen.findByText(/Could not verify tab storage/)
  expect(screen.getByText(/Check the time and cost/)).toBeTruthy()
  expect(disabled()).toBe('true')
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBeNull()
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual([undefined, 'POST', undefined, undefined])
})

it('can verify cleanup after a confirmed Blocked receipt even if removal readback failed', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(run.replayKey)
  const blocked = { ...run, status: 'Blocked' }
  const user = setup(list(), Response.json(blocked, { status: 503 }), list(blocked), list(blocked))
  await screen.findByText('No runs yet.')
  const remove = tab.removeItem
  vi.spyOn(tab, 'removeItem').mockImplementationOnce(key => {
    remove(key)
    vi.spyOn(tab, 'getItem').mockImplementationOnce(() => { throw new Error('blocked') })
  })
  await confirm(user)
  await screen.findByText(/Could not verify tab storage/)
  expect(screen.getByText('Blocked')).toBeTruthy()
  expect(disabled()).toBe('true')
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBeNull()
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual([undefined, 'POST', undefined, undefined])
})

it('keeps a different unresolved run blocking starts after conflict cleanup recovers', async () => {
  const existing = { ...run, status: 'Requested', version: 1 }
  const user = setup(list(), new Response(null, { status: 409 }), list(existing), list(), list(existing), list(run))
  await screen.findByText('No runs yet.')
  vi.spyOn(tab, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  await confirm(user)
  await screen.findByText(/Could not verify tab storage/)
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBeNull()
  expect(screen.getByText('Requested')).toBeTruthy()
  expect(disabled()).toBe('true')
  await user.click(button('Refresh list'))
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it('preserves the existing Requested state on a conflicting start instead of claiming a refusal or success', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(run.replayKey)
  const existing = { ...run, status: 'Requested', limits: { ...run.limits, minutes: 10 } }
  const finished = { ...existing, status: 'Acknowledged', version: 3 }
  const user = setup(list(), new Response(null, { status: 409 }), list(existing), list(finished))
  await screen.findByText('No runs yet.')
  await confirm(user)
  await screen.findByText(/conflicts with the ledger/)
  expect(screen.getByText('Requested')).toBeTruthy()
  expect(tab.getItem(marker)).toBe(run.replayKey)
  expect(disabled()).toBe('true')
  await user.click(button('Refresh list'))
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(screen.queryByText(/Local echo acknowledged/)).toBeNull()
  expect(tab.getItem(marker)).toBeNull()
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method)).toEqual([undefined, 'POST', undefined, undefined])
})

it.each([429, 503])('does not infer non-dispatch from an unconfirmed Runs response (%i)', async status => {
  const user = setup(list(), new Response(null, { status }), list(), list(), list(), list())
  await screen.findByText('No runs yet.')
  await confirm(user)
  await screen.findByText(/No receipt yet/)
  const key = tab.getItem(marker)
  expect(key).toBeTruthy()
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBe(key)
  expect(disabled()).toBe('true')
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it('cannot overwrite an unreadable or invalid marker and still shows recent runs', async () => {
  tab.setItem(marker, 'invalid')
  vi.spyOn(tab, 'getItem').mockImplementationOnce(() => { throw new Error('blocked') })
  const user = setup(list(run), list(run))
  await screen.findByText(/Could not verify tab storage/)
  await user.click(button('Retry'))
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(tab.getItem(marker)).toBe('invalid')
  expect(disabled()).toBe('true')
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('does not confirm a mismatched snapshot or permit a change of identity during reconciliation', async () => {
  vi.spyOn(crypto, 'randomUUID').mockReturnValue(run.replayKey)
  const different = { ...run, limits: { ...run.limits, minutes: 10 } }
  const user = setup(list(), Response.json(different, { status: 201 }), list(), list(different), list(run))
  await screen.findByText('No runs yet.')
  await confirm(user)
  await screen.findByText(/Could not verify the last start/)
  expect(screen.queryByText(/Local echo acknowledged/)).toBeNull()
  expect(disabled()).toBe('true')
  const replacement = randomUUID()
  tab.setItem(marker, replacement)
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBe(replacement)
  expect(disabled()).toBe('true')
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it.each([{ status: 'Blocked' }, { id: randomUUID() }, { replayKey: randomUUID() },
  { limits: { ...run.limits, minutes: 1 } }, { createdAt: new Date(0).toISOString() }])(
  'rejects changed identities, snapshots and terminal states even with a higher version (#%#)', async change => {
    const user = setup(list(run), list({ ...run, ...change, version: 3 }))
    await screen.findByText('Acknowledged')
    await user.click(button('Refresh list'))
    await screen.findByText(/out of date/)
    expect(screen.getByText(run.id)).toBeTruthy()
    expect(screen.getByText('Acknowledged')).toBeTruthy()
    expect(disabled()).toBe('true')
  })

it('requires both fields and focuses the first invalid limit without sending a start', async () => {
  const user = setup(Response.json({ runs: [] }))
  await screen.findByText('No runs yet.')
  const time = screen.getByLabelText(/Time limit/)
  const cost = screen.getByLabelText(/Cost limit/)
  await user.click(button('Review limits'))
  expect(document.activeElement).toBe(time)
  expect(cost.getAttribute('aria-invalid')).toBe('true')
  await user.type(time, '391')
  await user.type(cost, '1.001')
  await user.click(button('Review limits'))
  expect(time.getAttribute('aria-invalid')).toBe('true')
  await user.clear(time)
  await user.type(time, '390')
  await user.click(button('Review limits'))
  expect(document.activeElement).toBe(cost)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

const serverNow = Date.now()
const session = { unlocked: true, csrf: 'fixture', serverNow, expiresAt: serverNow + 60_000 }
const rotated = { ...session, csrf: 'rotated' }

function deferredRuns401() {
  let notify!: () => void
  const requested = new Promise<void>(resolve => { notify = resolve })
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  return {
    requested,
    read(path: string, init?: RequestInit) {
      if (path === '/api/runs' && (init?.method ?? 'GET') === 'GET') notify()
      return pending
    },
    expire: () => complete(new Response(null, { status: 401 })),
  }
}

it('ignores a deferred old 401 after re-unlock but honors an active Runs 401', async () => {
  const user = userEvent.setup()
  const old = deferredRuns401()
  const active = deferredRuns401()
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(session)).mockImplementationOnce(old.read)
    .mockResolvedValueOnce(Response.json({ unlocked: false, csrf: 'challenge' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json(rotated)).mockResolvedValueOnce(list(run))
    .mockImplementationOnce(active.read))
  render(<App />)
  await screen.findByText('Loading recent runs…')
  await old.requested
  const calls = vi.mocked(fetch).mock.calls
  expect(calls[1]?.[0]).toBe('/api/runs')
  expect(calls[1]?.[1]?.signal?.aborted).toBe(false)
  fireEvent.focus(window)
  await screen.findByLabelText('Startup secret')
  await user.keyboard('fixture{Enter}')
  await screen.findByText('Acknowledged')
  expect(calls[1]?.[1]?.signal?.aborted).toBe(true)
  // The mock deliberately resolves despite cancellation.
  await act(async () => { old.expire() })
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(location.pathname).toBe('/runs')
  await user.click(button('Refresh list'))
  await active.requested
  expect(calls.at(-1)?.[1]?.signal?.aborted).toBe(false)
  await act(async () => { active.expire() })
  await screen.findByText(/Unlock Open Guard to continue/)
  expect(location.pathname).toBe('/unlock')
  expect(calls.filter(([, init]) => init?.method === 'POST').map(([url]) => url)).toEqual(['/api/unlock'])
})

it('keeps a possibly dispatched start on rotation even if its old reply later says rejected', async () => {
  const user = userEvent.setup()
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(session)).mockResolvedValueOnce(list())
    .mockReturnValueOnce(pending).mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json(rotated)).mockResolvedValueOnce(list()).mockResolvedValueOnce(list())
    .mockResolvedValueOnce(list()).mockResolvedValueOnce(list()))
  render(<App />)
  await screen.findByText('No runs yet.')
  await confirm(user)
  const key = tab.getItem(marker)
  expect(key).toBeTruthy()
  const signal = vi.mocked(fetch).mock.calls[2]?.[1]?.signal
  await act(async () => { fireEvent.focus(window) })
  expect(signal?.aborted).toBe(false)
  fireEvent.focus(window)
  await screen.findByText(/No receipt yet/)
  expect(signal?.aborted).toBe(true)
  expect(screen.getByLabelText<HTMLInputElement>(/Time limit/).value).toBe('')
  await act(async () => { complete(new Response(null, { status: 422 })) })
  await user.click(button('Retry'))
  expect(tab.getItem(marker)).toBe(key)
  expect(disabled()).toBe('true')
  expect(vi.mocked(fetch).mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual([
    'GET', 'GET', 'POST', 'GET', 'GET', 'GET', 'GET', 'GET', 'GET',
  ])
})

it('recovers a denied pre-handler POST after access returns without sending again', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json(session)).mockResolvedValueOnce(list())
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
    .mockResolvedValueOnce(Response.json(rotated)).mockResolvedValueOnce(list()))
  render(<App />)
  await screen.findByText('No runs yet.')
  vi.spyOn(tab, 'removeItem').mockImplementationOnce(() => { throw new Error('blocked') })
  await confirm(user)
  await screen.findByText(/Access denied/)
  expect(tab.getItem(marker)).toBeTruthy()
  await user.click(button('Check again'))
  await screen.findByText('No runs yet.')
  expect(tab.getItem(marker)).toBeNull()
  expect(disabled()).toBe('false')
  expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
})

it.each([401, 403])('clears the protected view and draft on a rejected refresh (%i)', async status => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(session))
    .mockResolvedValueOnce(Response.json({ runs: [run] })).mockResolvedValueOnce(new Response(null, { status })))
  render(<App />)
  await screen.findByText('Acknowledged')
  await user.type(screen.getByLabelText(/Time limit/), '42')
  await user.click(button('Refresh list'))
  await screen.findByText(status === 401 ? /Unlock Open Guard to continue/ : /Access denied/)
  expect(screen.queryByText('Acknowledged')).toBeNull()
  expect(screen.queryByLabelText(/Time limit/)).toBeNull()
  expect(location.pathname).toBe('/unlock')
})
