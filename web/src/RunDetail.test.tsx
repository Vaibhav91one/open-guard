// @vitest-environment jsdom
import { randomUUID } from 'node:crypto'
import { Profiler, StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { eventLimit, target, type Run } from '../../server/src/run-contract'
import { App } from './App'

const run: Run = {
  id: randomUUID(), replayKey: randomUUID(), ...target, status: 'Requested', version: 1,
  createdAt: '2026-01-01T23:45:01.000Z', limits: { minutes: 30, costCents: 125, maxFixes: 1 },
}
const terminal: Run = { ...run, status: 'Acknowledged', version: 2 }
const path = `/runs/${run.id}`
const api = `/api${path}`
const feed = (cursor: number) => `${api}/events?cursor=${cursor}`
const event = (sequence: number) => ({ sequence, time: run.createdAt, kind: 'Recorded', step: 'start', summary: `Line ${sequence}` })
const detail = (run: Run, events: ReturnType<typeof event>[] = []) => Response.json({
  run, events, log: events.map(row => row.summary).join('\n'), crew: [],
})
const page = (nextCursor: number, events: ReturnType<typeof event>[] = []) => Response.json({ runId: run.id, events, nextCursor })
const session = () => Response.json({ unlocked: true, csrf: 'fixture', serverNow: 1000, expiresAt: 3601000 })
const calls = () => vi.mocked(fetch).mock.calls.map(([url]) => url).filter(url => url !== '/api/session')
const advance = async (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const recent = () => within(screen.getByRole('region', { name: 'Recent events' }))

function open(...responses: (Response | Promise<Response>)[]) {
  history.replaceState(null, '', path)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/session' ? session() : responses.shift()))
  return render(<StrictMode><App /></StrictMode>)
}

afterEach(() => {
  cleanup()
  history.replaceState(null, '', '/')
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('unlocks before reading a validated local ID, with literal event text, UTC dates and no invented crew or controls', async () => {
  history.replaceState(null, '', `/unlock?run=${run.id.toUpperCase()}`)
  const user = userEvent.setup()
  const summary = '<img src=x onerror="alert(1)">\nNext line'
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ unlocked: false, csrf: 'fixture' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(session())
    .mockResolvedValueOnce(detail(terminal, [{ ...event(1), summary, step: '<script>', kind: '<b>Done</b>' }])))
  render(<App />)
  await screen.findByLabelText('Startup secret')
  expect(calls()).toEqual([])
  await user.keyboard('fixture{Enter}')
  await screen.findByRole('heading', { name: 'Recent events' })
  expect(location.pathname + location.search).toBe(path)
  expect(calls()).toEqual(['/api/unlock', api])
  expect(recent().getByRole('listitem').textContent).toContain(summary)
  expect(recent().getByText('<b>Done</b>')).toBeTruthy()
  expect(document.querySelector('.events :is(img, script, b)')).toBeNull()
  expect(screen.getAllByText('2026-01-01 23:45:01 UTC')).toHaveLength(2)
  expect(screen.getByText(/No verified crew/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: /pause|resume|cancel|start run/i })).toBeNull()
  expect(document.body.textContent).not.toContain(run.replayKey)
})

it.each([`/unlock?run=${run.id}&run=${randomUUID()}`, `/unlock?run=${run.id}&extra=1`,
  '/unlock?run=%2F%2Fother.invalid', '/unlock?returnTo=/runs/invalid', '/runs/invalid', `${path}/other`])(
  'falls back to Runs for an invalid return target %s', async url => {
    history.replaceState(null, '', url)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(session()).mockResolvedValueOnce(Response.json({ runs: [] })))
    render(<App />)
    await screen.findByText('No runs yet.')
    expect(location.pathname + location.search).toBe('/runs')
    expect(calls()).toEqual(['/api/runs'])
  })

const observed = {
  runId: terminal.id, status: 'succeeded', startedAt: terminal.createdAt, endedAt: terminal.createdAt, steps: 1,
  crew: { participants: 1, completedCalls: 2 },
  trace: { events: 2, spans: [{ kind: 'run', status: 'succeeded', startedAt: terminal.createdAt, endedAt: terminal.createdAt }] },
}
function withEvidence(omega: unknown, run = terminal, local = event(1)) {
  return Response.json({ run, events: [local], log: local.summary, crew: [], omega },
    { headers: { 'Open-Guard-Control-Limit': 'no-guarded-call' } })
}

it('separates Omega observations from the ledger and never enables controls or reads a stream', async () => {
  open(withEvidence(observed))
  const worker = await screen.findByRole('region', { name: 'Omega snapshot' })
  expect(worker.textContent).toContain('Recorded events: 2')
  expect(within(worker).getByRole('listitem').textContent).toContain('run · succeeded')
  expect(worker.textContent).not.toContain('Line 1')
  expect(recent().getByText('Line 1')).toBeTruthy()
  expect(screen.getByText(/Distinct agents observed: 1/)).toBeTruthy()
  expect(screen.getByText(/Not a full roster/)).toBeTruthy()
  for (const name of ['Pause run', 'Resume run', 'Cancel run']) {
    expect(screen.getByRole('button', { name }).matches(':disabled')).toBe(true)
  }
  expect(calls()).toEqual([api])
})

it.each([null, { ...observed, runId: randomUUID() }, { ...observed, output: 'private' }])(
  'keeps the ledger when evidence is absent, mismatched or unsafe (#%#)', async omega => {
    open(withEvidence(omega))
    await screen.findByText('Omega snapshot unavailable.')
    expect(recent().getByText('Line 1')).toBeTruthy()
    expect(screen.queryByText(/Distinct agents observed/)).toBeNull()
    expect(document.body.textContent).not.toContain('private')
  })

it('distinguishes unavailable crew from a verified empty trace', async () => {
  open(withEvidence({ ...observed, crew: null, trace: { events: 0, spans: [] } }))
  await screen.findByText('No events recorded in this trace.')
  expect(screen.getByText(/Partial snapshot/)).toBeTruthy()
  expect(screen.getByText(/Participant data unavailable/)).toBeTruthy()
  expect(screen.queryByText(/No completed delegations/)).toBeNull()
})

it('distinguishes loading, missing, wrong-run and verified empty states; retries only the exact read', async () => {
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  open(pending, detail({ ...terminal, id: randomUUID() }, [event(1)]), detail(terminal))
  await screen.findByText('Loading run detail…')
  expect(screen.queryByText(/No events/)).toBeNull()
  await act(async () => { finish(new Response('internal detail', { status: 404 })) })
  expect(calls()).toEqual([api])
  expect(screen.getByRole('alert').textContent).toContain('Run not found')
  expect(screen.queryByText('internal detail')).toBeNull()
  const retry = () => fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  retry()
  await screen.findByText(/Could not load run detail/)
  expect(screen.queryByText('Line 1')).toBeNull()
  expect(screen.queryByText(/No events/)).toBeNull()
  retry()
  await screen.findByText('No events yet.')
  expect(calls()).toEqual([api, api, api])
  for (const [, init] of vi.mocked(fetch).mock.calls.slice(1)) {
    expect(init).toMatchObject({ cache: 'no-store', credentials: 'same-origin', redirect: 'error' })
    expect(init?.method).toBeUndefined()
  }
})

it('keeps the focused Retry on failure and returns keyboard focus to Run detail only on success', async () => {
  const user = userEvent.setup()
  open(new Response(null, { status: 404 }), new Response(null, { status: 503 }), detail(terminal))
  const retry = await screen.findByRole('button', { name: 'Retry' })
  retry.focus()
  await user.keyboard('{Enter}')
  await screen.findByText(/Could not load run detail/)
  expect(document.activeElement).toBe(retry)
  await user.keyboard(' ')
  await screen.findByText('No events yet.')
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Run detail' }))
  await user.tab()
  expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to Runs' }))
})

it('serializes a slow Retry events with polling, returns focus to Recent events and resumes one timer', async () => {
  vi.useFakeTimers()
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  open(detail(run, [event(1)]), new Response(null, { status: 503 }), pending,
    detail(run, [event(1), event(2)]), page(2), detail(terminal, [event(1), event(2)]))
  await advance()
  await advance(1500)
  const retry = recent().getByRole('button', { name: 'Retry events' })
  retry.focus()
  fireEvent.click(retry)
  fireEvent.click(retry)
  await advance(6000)
  expect(retry.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(retry)
  expect(calls()).toEqual([api, feed(1), feed(1)])
  await act(async () => { finish(page(2, [event(2)])) })
  expect(document.activeElement).toBe(recent().getByRole('heading'))
  await advance(1999)
  expect(calls()).toHaveLength(3)
  await advance(1)
  expect(calls()).toEqual([api, feed(1), feed(1), api, feed(2)])
  await advance(20_000)
  expect(calls()).toEqual([api, feed(1), feed(1), api, feed(2), api])
})

it.each(['Retry', 'Retry events'])('does not reclaim focus if the owner leaves %s while the read is pending', async name => {
  const user = userEvent.setup()
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const error = new Response(null, { status: 503 })
  if (name === 'Retry') open(error, pending)
  else open(detail(run), error, pending)
  await user.click(await screen.findByRole('button', { name }))
  await user.tab({ shift: true })
  const back = screen.getByRole('link', { name: 'Back to Runs' })
  expect(document.activeElement).toBe(back)
  await act(async () => { finish(name === 'Retry' ? detail(terminal, [event(1)]) : page(1, [event(1)])) })
  expect(recent().getByText('Line 1')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(document.activeElement).toBe(back)
})

it.each([
  ['Retry', 'Run detail'], ['Retry events', 'Recent events'],
  ['Retry', 'Back to Runs'], ['Retry events', 'Back to Runs'],
])('automatically recovers %s with focus ending on %s', async (name, destination) => {
  vi.useFakeTimers()
  const failure = new Response(null, { status: 503 })
  const failedPoll = name === 'Retry' ? [failure] : [detail(run), failure]
  open(detail(run), page(0), ...failedPoll, detail(run), page(1, [event(1)]))
  await advance()
  await advance(2000)
  const retry = screen.getByRole('button', { name })
  retry.focus()
  expect(document.activeElement).toBe(retry)
  const moved = destination === 'Back to Runs'
  const target = screen.getByRole(moved ? 'link' : 'heading', { name: destination })
  if (moved) target.focus()
  await advance(2000)
  expect(recent().getByText('Line 1')).toBeTruthy()
  expect(screen.queryByRole('button', { name })).toBeNull()
  expect(document.activeElement).toBe(target)
})

it('returns focus to Recent events when a missing run hides the focused events retry and stops polling', async () => {
  vi.useFakeTimers()
  open(detail(run), new Response(null, { status: 503 }), new Response(null, { status: 404 }))
  await advance()
  recent().getByRole('button', { name: 'Retry events' }).focus()
  await advance(10_000)
  expect(screen.getByText(/Run not found/)).toBeTruthy()
  expect(recent().queryByRole('button')).toBeNull()
  expect(document.activeElement).toBe(recent().getByRole('heading'))
  expect(calls()).toEqual([api, feed(0), api])
})

it('does not move focus on automatic recovery after a failed manual retry', async () => {
  vi.useFakeTimers()
  const failed = () => new Response(null, { status: 503 })
  open(detail(run), failed(), failed(), detail(run), page(1, [event(1)]))
  await advance()
  const retry = recent().getByRole('button', { name: 'Retry events' })
  retry.focus()
  fireEvent.click(retry)
  await advance()
  expect(document.activeElement).toBe(retry)
  const back = screen.getByRole('link', { name: 'Back to Runs' })
  back.focus()
  await advance(2000)
  expect(recent().getByText('Line 1')).toBeTruthy()
  expect(recent().queryByRole('button')).toBeNull()
  expect(document.activeElement).toBe(back)
})

it.each([401, 403])('drops protected content if a current events request is denied (%i)', async status => {
  open(detail(run, [event(1)]), new Response('internal detail', { status }))
  await screen.findByText(status === 403 ? /Access denied/ : /Unlock Open Guard to continue/)
  expect(screen.queryByText('Line 1')).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(location.pathname).toBe('/unlock')
  expect(calls()).toEqual([api, feed(1)])
})

it('waits for both slow reads before the two-second delay and never starts a trailing page after terminal detail', async () => {
  vi.useFakeTimers()
  let finish!: (response: Response) => void
  let finishEvents!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const pendingEvents = new Promise<Response>(resolve => { finishEvents = resolve })
  open(pending, pendingEvents, detail(terminal, [event(1), event(2)]))
  await advance()
  await advance(6000)
  expect(calls()).toEqual([api])
  await act(async () => { finish(detail(run, [event(1)])) })
  await advance(6000)
  expect(calls()).toEqual([api, feed(1)])
  await act(async () => { finishEvents(page(1)) })
  await advance(1999)
  expect(calls()).toEqual([api, feed(1)])
  await advance(1)
  expect(calls()).toEqual([api, feed(1), api])
  await advance(20_000)
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(recent().getAllByRole('listitem')).toHaveLength(2)
  expect(calls()).toHaveLength(3)
})

it('advances through a backlog by published pages, not by newer detail windows, and rejects repeats and bad cursors', async () => {
  vi.useFakeTimers()
  const rows = Array.from({ length: eventLimit + 4 }, (_, i) => event(i + 1))
  const newer = () => detail(run, rows.slice(-eventLimit))
  const responses = [page(1), page(101, rows.slice(1, 101)), page(101, [event(101)]),
    page(104, [event(102)]), Response.json({ runId: randomUUID(), events: [event(102)], nextCursor: 102 }),
    page(104, rows.slice(101))]
  let reads = 0
  history.replaceState(null, '', path)
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/session') return session()
    if (url === api) return reads++ ? newer() : detail(run, [event(1)])
    return responses.shift()
  }))
  render(<StrictMode><App /></StrictMode>)
  await advance()
  await advance(1999)
  expect(calls()).toEqual([api, feed(1)])
  await advance(1)
  expect(recent().getByText('Line 2')).toBeTruthy()
  expect(recent().getByText('Line 101')).toBeTruthy()
  expect(recent().queryByText('Line 104')).toBeNull()
  for (let i = 0; i < 3; i++) {
    await advance(2000)
    expect(recent().getByRole('alert').textContent).toContain('out of date')
    expect(recent().getAllByText('Line 101')).toHaveLength(1)
    expect(recent().queryByText('Line 102')).toBeNull()
  }
  await advance(2000)
  expect(recent().queryByRole('alert')).toBeNull()
  expect(recent().getAllByRole('listitem')).toHaveLength(eventLimit)
  expect(recent().getByText('Line 104')).toBeTruthy()
  expect(calls().filter(url => String(url).includes('/events'))).toEqual([feed(1), feed(1), ...Array(4).fill(feed(101))])
})

