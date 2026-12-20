import { devices, expect } from 'playwright/test'
import { checkAccessibility, enterFixture, monitor, openStatus, openUnlock, test } from './fixtures'

const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13']!
const touch = { userAgent, deviceScaleFactor, isMobile, hasTouch }

for (const [width, colorScheme] of [[1440, 'light'], [1440, 'dark'], [390, 'light'], [320, 'dark']] as const) {
  test.describe(`${width} ${colorScheme}`, () => {
    const mobile = width < 760
    const reduced = colorScheme === 'dark'
    test.use({
      ...(mobile ? touch : {}), colorScheme,
      viewport: { width, height: mobile ? 844 : 900 }, reducedMotion: reduced ? 'reduce' : 'no-preference',
    })
    test('Unlock, Runs and both dialogs load cleanly and pass axe', async ({ page }) => {
      const { expectClean } = monitor(page)
      async function checkScreen() {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await checkAccessibility(page)
        expectClean()
      }
      async function activate(label: string) {
        const button = page.getByRole('button', { name: label, exact: true })
        await expect(button).toBeInViewport({ ratio: 1 })
        expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        if (mobile) await button.tap()
        else await button.click()
      }
      const unlock = await openUnlock(page)
      await expect(page).toHaveURL(/\/unlock$/)
      await expect(page.getByLabel('Startup secret')).toHaveAttribute('type', 'password')
      await expect(page.getByRole('navigation')).toHaveCount(0)
      await checkScreen()
      await page.getByLabel('Startup secret').focus()
      await enterFixture(page)
      if (mobile) await activate('Unlock')
      else {
        await unlock.hover()
        await page.mouse.down()
        await expect(unlock).toHaveCSS('transition-duration', reduced ? '0s' : '0.12s')
        await expect(unlock).toHaveCSS('transform', reduced ? 'none' : 'matrix(0.97, 0, 0, 0.97, 0, 0)')
        await page.mouse.up()
      }
      await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeFocused()
      await expect(page).toHaveURL(/\/runs$/)
      await expect(page.getByRole('navigation').getByRole('link', { name: 'Runs' })).toHaveAttribute('aria-current', 'page')
      await expect(page.getByText('No runs yet.')).toBeVisible()
      await expect(page.getByRole('row')).toHaveCount(0)
      await checkScreen()
      await activate('Commands')
      const commands = page.getByRole('dialog', { name: 'Commands' })
      await expect(commands).toBeVisible()
      const rows = commands.locator('li button')
      await expect(rows).toHaveCount(3)
      const layout = await rows.evaluateAll(buttons => buttons.map(button => {
        const row = button.getBoundingClientRect()
        const label = document.createRange()
        label.selectNodeContents(button.firstChild!)
        const text = label.getBoundingClientRect()
        const cue = button.querySelector('kbd')?.getBoundingClientRect()
        return { start: text.left - row.left, height: row.height, end: cue && row.right - cue.right, gap: cue && cue.left - text.right }
      }))
      for (const row of layout) {
        expect(row.start).toBeCloseTo(0, 0)
        expect(row.height).toBeGreaterThanOrEqual(44)
      }
      expect(layout[2]?.end).toBeCloseTo(0, 0)
      expect(layout[2]?.gap).toBeGreaterThanOrEqual(8)
      await checkScreen()
      await activate('Close')
      await expect(page.getByRole('button', { name: 'Commands' })).toBeFocused()
      await activate('Shortcuts')
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
      await checkScreen()
      await activate('Close')
      await expect(page.getByRole('button', { name: 'Shortcuts' })).toBeFocused()
      const reload = await page.reload()
      expect(reload?.status()).toBe(200)
      expect(reload?.request().redirectedFrom()).toBeNull()
      await expect(page.getByText('No runs yet.')).toBeVisible()
      expectClean()
    })
  })
}

