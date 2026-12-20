import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { devices, expect, type Locator, type Page, type Response, type Route } from 'playwright/test'
import type { Run } from '../server/src/run-contract.js'
import { checkAccessibility, enterFixture, openStatus, test } from './fixtures'

const loadBuilt = createRequire(import.meta.url)
const input = {
  fork: 'Vaibhav91one/botui', base: 'main', replayKey: randomUUID(),
  limits: { minutes: 30, costCents: 125, maxFixes: 1 },
} as const

// Exercise the same compiled adapter and on-disk ledger as the terminal entry point.
const echoTest = test.extend({
  echo: async ({ echo }, use) => {
    const { echoClient }: typeof import('../server/src/omega.js') = loadBuilt('../server/dist/omega.js')
    const directory = mkdtempSync(join(tmpdir(), 'og-adapter-'))
    const file = join(directory, 'synthetic')
    const token = randomUUID()
    writeFileSync(file, token, { mode: 0o600 })
    const server = createServer(async (request, response) => {
      let body = ''
      for await (const chunk of request) body += chunk
      const job = JSON.parse(body)
      if (request.method !== 'POST' || request.url !== '/studio/v1/runs' || request.headers.authorization !== `Bearer ${token}` ||
          job.entry !== 'open-guard-echo' || job.model !== 'echo' || job.input.message !== 'ping') {
        response.writeHead(400).end()
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        id: randomUUID(), entryId: job.entry, status: 'succeeded', model: { effective: 'echo' }, metadata: job.metadata,
      }))
    })
    try {
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const address = server.address()
      if (!address || typeof address === 'string') throw new Error('No synthetic echo listener')
      await use({ ...echo, start: echoClient(file, address.port) })
    } finally {
      server.close()
      rmSync(directory, { recursive: true, force: true })
    }
  },
})

echoTest('built API accepts only owner starts and keeps the receipt across a fresh listener', async ({ site, request }) => {
  async function unlock() {
    const challenge = await (await request.get('/api/session')).json()
    const response = await request.post('/api/unlock', {
      headers: { Origin: site.url, 'X-CSRF-Token': challenge.csrf }, data: { secret: 'e'.repeat(43) },
    })
    expect(response.status()).toBe(204)
    const session = await (await request.get('/api/session')).json()
    return { Origin: site.url, 'X-CSRF-Token': session.csrf }
  }
  expect((await request.get('/api/runs')).status()).toBe(401)
  const headers = await unlock()
  expect((await request.post('/api/runs', { headers: { Origin: site.url }, data: input })).status()).toBe(403)
  const response = await request.post('/api/runs', { headers, data: input })
  expect(response.status()).toBe(201)
  const run = await response.json()
  expect(run).toMatchObject({ ...input, version: 2, status: 'Acknowledged' })
  await site.restart()
  expect((await request.get('/api/runs')).status()).toBe(401)
  const next = await unlock()
  expect(await (await request.get('/api/runs')).json()).toEqual({ runs: [run] })
  expect(await (await request.post('/api/runs', { headers: next, data: input })).json()).toEqual(run)
})