it.each([
  ['sequence', { sequence: 2 }], ['time', { time: '2026-01-02T00:00:00.000Z' }],
  ['kind', { kind: 'Changed' }], ['step', { step: 'finish' }], ['summary', { summary: 'Changed' }],
] as const)('rejects a newer terminal snapshot that changes a verified %s', async (_, change) => {
  vi.useFakeTimers()
  const verified = [event(1), event(3), event(5)]
  const changed = [event(1), { ...event(3), ...change }, event(5), event(6)]
  open(detail(run, [event(1)]), page(5, verified.slice(1)), detail(terminal, changed),
    detail(terminal, [...verified, event(6)]))
  await advance()
  await advance(2000)
  expect(screen.getByRole('alert').textContent).toContain('out of date')
  expect(screen.getByText('Requested')).toBeTruthy()
  expect(recent().getAllByRole('listitem')).toHaveLength(3)
  expect(recent().getByText('Line 3')).toBeTruthy()
  expect(recent().queryByText('Line 6')).toBeNull()
  expect(document.body.textContent).not.toContain('Changed')
  const retry = screen.getByRole('button', { name: 'Retry' })
  retry.focus()
  fireEvent.click(retry)
  await advance(10_000)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(recent().getByText('Line 6')).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Run detail' }))
  expect(calls()).toEqual([api, feed(1), api, api])
})