test.describe('dark landscape touch', () => {
  const { viewport } = devices['iPhone 13 landscape']!
  test.use({ ...touch, viewport, colorScheme: 'dark' })

  test('Shortcuts starts at the top on open and on switch from Commands', async ({ page }) => {
    const { expectClean } = monitor(page)
    await openStatus(page)
    const help = page.getByRole('button', { name: 'Shortcuts', exact: true })
    const commands = page.getByRole('button', { name: 'Commands' })
    const dialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' })
    const title = dialog.getByRole('heading', { name: 'Keyboard shortcuts' })

    async function expectStart() {
      await expect(dialog).toHaveJSProperty('scrollTop', 0)
      await expect(title).toBeFocused()
      await expect(title).toBeInViewport({ ratio: 1 })
      const rows = dialog.locator('dl > div')
      await expect(rows.first()).toBeInViewport({ ratio: 1 })
      await expect(rows.nth(1)).toBeInViewport({ ratio: 1 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
    }

    await help.tap()
    await expectStart()
    await page.keyboard.press('Tab')
    await expect(dialog.getByRole('checkbox')).toBeFocused()
    await page.keyboard.press('Tab')
    const close = dialog.getByRole('button', { name: 'Close' })
    await expect(close).toBeFocused()
    await expect(close).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width)
    await close.tap()
    await expect(help).toBeFocused()

    await commands.tap()
    await expect(page.getByRole('button', { name: 'Go to Runs' })).toBeFocused()
    await page.getByRole('button', { name: 'Keyboard shortcuts' }).tap()
    await expectStart()
    await page.keyboard.press('Escape')
    await expect(commands).toBeFocused()
    expectClean()
  })
})

for (const [width, height, zoom] of [[800, 600, '200%'], [400, 300, '100%']] as const) {
  test(`Runs reflows at ${width}x${height} with ${zoom} root CSS zoom`, async ({ page }) => {
    const { expectClean } = monitor(page)
    await page.setViewportSize({ width, height })
    const status = await openStatus(page)
    await page.evaluate(value => { document.documentElement.style.zoom = value }, zoom)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    for (const name of ['Commands', 'Shortcuts']) {
      const trigger = page.getByRole('button', { name, exact: true })
      await trigger.scrollIntoViewIfNeeded()
      await expect(trigger).toBeInViewport({ ratio: 1 })
      await trigger.click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeInViewport({ ratio: 1 })
      await expect(dialog.getByRole('heading')).toBeInViewport({ ratio: 1 })
      expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
      const close = dialog.getByRole('button', { name: 'Close' })
      await close.scrollIntoViewIfNeeded()
      await expect(close).toBeInViewport({ ratio: 1 })
      await close.click()
      await expect(trigger).toBeFocused()
    }
    await status.scrollIntoViewIfNeeded()
    await expect(status).toBeInViewport({ ratio: 1 })
    await status.click()
    await expect(page.getByRole('status')).toHaveText('The server and database are ready.')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    expectClean()
  })
}

test('keyboard only: real command selection, no invented runs, focus restoration and instant feedback', async ({ page }) => {
  const { expectClean } = monitor(page)
  const key = (name: string) => page.keyboard.press(name)
  const submit = await openUnlock(page)
  await key('?')
  await key('Backspace')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await enterFixture(page)
  await key('Tab')
  await expect(submit).toBeFocused()
  await page.keyboard.down('Space')
  await expect(submit).toHaveCSS('transform', 'none')
  await expect(submit).toHaveCSS('transition-duration', '0s')
  await page.keyboard.up('Space')
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toHaveText('Runs')
  for (const press of ['j', 'k', 'ArrowDown', 'ArrowUp', 'Enter']) {
    await key(press)
    await expect(title).toBeFocused()
    await expect(page.getByText('No runs yet.')).toBeVisible()
  }
  await expect(page.getByText('No run to open.')).toBeAttached()
  await key('Tab')
  const status = page.getByRole('button', { name: 'Check status' })
  await expect(status).toBeFocused()
  await key('?')
  await expect(page.getByRole('heading', { name: 'Keyboard shortcuts' })).toBeFocused()
  await key('Escape')
  await expect(status).toBeFocused()
  for (const shortcut of ['Control+k', 'Meta+k']) {
    await key(shortcut)
    const first = page.getByRole('button', { name: 'Go to Runs' })
    await expect(first).toBeFocused()
    await key('j')
    await expect(page.getByRole('button', { name: 'Go to local status' })).toBeFocused()
    await key('k')
    await expect(first).toBeFocused()
    await key('ArrowUp')
    await key('Enter')
    await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
    await key('Escape')
    await expect(status).toBeFocused()
  }
  await key('Control+k')
  await key('Enter')
  await expect(title).toBeFocused()
  expectClean()
})

test('Shortcuts can disable every character shortcut without disabling clicks, arrows or Cmd/Ctrl+K', async ({ page }) => {
  const { expectClean } = monitor(page)
  await openStatus(page)
  const help = page.getByRole('button', { name: 'Shortcuts', exact: true })
  const toggle = page.getByRole('checkbox', { name: /single-key shortcuts/ })
  const key = (name: string) => page.keyboard.press(name)
  await help.click()
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await key('Escape')
  await expect(help).toBeFocused()
  await key('?')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await key('Control+k')
  const first = page.getByRole('button', { name: 'Go to Runs' })
  await expect(first).toBeFocused()
  for (const press of ['j', 'k', '?']) {
    await key(press)
    await expect(first).toBeFocused()
  }
  await key('ArrowDown')
  await expect(page.getByRole('button', { name: 'Go to local status' })).toBeFocused()
  await key('ArrowUp')
  await key('Enter')
  await expect(page.getByRole('heading', { name: 'Runs', exact: true })).toBeFocused()
  await key('j')
  await key('k')
  await expect(page.getByText('No runs to select.')).toHaveCount(0)
  await help.click()
  await expect(toggle).not.toBeChecked()
  await key('Tab')
  await expect(toggle).toBeFocused()
  await key('Space')
  await expect(toggle).toBeChecked()
  await key('Escape')
  await key('?')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()
  expectClean()
})

test('only the single-key opt-out survives a reload in this tab', async ({ page }) => {
  const { expectClean } = monitor(page)
  await openStatus(page)
  const help = page.getByRole('button', { name: 'Shortcuts', exact: true })
  const toggle = page.getByRole('checkbox', { name: /single-key shortcuts/ })
  await help.click()
  await toggle.uncheck()
  await page.reload()
  await expect(help).toBeVisible()
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 1])
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.keyboard.press('Meta+k')
  const first = page.getByRole('button', { name: 'Go to Runs' })
  await expect(first).toBeFocused()
  for (const key of ['j', 'k']) {
    await page.keyboard.press(key)
    await expect(first).toBeFocused()
  }
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect(toggle).not.toBeChecked()
  await toggle.check()
  await page.reload()
  await expect(help).toHaveAttribute('aria-keyshortcuts', '?')
  expect(await page.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
  expectClean()
})