async function review(page: Page, openWith: 'click' | 'tap' | 'keyboard' = 'click') {
  await page.getByLabel('Time limit (minutes)').fill('30')
  await page.getByLabel('Cost limit (USD)').fill('1.25')
  const opener = page.getByRole('button', { name: 'Review limits' })
  await expect(opener).toBeEnabled()
  const primary = await opener.evaluate(el => getComputedStyle(el).backgroundColor)
  expect(primary).not.toBe('rgba(0, 0, 0, 0)')
  const filled = (scope: Page | Locator) => scope.getByRole('button').evaluateAll((buttons, color) => buttons
    .filter(el => getComputedStyle(el).backgroundColor === color).map(el => el.textContent?.trim()), primary)
  expect(await filled(page)).toEqual(['Review limits'])
  if (openWith === 'keyboard') {
    await page.keyboard.press('Tab')
    await expect(opener).toBeFocused()
    await page.keyboard.press('Enter')
  } else if (openWith === 'tap') await opener.tap()
  else await opener.click()
  const dialog = page.getByRole('dialog', { name: 'Start this run?' })
  const back = dialog.getByRole('button', { name: 'Back' })
  const start = dialog.getByRole('button', { name: 'Start run' })
  await expect(back).toBeFocused()
  await expect(back).toHaveCSS('outline-width', '3px')
  await expect(back).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(start).toHaveCSS('background-color', primary)
  expect(await filled(dialog)).toEqual(['Start run'])
  for (const item of [input.fork, input.base, '30 min', '$1.25']) await expect(dialog).toContainText(item)
  await expect(dialog).toHaveJSProperty('scrollTop', 0)
  await expect(dialog.getByRole('heading', { name: 'Start this run?' })).toBeInViewport({ ratio: 1 })
  await expect(dialog.getByText(/No repository will be read or changed/)).toBeInViewport({ ratio: 1 })
  await expect(back).toBeInViewport({ ratio: 1 })
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
  return start
}

async function holdHistoryRead(page: Page, heldRead: number, reply: (route: Route, read: number) => Promise<void>) {
  const methods: string[] = []
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route(url => url.pathname === '/api/runs', async (route, request) => {
    methods.push(request.method())
    if (request.method() !== 'GET') return route.abort()
    const read = methods.length
    if (read === heldRead) await pending
    await reply(route, read)
  })
  return { methods, release }
}

test('Runs history shows Loading until the empty ledger responds, even without an adapter', async ({ page }) => {
  const history = await holdHistoryRead(page, 1, route => route.continue())
  await openStatus(page)
  const recent = page.getByRole('region', { name: 'Recent runs' })
  const loading = recent.getByText('Loading recent runs…')
  const empty = recent.getByRole('heading', { name: 'No runs yet.' })
  const refresh = recent.getByRole('button', { name: 'Refresh list' })
  const review = page.getByRole('button', { name: 'Review limits' })
  await expect.poll(() => history.methods).toEqual(['GET'])
  await expect(loading).toBeVisible()
  await expect(empty).toHaveCount(0)
  await expect(refresh).toBeDisabled()
  await expect(review).toBeDisabled()

  history.release()
  await expect(empty).toBeVisible()
  await expect(loading).toHaveCount(0)
  await expect(recent.getByRole('listitem')).toHaveCount(0)
  await expect(recent.getByRole('alert')).toHaveCount(0)
  await expect(refresh).toBeEnabled()
  await expect(review).toBeEnabled()
  expect(history.methods).toEqual(['GET'])
})