it.each([[1, 2], [2, 3], [1, 3, 4], [4, 5]])('rejects an older or incomplete terminal window (#%#)', async (...sequences) => {
  vi.useFakeTimers()
  open(detail(run, [event(1), event(2), event(3)]), page(3), detail(terminal, sequences.map(event)))
  await advance()
  await advance(2000)
  expect(screen.getByRole('alert').textContent).toContain('out of date')
  expect(screen.getByText('Requested')).toBeTruthy()
  expect(recent().getAllByText(/^Line /).map(el => el.textContent)).toEqual(['Line 1', 'Line 2', 'Line 3'])
  expect(calls()).toEqual([api, feed(3), api])
})

it('accepts a matching terminal suffix and evicts only entries beyond the rolling limit', async () => {
  vi.useFakeTimers()
  const rows = Array.from({ length: eventLimit + 3 }, (_, i) => event(i + 1))
  open(detail(run, rows.slice(0, eventLimit)), page(101, [event(101)]), detail(terminal, rows.slice(3)))
  await advance()
  await advance(20_000)
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(recent().getAllByText(/^Line /).map(el => el.textContent)).toEqual(rows.slice(3).map(row => row.summary))
  expect(calls()).toEqual([api, feed(100), api])
})

it('keeps a disjoint terminal backlog manual, checks the final overlap, and restores focus only on the last page', async () => {
  vi.useFakeTimers()
  const rows = Array.from({ length: eventLimit * 2 + 4 }, (_, i) => event(i + 1))
  const last = rows.slice(-eventLimit)
  open(detail(run, [event(1)]), page(1), detail(terminal, last),
    page(101, rows.slice(1, 101)), page(106, [event(102), event(103), event(104), event(106)]),
    page(201, rows.slice(101, 201)), page(204, rows.slice(201)))
  await advance()
  await advance(20_000)
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(recent().getByText('Line 1')).toBeTruthy()
  expect(calls()).toEqual([api, feed(1), api])
  const more = recent().getByRole('button', { name: 'Load next events' })
  more.focus()
  fireEvent.click(more)
  await advance(10_000)
  expect(document.activeElement).toBe(more)
  expect(recent().getByText('Line 2')).toBeTruthy()
  expect(recent().getByText('Line 101')).toBeTruthy()
  expect(calls().slice(3)).toEqual([feed(1)])
  fireEvent.click(more)
  await advance(10_000)
  expect(recent().getByRole('alert').textContent).toContain('out of date')
  expect(recent().queryByText('Line 102')).toBeNull()
  expect(recent().getByText('Line 2')).toBeTruthy()
  const retry = recent().getByRole('button', { name: 'Retry events' })
  expect(document.activeElement).toBe(retry)
  fireEvent.click(retry)
  await advance(10_000)
  expect(recent().queryByRole('alert')).toBeNull()
  expect(recent().getByText('Line 102')).toBeTruthy()
  expect(document.activeElement).toBe(more)
  fireEvent.click(more)
  await advance(10_000)
  expect(document.activeElement).toBe(recent().getByRole('heading'))
  expect(recent().queryByRole('button')).toBeNull()
  expect(recent().getAllByText(/^Line /).map(el => el.textContent)).toEqual(last.map(row => row.summary))
  expect(calls()).toEqual([api, feed(1), api, feed(1), feed(101), feed(101), feed(201)])
})