test('single-key shortcuts can still be disabled when tab storage is blocked', async ({ page }) => {
  const { expectClean } = monitor(page)
  await page.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('Storage blocked') } })
  })
  await openStatus(page)
  const help = page.getByRole('button', { name: 'Shortcuts', exact: true })
  await help.click()
  await page.getByRole('checkbox', { name: /single-key shortcuts/ }).uncheck()
  await page.getByRole('button', { name: 'Close' }).click()
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(help).toBeFocused()
  expectClean()
})

test('an idle Unlock tab can refresh an expired check without a secret verdict or address warning', async ({ page, clock }) => {
  await page.clock.install()
  await openUnlock(page)
  const duration = 15 * 60_000
  clock.offset += duration
  await page.clock.fastForward(duration)
  await enterFixture(page)
  const rejected = page.waitForResponse('**/api/unlock')
  await page.keyboard.press('Enter')
  expect((await rejected).status()).toBe(403)
  const alert = page.getByRole('alert')
  await expect(alert).toContainText(/unlock check may have expired/i)
  await expect(alert).toContainText(/refresh/i)
  await expect(alert).not.toContainText(/address|secret/i)
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Check session' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Startup secret')).toBeFocused()
  await enterFixture(page)
  await page.keyboard.press('Enter')
  await expect(page.getByText('No runs yet.')).toBeVisible()
})