test('Runs history keeps a blocked receipt visibly stale after a failed refresh until a read-only Retry', async ({ page }) => {
  const blocked: Run = {
    ...input, id: randomUUID(), createdAt: '2026-01-01T12:00:00.000Z', status: 'Blocked', version: 2,
  }
  const fresh: Run = {
    ...blocked, id: randomUUID(), replayKey: randomUUID(), createdAt: '2026-01-01T12:01:00.000Z', status: 'Acknowledged',
  }
  const history = await holdHistoryRead(page, 2, (route, read) => {
    if (read === 2) return route.fulfill({ status: 503, json: { error: 'Run list unavailable' } })
    return route.fulfill({ json: { runs: read === 1 ? [blocked] : [fresh, blocked] } })
  })
  await openStatus(page)
  const recent = page.getByRole('region', { name: 'Recent runs' })
  const rows = recent.getByRole('listitem')
  const refresh = recent.getByRole('button', { name: 'Refresh list' })
  const retry = recent.getByRole('button', { name: 'Retry' })
  const review = page.getByRole('button', { name: 'Review limits' })
  const alert = recent.getByRole('alert')
  const receipt = recent.getByText(blocked.id, { exact: true })
  await rows.locator('summary', { hasText: 'Blocked' }).click()
  await expect(receipt).toBeVisible()
  await expect(recent.getByText('The local echo adapter was unavailable. Nothing was sent.')).toBeVisible()
  await expect(alert).toHaveCount(0)
  await expect(review).toBeEnabled()
  expect(history.methods).toEqual(['GET'])

  await refresh.click()
  await expect.poll(() => history.methods).toEqual(['GET', 'GET'])
  await expect(refresh).toBeDisabled()
  await expect(review).toBeDisabled()
  await expect(receipt).toBeVisible()
  history.release()
  await expect(alert).toBeVisible()
  await expect(alert).toHaveText('This list may be out of date. Retry before starting.')
  await expect(receipt).toBeVisible()
  await expect(rows.locator('summary strong')).toHaveText(['Blocked'])
  await expect(recent.getByText('No runs yet.')).toHaveCount(0)
  await expect(review).toBeDisabled()
  await expect(retry).toBeEnabled()
  expect(history.methods).toEqual(['GET', 'GET'])

  await retry.click()
  await expect(rows.locator('summary strong')).toHaveText(['Acknowledged', 'Blocked'])
  await rows.first().locator('summary').click()
  await expect(rows.first().getByText(fresh.id, { exact: true })).toBeVisible()
  await expect(receipt).toBeVisible()
  await expect(alert).toHaveCount(0)
  await expect(retry).toHaveCount(0)
  await expect(refresh).toBeEnabled()
  await expect(review).toBeEnabled()
  expect(history.methods).toEqual(['GET', 'GET', 'GET'])
})

test('bounded limits reject invalid entries and review the fixed local scope without starting', async ({ page }) => {
  let starts = 0
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/runs') starts++
  })
  await openStatus(page)
  const panel = page.getByRole('region', { name: 'Start a run' })
  const target = `${input.fork} · ${input.base}`
  await expect(panel.getByText(target, { exact: true })).toBeVisible()
  await expect(panel.getByText('Local echo only. No repository access, model charges or changes. One fix maximum.', { exact: true })).toBeVisible()
  await expect(panel.locator('input, select, textarea, button')).toHaveCount(3)
  const time = panel.getByRole('textbox', { name: 'Time limit (minutes)' })
  const cost = panel.getByRole('textbox', { name: 'Cost limit (USD)' })
  const opener = panel.getByRole('button', { name: 'Review limits' })
  await expect(opener).toBeEnabled()

  // Keep the other limit valid so each rejection stands on its own.
  await cost.fill('1.25')
  for (const [field, hint, entries] of [
    [time, '1–390 whole minutes', ['', '0', '391', '1.5']],
    [cost, '$0.01–$3.00 with up to two decimal places', ['', '0.00', '3.01', '1.001']],
  ] as const) {
    await expect(field).toHaveAccessibleDescription(hint)
    for (const entry of entries) {
      await field.fill(entry)
      await opener.click()
      await expect(field).toBeFocused()
      await expect(field).toHaveAttribute('aria-invalid', 'true')
      await expect(field).toHaveAccessibleDescription(`Enter ${hint}`)
      await expect(panel.getByText(`Enter ${hint}`, { exact: true })).toBeVisible()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      expect(starts).toBe(0)
    }
    await field.fill('1')
    await expect(field).toHaveAttribute('aria-invalid', 'false')
    await expect(field).toHaveAccessibleDescription(hint)
  }

  const dialog = page.getByRole('dialog', { name: 'Start this run?' })
  const consequence = 'Send one local echo. No repository will be read or changed.'
  for (const [minutes, usd] of [['1', '0.01'], ['390', '3.00']] as const) {
    await time.fill(minutes)
    await cost.fill(usd)
    await opener.click()
    await expect(dialog).toHaveAccessibleDescription(consequence)
    await expect(dialog.getByText(consequence, { exact: true })).toBeVisible()
    await expect(dialog.locator('dt:visible')).toHaveText(['Target', 'Time limit', 'Cost limit', 'Max fixes'])
    await expect(dialog.locator('dd:visible')).toHaveText([target, `${minutes} min`, `$${usd}`, '1'])
    await expect(dialog.locator('input, select, textarea')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Back' }).click()
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    expect(starts).toBe(0)
  }
})