it('retains the last good snapshot on failures or older versions, then stops on navigation and ignores late reads', async () => {
  vi.useFakeTimers()
  let late!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { late = resolve })
  const current = { ...run, version: 2 }
  open(detail(current, [event(1)]), page(1), new Response('private detail', { status: 503 }),
    detail(run), pending, Response.json({ runs: [terminal] }))
  await advance()
  for (let i = 0; i < 2; i++) {
    await advance(2000)
    expect(screen.getByText(/Last verified details may be out of date/)).toBeTruthy()
    expect(screen.getByText(/Version 2/)).toBeTruthy()
    expect(recent().getByText('Line 1')).toBeTruthy()
    expect(document.body.textContent).not.toContain('private detail')
  }
  await advance(2000)
  fireEvent.click(screen.getByRole('link', { name: 'Back to Runs' }))
  await act(async () => { late(new Response(null, { status: 403 })) })
  await advance(9999)
  expect(location.pathname).toBe('/runs')
  expect(screen.getByText('Acknowledged')).toBeTruthy()
  expect(screen.queryByText('Line 1')).toBeNull()
  expect(calls()).toEqual([api, feed(1), api, api, api, '/api/runs'])
})

it.each([401, 200])('ignores a cancelled feed that resolves with %i after navigating to a different run', async status => {
  vi.useFakeTimers()
  const next = { ...terminal, id: randomUUID(), replayKey: randomUUID() }
  let late!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { late = resolve })
  open(detail(run, [event(1)]), pending, detail(next))
  await advance()
  expect(calls()).toEqual([api, feed(1)])
  history.pushState(null, '', `/runs/${next.id}`)
  fireEvent.popState(window)
  await advance()
  expect(vi.mocked(fetch).mock.calls[2]?.[1]?.signal?.aborted).toBe(true)
  await act(async () => { late(status === 401 ? new Response(null, { status }) : page(2, [event(2)])) })
  await advance(20_000)
  expect(screen.getByText(next.id)).toBeTruthy()
  expect(recent().getByText('No events yet.')).toBeTruthy()
  expect(calls()).toEqual([api, feed(1), `/api/runs/${next.id}`])
})

