import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { StartEcho } from '../server/src/omega.js'
import { expect, test as base, type Page } from 'playwright/test'

// A fresh built listener per test: no shared session, startup process, or secret output.
const fixture = 'e'.repeat(43)
const loadBuilt = createRequire(import.meta.url)
type Site = { url: string; restart(): Promise<void> }
export const test = base.extend<{ clock: { offset: number }; site: Site; echo: { start?: StartEcho } }>({
  clock: { offset: 0 },
  echo: {},
  site: async ({ clock, echo }, use) => {
    const { buildSite }: typeof import('../server/src/site.js') = loadBuilt('../server/dist/site.js')
    const { createOwner }: typeof import('../server/src/owner.js') = loadBuilt('../server/dist/owner.js')
    const { openLedger }: typeof import('../server/src/ledger.js') = loadBuilt('../server/dist/ledger.js')
    const directory = mkdtempSync(join(tmpdir(), 'og-site-'))
    const build = () => buildSite(createOwner(fixture, () => Date.now() + clock.offset), openLedger(directory), echo.start)
    const host = '127.0.0.1'
    let app = build()
    try {
      const url = await app.listen({ host, port: 0 })
      await use({
        url,
        async restart() {
          await app.close()
          app = build()
          await app.listen({ host, port: Number(new URL(url).port) })
        },
      })
    } finally {
      clock.offset = 0
      await app.close()
      rmSync(directory, { recursive: true, force: true })
    }
  },
  baseURL: async ({ site }, use) => use(site.url),
})

export async function checkAccessibility(page: Page) {
  const { AxeBuilder } = await import('@axe-core/playwright')
  const { passes, violations, incomplete } = await new AxeBuilder({ page }).analyze()
  expect(violations.map(({ id, nodes }) => ({ id, count: nodes.length }))).toEqual([])
  return {
    passes: passes.length, violations: violations.length,
    incomplete: incomplete.map(({ id, nodes }) => ({ id, targets: nodes.map(node => node.target) })),
  }
}

export function monitor(page: Page) {
  const errors: string[] = []
  const responses = new Map<string, number>()
  page.on('console', message => {
    if (message.type() === 'error') errors.push('Console error')
  })
  page.on('pageerror', () => errors.push('Page exception'))
  page.on('requestfailed', req => errors.push(`Request failed: ${req.resourceType()}`))
  page.on('response', response => {
    responses.set(response.url(), response.status())
    if (response.status() >= 400) errors.push(`HTTP ${response.status()}`)
  })
  return { responses, expectClean: () => expect(errors).toEqual([]) }
}

export async function openUnlock(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Unlock Open Guard')
  await expect(page.getByLabel('Startup secret')).toBeFocused()
  await expect(page.getByRole('button')).toHaveCount(1)
  return page.getByRole('button', { name: 'Unlock' })
}

export async function enterFixture(page: Page) {
  await page.keyboard.insertText(fixture)
}

export async function openStatus(page: Page) {
  await openUnlock(page)
  await enterFixture(page)
  await page.keyboard.press('Enter')
  await expect(page.getByRole('img', { name: 'Open Guard' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Runs')
  await expect(page.getByRole('heading', { name: 'Local status' })).toBeVisible()
  await expect(page.getByRole('status')).toBeEmpty()
  return page.getByRole('button', { name: 'Check status' })
}