echoTest('acknowledged runs survive a SQLite restart in order without new starts on reload or unlock', async ({ page, site }) => {
  await openStatus(page)
  await expect(page.getByText('No runs yet.')).toBeVisible()
  const posts: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
  })
  const waitForRuns = (method: 'GET' | 'POST') => page.waitForResponse(response =>
    response.url() === `${site.url}/api/runs` && response.request().method() === method, { timeout: 5000 })
  const runs: Run[] = []
  const rows = page.getByRole('region', { name: 'Recent runs' }).getByRole('listitem')
  async function expectList(response: Response) {
    expect(response.status()).toBe(200)
    expect(await response.json()).toEqual({ runs })
    await expect(rows.locator('summary strong')).toHaveText(runs.map(run => run.status))
  }

  for (let i = 0; i < 3; i++) {
    const start = await review(page)
    const [reply, list] = await Promise.all([waitForRuns('POST'), waitForRuns('GET'), start.click()])
    expect(reply.status()).toBe(201)
    const receipt: Run = await reply.json()
    expect(receipt).toMatchObject({ status: 'Acknowledged', version: 2, limits: input.limits })
    runs.unshift(receipt) // Recent runs is newest first.
    await expectList(list)
  }
  expect(new Set(runs.map(run => run.id)).size).toBe(3)
  expect(posts).toEqual(['/api/runs', '/api/runs', '/api/runs'])
  posts.length = 0

  await site.restart()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Unlock Open Guard')
  await expect(page.getByLabel('Startup secret')).toBeFocused()
  await expect(page.getByRole('button', { name: 'Review limits' })).toHaveCount(0)
  expect(posts).toEqual([])

  await enterFixture(page)
  const [restored] = await Promise.all([waitForRuns('GET'), page.keyboard.press('Enter')])
  await expectList(restored)
  for (const [index, run] of runs.entries()) {
    const row = rows.nth(index)
    await row.locator('summary').click()
    await expect(row.getByText(run.id, { exact: true })).toBeVisible()
  }
  expect(posts).toEqual(['/api/unlock'])
})