for (const offset of [60_000, -60_000]) {
  test(`unlock, reload and expire with a ${offset} ms server clock offset`, async ({ page, clock }) => {
    const { expectClean } = monitor(page)
    clock.offset = offset
    await page.clock.install()
    await openStatus(page)
    // Reload with less time left than the skew. Neither clock direction should move expiry.
    const remaining = 30_000
    const elapsed = 8 * 3600_000 - remaining
    clock.offset += elapsed
    await page.clock.fastForward(elapsed)
    await expect(page.getByText('No runs yet.')).toBeVisible()
    await page.reload()
    await expect(page.getByText('No runs yet.')).toBeVisible()
    clock.offset += remaining
    await page.clock.fastForward(remaining)
    await expect(page.getByText(/Your session expired/)).toBeVisible()
    await expect(page.getByRole('navigation')).toHaveCount(0)
    expect((await page.request.get('/runs', { maxRedirects: 0 })).status()).toBe(302)
    expectClean()
  })
}

test('Unlock, authorized HTML and owner API responses are never stored', async ({ page }) => {
  const unlock = page.waitForResponse('/unlock')
  const submit = page.waitForResponse('/api/unlock')
  await openStatus(page)
  expect((await unlock).headers()['cache-control']).toBe('no-store')
  expect((await submit).headers()['cache-control']).toBe('no-store')

  // Unlock changes history in place. Request both protected documents from the listener.
  for (const path of ['/', '/runs']) {
    const session = page.waitForResponse('/api/session')
    const shell = await page.goto(path)
    expect(shell?.status()).toBe(200)
    expect(shell?.request().redirectedFrom()).toBeNull()
    expect(shell?.headers()['content-type']).toMatch(/^text\/html/)
    expect(shell?.headers()['cache-control'], path).toBe('no-store')
    expect((await session).headers()['cache-control']).toBe('no-store')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Runs')
  }
})

test('a same-origin restart sends a previously authorized Runs tab back to Unlock without a mutation', async ({ page, site }) => {
  const { expectClean } = monitor(page)
  await openStatus(page)
  const runs = await page.goto('/runs')
  expect(runs?.status()).toBe(200)
  expect(runs?.request().redirectedFrom()).toBeNull()
  await expect(page.getByText('No runs yet.')).toBeVisible()

  const mutations: string[] = []
  page.on('request', request => {
    if (request.method() !== 'GET') mutations.push(request.method())
  })
  await site.restart()
  const session = page.waitForResponse('/api/session')
  const unlock = await page.reload()
  const redirect = await unlock?.request().redirectedFrom()?.response()
  expect(redirect?.url()).toBe(`${site.url}/runs`)
  expect(redirect?.status()).toBe(302)
  expect(redirect?.headers().location).toBe('/unlock')
  expect(redirect?.headers()['cache-control']).toBe('no-store')
  expect(unlock?.status()).toBe(200)
  expect(unlock?.headers()['cache-control']).toBe('no-store')
  const check = await session
  expect(check.headers()['cache-control']).toBe('no-store')
  expect((await check.json()).unlocked).toBe(false)
  await expect(page).toHaveURL(/\/unlock$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Unlock Open Guard')
  await expect(page.getByRole('navigation')).toHaveCount(0)
  const input = page.getByLabel('Startup secret')
  await expect(input).toBeFocused()
  expect((await input.inputValue()).length).toBe(0)
  expect(mutations).toEqual([])
  expectClean()
})

test('the server protects browser routes and expiry dismisses an open dialog', async ({ page, clock }) => {
  const { expectClean } = monitor(page)
  for (const path of ['/', '/runs']) {
    const denied = await page.request.get(path, { maxRedirects: 0 })
    expect(denied.status()).toBe(302)
    expect(denied.headers().location).toBe('/unlock')
    expect(denied.headers()['cache-control']).toBe('no-store')
  }
  await page.clock.install()
  await openStatus(page)
  await page.keyboard.press('Control+k')
  await expect(page.getByRole('dialog')).toBeVisible()
  const duration = 8 * 3600_000
  clock.offset += duration
  await page.clock.fastForward(duration)
  await expect(page.getByRole('heading', { name: 'Unlock Open Guard' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('navigation')).toHaveCount(0)
  await expect(page.getByText(/Restart Open Guard/)).toBeVisible()
  await expect(page).toHaveURL(/\/unlock$/)
  expect((await page.request.get('/runs', { maxRedirects: 0 })).status()).toBe(302)
  await checkAccessibility(page)
  expectClean()
})
