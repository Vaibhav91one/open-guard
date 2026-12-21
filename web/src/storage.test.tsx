// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'

declare const jsdom: { window: Window }

it.each(['localStorage', 'sessionStorage'] as const)('starts with isolated jsdom stores and restores %s after a test stub', key => {
  const { localStorage, sessionStorage } = jsdom.window
  expect(globalThis.localStorage).toBe(localStorage)
  expect(globalThis.sessionStorage).toBe(sessionStorage)
  expect([localStorage.length, sessionStorage.length]).toEqual([0, 0])

  // Leave both dirty: either case must start clean, regardless of order.
  localStorage.setItem('marker', 'origin')
  sessionStorage.setItem('marker', 'tab')
  vi.stubGlobal(key, null)
  vi.unstubAllGlobals()
  expect(window[key]).toBe(jsdom.window[key])
  expect(window.localStorage.getItem('marker')).toBe('origin')
  expect(window.sessionStorage.getItem('marker')).toBe('tab')
})