for (const [width, colorScheme] of [[1440, 'light'], [390, 'dark'], [320, 'light']] as const) {
  const mobile = width < 760
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13']!
  echoTest.describe(`${width} ${colorScheme}`, () => {
    echoTest.use({
      ...(mobile ? { userAgent, deviceScaleFactor, isMobile, hasTouch } : {}), colorScheme,
      viewport: { width, height: 844 }, reducedMotion: mobile ? 'reduce' : 'no-preference',
    })
    echoTest('review, cancel, confirm and read the persisted row with keyboard and touch', async ({ page }) => {
      await openStatus(page)
      await expect(page.getByText('No runs yet.')).toBeVisible()
      await expect(page.locator('.expiry')).toHaveText('Session ends in 8 h')
      await expect(page.locator('.expiry time')).toHaveAttribute('datetime', /Z$/)
      const commands = page.getByRole('button', { name: 'Commands' })
      await expect(commands).toBeVisible()
      await expect(commands.locator('kbd')).toBeVisible({ visible: !mobile })
      const starts: string[] = []
      page.on('request', req => {
        if (req.url().endsWith('/api/runs') && req.method() === 'POST') starts.push(req.method())
      })
      await review(page)
      await checkAccessibility(page)
      await page.keyboard.press('Escape')
      await expect(page.getByRole('button', { name: 'Review limits' })).toBeFocused()
      expect(starts).toHaveLength(0)
      const action = await review(page)
      if (mobile) await action.tap()
      else {
        await page.keyboard.press('Tab')
        await expect(action).toBeFocused()
        await page.keyboard.press('Enter')
      }
      await expect(page.getByText('Acknowledged', { exact: true })).toBeVisible()
      await expect(page.getByRole('button', { name: 'Review limits' })).toBeFocused()
      await page.reload()
      const row = page.locator('summary')
      await expect(row).toContainText('Acknowledged')
      await page.keyboard.press('j')
      await expect(row).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(page.getByText('30 min · $1.25 · 1 fix maximum')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await checkAccessibility(page)
      expect(starts).toHaveLength(1)
    })
  })
}

for (const touch of [true, false]) {
  const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13 landscape']!
  const viewport = touch ? { width: 844, height: 320 } : { width: 800, height: 600 }
  test.describe(touch ? '844x320 landscape touch' : '800x600 at 200% root CSS magnification', () => {
    test.use({
      ...(touch ? { userAgent, deviceScaleFactor, isMobile, hasTouch } : {}),
      viewport, colorScheme: touch ? 'dark' : 'light', reducedMotion: 'reduce',
    })
    test('confirmation keeps safe focus and consequences in view and returns to Review without starting', async ({ page }) => {
      const status = await openStatus(page)
      if (!touch) await page.evaluate(() => { document.documentElement.style.zoom = '200%' })
      await expect(status).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
      let posts = 0
      page.on('request', request => { if (request.method() === 'POST') posts++ })
      const opener = page.getByRole('button', { name: 'Review limits' })
      const start = await review(page, touch ? 'tap' : 'keyboard')
      const dialog = page.getByRole('dialog')
      const back = dialog.getByRole('button', { name: 'Back' })
      for (const action of [back, start]) {
        await expect(action).toHaveCSS('transition-duration', '0s')
        await expect(action).toHaveCSS('transform', 'none')
        await expect(action).toBeInViewport({ ratio: 1 })
      }
      await checkAccessibility(page)
      await expect(back).toBeFocused()
      await expect(back).toBeInViewport({ ratio: 1 })
      await expect(dialog).toHaveJSProperty('scrollTop', 0)
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
      await page.keyboard.press('Tab')
      await expect(start).toBeFocused()
      await expect(start).toBeInViewport({ ratio: 1 })
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(opener).toBeFocused()
      if (touch) {
        await opener.tap()
        await expect(back).toBeFocused()
        await back.tap()
        await expect(opener).toBeFocused()
      }
      expect(posts).toBe(0)
    })
  })
}

test('missing adapter persists a blocked attempt without claiming a successful start', async ({ page }) => {
  await openStatus(page)
  const action = await review(page)
  await action.click()
  await expect(page.getByText(/local echo adapter is unavailable/)).toBeVisible()
  await page.reload()
  await expect(page.locator('summary')).toContainText('Blocked')
  await expect(page.getByText('No runs yet.')).toHaveCount(0)
  await checkAccessibility(page)
})

test('a failed marker readback sends nothing and one read-only Retry clears the never-sent start', async ({ page, site }) => {
  await openStatus(page)
  await expect(page.getByText('No runs yet.')).toBeVisible()
  const requests: string[] = []
  page.on('request', request => {
    if (request.method() === 'POST') requests.push('POST')
    else if (new URL(request.url()).pathname === '/api/runs') {
      requests.push(request.url() === `${site.url}/api/runs` ? request.method() : 'unexpected lookup')
    }
  })

  const start = await review(page)
  const marker = 'open-guard:pending-start'
  const probe = await page.evaluateHandle(marker => {
    sessionStorage.setItem('unrelated', 'tab')
    localStorage.setItem('unrelated', 'origin')
    const { setItem, getItem } = Storage.prototype
    let writes = 0
    let failures = 0
    let written = ''
    Storage.prototype.setItem = function (key, value) {
      setItem.call(this, key, value)
      if (this === sessionStorage && key === marker) {
        writes++
        written = value
      }
    }
    Storage.prototype.getItem = function (key) {
      // Leave the empty preflight and every other storage read native.
      if (this === sessionStorage && key === marker && writes === 1 && failures === 0) {
        failures++
        throw new Error('Synthetic readback failure')
      }
      return getItem.call(this, key)
    }
    return {
      restore() { Object.assign(Storage.prototype, { setItem, getItem }) },
      evidence() { return { writes, failures, matches: !!written && sessionStorage.getItem(marker) === written } },
    }
  }, marker)
  try {
    await start.click()
  } finally {
    await probe.evaluate(state => state.restore())
  }

  const feedback = page.getByText(/Could not save the start in this tab\. Nothing was sent\. Retry checks tab storage and the ledger\./)
  const opener = page.getByRole('button', { name: 'Review limits' })
  await expect(feedback).toBeVisible()
  await expect(opener).toBeDisabled()
  await checkAccessibility(page)
  expect(await probe.evaluate(state => state.evidence())).toEqual({ writes: 1, failures: 1, matches: true })
  expect(requests).toEqual([])

  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(feedback).toHaveCount(0)
  await expect(page.getByText('No runs yet.')).toBeVisible()
  await expect(opener).toBeEnabled()
  expect(await page.evaluate(marker => sessionStorage.getItem(marker) === null &&
    sessionStorage.getItem('unrelated') === 'tab' && localStorage.getItem('unrelated') === 'origin', marker)).toBe(true)
  expect(requests).toEqual(['GET'])
  await opener.click()
  await expect(page.getByRole('dialog', { name: 'Start this run?' })).toBeVisible()
  await page.getByRole('button', { name: 'Back' }).click()
  expect(requests).toEqual(['GET'])
})

test('an interrupted start before reservation stays on hold across reload, Retry and a new unlock', async ({ page, site }) => {
  await openStatus(page)
  let posts = 0
  let checks = 0
  let key = ''
  await page.route('**/api/runs', async route => {
    if (route.request().method() !== 'POST') return route.continue()
    posts++
    key = route.request().postDataJSON().replayKey
    return route.abort() // No reservation, but the tab cannot know that.
  })
  page.on('request', request => {
    if (request.method() === 'GET' && request.url().endsWith(`/api/runs?replayKey=${key}`)) checks++
  })
  const verifyHold = async () => {
    await expect(page.getByText(/No receipt yet/)).toBeVisible()
    await expect(page.getByRole('button', { name: 'Review limits' })).toBeDisabled()
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await page.evaluate(expected => localStorage.length === 0 && sessionStorage.length === 1 &&
      sessionStorage.getItem('open-guard:pending-start') === expected, key)).toBe(true)
  }
  await (await review(page)).click()
  await verifyHold()
  await page.reload()
  await verifyHold()
  await page.getByRole('button', { name: 'Retry' }).click()
  await expect(page.getByRole('button', { name: 'Retry' })).toBeEnabled()
  await verifyHold()
  await site.restart()
  await openStatus(page)
  await verifyHold()
  expect({ posts, checks }).toEqual({ posts: 1, checks: 4 })
  await checkAccessibility(page)
})

test.describe('unknown receipt', () => {
  test.use({ echo: { start: async () => ({ status: 'Requested' as const }) } })
  test('a lost start reply is reconciled only by reading and holds further starts', async ({ page }) => {
    await openStatus(page)
    let posts = 0
    await page.route('**/api/runs', async route => {
      if (route.request().method() === 'GET') return route.continue()
      posts++
      await route.fetch()
      await route.abort()
    })
    await (await review(page)).click()
    await expect(page.locator('summary')).toContainText('Requested')
    const reviewButton = page.getByRole('button', { name: 'Review limits' })
    await expect(reviewButton).toBeDisabled()
    await page.getByRole('button', { name: 'Refresh list' }).click()
    await expect(page.getByText(/New starts are on hold/)).toBeVisible()
    await page.reload()
    await expect(page.locator('summary')).toContainText('Requested')
    await expect(reviewButton).toBeDisabled()
    expect(posts).toBe(1)
    await checkAccessibility(page)
  })
})
