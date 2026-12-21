import { afterAll, beforeEach } from 'vitest'

declare const jsdom: { window: Window }

// Vitest aliases window to globalThis, which can already have Node's storage
// getters. Use the actual jsdom window as the baseline for per-test stubs.
if (typeof jsdom !== 'undefined') {
  for (const key of ['localStorage', 'sessionStorage'] as const) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    const storage = jsdom.window[key]
    Object.defineProperty(globalThis, key, { configurable: true, get: () => storage })
    beforeEach(() => storage.clear())
    afterAll(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
}
