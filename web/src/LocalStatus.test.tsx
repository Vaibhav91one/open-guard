// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { LocalStatus } from './LocalStatus'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('checks only on request, keeps keyboard focus and ignores repeated activation while pending', async () => {
  const user = userEvent.setup()
  let complete!: (response: Response) => void
  const pending = new Promise<Response>(resolve => { complete = resolve })
  const fetchStatus = vi.fn().mockReturnValue(pending)
  vi.stubGlobal('fetch', fetchStatus)
  render(<LocalStatus />)
  const action = screen.getByRole('button', { name: 'Check status' })
  expect(screen.getByRole('status').textContent).toBe('')
  expect(fetchStatus).not.toHaveBeenCalled()
  await user.tab()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('status').textContent).toContain('Checking')
  expect(action.getAttribute('aria-disabled')).toBe('true')
  await user.keyboard(' ')
  expect(fetchStatus).toHaveBeenCalledTimes(1)
  expect(fetchStatus).toHaveBeenCalledWith('/api/health', expect.objectContaining({ credentials: 'omit' }))
  complete(Response.json({ ready: true }))
  await screen.findByText('The server and database are ready.')
  expect(action.getAttribute('aria-disabled')).toBe('false')
  expect(document.activeElement).toBe(action)
})

it('distinguishes a database failure from an unreachable server and lets the owner retry', async () => {
  const user = userEvent.setup()
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(Response.json({ ready: false }, { status: 503 }))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({ ready: true })))
  render(<LocalStatus />)
  const action = screen.getByRole('button')
  await user.click(action)
  await screen.findByText(/database check failed/)
  expect(screen.getByRole('status').textContent).toBe('The server responded, but the database check failed.')
  await user.click(action)
  await screen.findByText(/Could not verify readiness/)
  expect(screen.getByRole('status').textContent).toBe('Could not verify readiness. Check the local server and try again.')
  await user.click(action)
  await screen.findByText('The server and database are ready.')
})

it.each([
  [200, '<html></html>'],
  [200, '{"ready":"true"}'],
  [500, '{"ready":true}'],
] as const)('does not claim readiness for an inconsistent response (%i, %s)', async (status, body) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status })))
  render(<LocalStatus />)
  await userEvent.setup().click(screen.getByRole('button'))
  await screen.findByText(/Could not verify readiness/)
  expect(screen.getByRole('status').textContent).toBe('Could not verify readiness. Check the local server and try again.')
})
