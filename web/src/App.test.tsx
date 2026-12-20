// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { App } from './App'

const locked = { unlocked: false, csrf: 'fixture-challenge' }
const active = (serverNow = Date.now()) => ({ unlocked: true, csrf: 'rotated', serverNow, expiresAt: serverNow + 60_000 })

function setup(...responses: (Response | Promise<Response>)[]) {
  const fetch = vi.fn((path: string) => path === '/api/runs' ? Promise.resolve(Response.json({ runs: [] })) : responses.shift())
  vi.stubGlobal('fetch', fetch)
  render(<App />)
  return fetch
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('offers only unlock, submits once with CSRF, clears the field and verifies the cookie before showing Runs', async () => {
  const user = userEvent.setup()
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  const fetch = setup(Response.json(locked), pending, Response.json(active()))
  const input = await screen.findByLabelText<HTMLInputElement>('Startup secret')
  expect(document.activeElement).toBe(input)
  expect(input.autocomplete).toBe('off')
  expect(input.name).toBe('')
  await user.keyboard('j?k{Control>}k{/Control}')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
  const submit = screen.getByRole('button')
  await user.click(submit)
  expect(input.value.length).toBe(0)
  expect(submit.getAttribute('aria-disabled')).toBe('true')
  fireEvent.submit(input.form!)
  expect(fetch).toHaveBeenCalledTimes(2)
  const calls = vi.mocked(globalThis.fetch).mock.calls
  const [path, options] = calls[1]!
  expect(path).toBe('/api/unlock')
  expect(options?.method).toBe('POST')
  expect(options?.redirect).toBe('error')
  expect(options?.credentials).toBe('same-origin')
  expect(new Headers(options?.headers).get('x-csrf-token')).toBe(locked.csrf)
  expect(screen.queryByText('No runs yet.')).toBeNull()
  complete(new Response(null, { status: 204 }))
  const title = await screen.findByRole('heading', { level: 1, name: 'Runs' })
  expect(document.activeElement).toBe(title)
  expect(calls[2]?.[0]).toBe('/api/session')
  expect(location.pathname).toBe('/runs')
  expect(screen.queryByLabelText('Startup secret')).toBeNull()
})

it.each([401, 429])('keeps the owner on Unlock without echo or automatic retries after %i', async status => {
  const user = userEvent.setup()
  const fetch = setup(Response.json(locked), new Response('internal detail', { status, headers: { 'Retry-After': '60' } }))
  const input = await screen.findByLabelText<HTMLInputElement>('Startup secret')
  await user.keyboard('incorrect{Enter}')
  await screen.findByText(status === 401 ? /did not unlock/ : /Wait 60 seconds/)
  expect(input.value.length).toBe(0)
  expect(document.activeElement).toBe(input)
  expect(screen.queryByText('internal detail')).toBeNull()
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('keeps address guidance for a locality denial without displaying the response or retrying', async () => {
  const user = userEvent.setup()
  const denied = Response.json({ error: 'Local requests only', detail: 'internal detail' }, { status: 403 })
  const fetch = setup(Response.json(locked), denied)
  await screen.findByLabelText('Startup secret')
  await user.keyboard('fixture{Enter}')
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('local address')
  expect(alert.textContent).not.toContain('internal detail')
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('reconciles an uncertain POST with a read instead of submitting again', async () => {
  const user = userEvent.setup()
  const fetch = setup(Response.json(locked), new Response(null, { status: 503 }), Response.json(active()))
  await screen.findByLabelText('Startup secret')
  await user.keyboard('fixture{Enter}')
  await user.click(await screen.findByRole('button', { name: 'Check session' }))
  await screen.findByText('No runs yet.')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/session', '/api/unlock', '/api/session', '/api/runs'])
})

it('shares a pending Check again across pointer and keyboard activations and uses its challenge', async () => {
  const user = userEvent.setup()
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  const fetch = setup(new Response(null, { status: 503 }), pending, new Response(null, { status: 401 }))
  const retry = await screen.findByRole('button', { name: 'Check again' })
  await user.dblClick(retry)
  await user.keyboard('{Enter} ')
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(retry.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(retry)
  expect(screen.queryByRole('navigation')).toBeNull()
  complete(Response.json(locked))
  await screen.findByLabelText('Startup secret')
  await user.keyboard('fixture{Enter}')
  await screen.findByText(/did not unlock/)
  expect(fetch).toHaveBeenCalledTimes(3)
  const options = vi.mocked(globalThis.fetch).mock.calls[2]?.[1]
  expect(new Headers(options?.headers).get('x-csrf-token')).toBe(locked.csrf)
})

it('coalesces overlapping window rechecks and fails closed on their shared failure', async () => {
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  const fetch = setup(Response.json(active()), pending, Response.json(locked))
  await screen.findByText('No runs yet.')
  fireEvent.focus(window)
  fireEvent(window, new Event('pageshow'))
  fireEvent(document, new Event('visibilitychange'))
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/session', '/api/runs', '/api/session'])
  complete(new Response(null, { status: 503 }))
  await screen.findByText(/Could not verify your session/)
  expect(screen.queryByRole('navigation')).toBeNull()
  await userEvent.setup().click(screen.getByRole('button', { name: 'Check again' }))
  await screen.findByLabelText('Startup secret')
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/session', '/api/runs', '/api/session', '/api/session'])
})

it('discards protected content on failed revalidation and lets the owner refresh the challenge', async () => {
  const user = userEvent.setup()
  setup(Response.json(active()), new Response(null, { status: 403 }), Response.json(locked))
  await screen.findByText('No runs yet.')
  fireEvent.focus(window)
  await screen.findByText(/Access denied/)
  expect(screen.queryByRole('navigation')).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Check again' }))
  await screen.findByLabelText('Startup secret')
  expect(location.pathname).toBe('/unlock')
})

it('keeps the server expiry for display even when the browser clock is ahead of it', async () => {
  const session = active(Date.now() - 120_000)
  setup(Response.json(session))
  await screen.findByText('No runs yet.')
  expect(document.querySelector('time')?.dateTime).toBe(new Date(session.expiresAt).toISOString())
  expect(document.querySelector('.expiry')?.textContent).toBe('Session ends in 1 min')
})

it('does not open Runs if the session lifetime was spent waiting for the response', async () => {
  let elapsed = 0
  vi.stubGlobal('performance', { now: () => elapsed })
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  const fetch = setup(pending)
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
  elapsed = 60_000
  complete(Response.json(active()))
  await screen.findByText(/Could not verify your session/)
  expect(screen.queryByRole('navigation')).toBeNull()
})

it.each([
  { unlocked: true },
  { unlocked: true, csrf: 'test', expiresAt: Date.now() - 1 },
  { unlocked: true, csrf: 'test', expiresAt: Number.MAX_SAFE_INTEGER },
  { unlocked: true, csrf: 'test', expiresAt: Date.now() + 60_000 },
  { ...active(), serverNow: 'invalid' },
  { ...active(), serverNow: 1, expiresAt: 1 },
  { ...active(), serverNow: Date.now() + 120_000 },
  { ...active(), serverNow: Date.now() - 8 * 3600_000 },
  { ...active(), serverNow: Number.MAX_SAFE_INTEGER - 1, expiresAt: Number.MAX_SAFE_INTEGER },
  { unlocked: false, csrf: '' },
])('fails closed on an invalid or expired session response', async response => {
  setup(Response.json(response))
  await screen.findByText(/Could not verify your session/)
  expect(screen.queryByRole('navigation')).toBeNull()
  expect(screen.queryByLabelText('Startup secret')).toBeNull()
})