it('polls the visible list at ten seconds without overlap and stops after following a run link', async () => {
  vi.useFakeTimers()
  let hidden = false
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  let finish!: (response: Response) => void
  const slow = new Promise<Response>(resolve => { finish = resolve })
  const list = () => Response.json({ runs: [terminal] })
  history.replaceState(null, '', '/runs')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(session()).mockResolvedValueOnce(list())
    .mockReturnValueOnce(slow).mockResolvedValueOnce(detail(terminal)))
  render(<StrictMode><App /></StrictMode>)
  await advance()
  expect(screen.getByText('2026-01-01 23:45:01 UTC')).toBeTruthy()
  hidden = true
  await advance(10_000)
  hidden = false
  await advance(9999)
  expect(calls()).toEqual(['/api/runs'])
  await advance(1)
  await advance(20_000)
  expect(calls()).toEqual(['/api/runs', '/api/runs'])
  fireEvent.click(screen.getByRole('link', { name: /View run/ }))
  await act(async () => { finish(new Response(null, { status: 401 })) })
  await advance(20_000)
  expect(location.pathname).toBe(path)
  expect(screen.getByText('No events yet.')).toBeTruthy()
  expect(calls()).toEqual(['/api/runs', '/api/runs', api])
})

it('never paints a previous run’s delayed read-only snapshot after switching runs', async () => {
  vi.useFakeTimers()
  const next = { ...terminal, id: randomUUID(), replayKey: randomUUID() }
  const nextPath = `/runs/${next.id}`
  const local = { ...event(1), summary: 'Second run local event' }
  const partial = { ...observed, runId: next.id, steps: 3, crew: null, trace: null }
  let finish!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { finish = resolve })
  const checked = vi.spyOn(Storage.prototype, 'getItem')
  const saved = vi.spyOn(Storage.prototype, 'setItem')
  history.replaceState(null, '', path)
  vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(session())
    .mockResolvedValueOnce(withEvidence(undefined, run)).mockResolvedValueOnce(page(1))
    .mockReturnValueOnce(pending).mockResolvedValueOnce(withEvidence(partial, next, local)))

  // Check every commit on the new route, not just the DOM after both reads settle.
  const commits: string[] = []
  const record = () => {
    if (location.pathname === nextPath) commits.push(document.body.textContent ?? '')
  }
  render(<StrictMode><Profiler id="detail" onRender={record}><App /></Profiler></StrictMode>)
  await advance()
  expect(recent().getByText('Line 1')).toBeTruthy()
  await advance(2000)
  expect(calls()).toEqual([api, feed(1), api])
  const signal = vi.mocked(fetch).mock.calls.at(-1)?.[1]?.signal
  expect(signal?.aborted).toBe(false)
  history.pushState(null, '', nextPath)
  fireEvent.popState(window)
  await advance()
  expect(signal?.aborted).toBe(true)

  function expectCurrent() {
    expect(location.pathname + location.search).toBe(nextPath)
    expect(screen.getByText(next.id)).toBeTruthy()
    expect(recent().getByRole('listitem').textContent).toContain(local.summary)
    const worker = within(screen.getByRole('region', { name: 'Omega snapshot' }))
    expect(worker.getByText('Run succeeded · Steps: 3')).toBeTruthy()
    expect(worker.getByText('Trace log unavailable.')).toBeTruthy()
    expect(screen.getByText(/Participant data unavailable/)).toBeTruthy()
    const controls = within(screen.getByRole('region', { name: 'Run controls' }))
    expect(controls.getByText('A read-only snapshot cannot authorize a control.')).toBeTruthy()
    for (const name of ['Pause run', 'Resume run', 'Cancel run']) {
      expect(controls.getByRole('button', { name }).matches(':disabled')).toBe(true)
    }
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  }
  expectCurrent()
  // Deliver a valid, populated terminal reply even though navigation aborted its request.
  await act(async () => { finish(withEvidence(observed)) })
  await advance(20_000)
  expectCurrent()
  expect(commits[0]).toContain('Loading run detail…')
  expect(commits.at(-1)).toContain(local.summary)
  for (const text of commits) {
    expect(text).not.toContain(run.id)
    expect(text).not.toMatch(/Line 1|Steps: 1|Recorded events:|run · succeeded|Distinct agents observed:/)
  }
  expect(checked).toHaveBeenCalledWith(`open-guard:pending-control:${next.id}`)
  expect(saved).not.toHaveBeenCalled()
  expect(vi.mocked(fetch).mock.calls.map(([url, init]) => `${init?.method ?? 'GET'} ${url}`)).toEqual([
    'GET /api/session', `GET ${api}`, `GET ${feed(1)}`, `GET ${api}`, `GET /api${nextPath}`,
  ])
})
