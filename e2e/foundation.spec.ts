import { devices, expect, type Page, type Route } from 'playwright/test'
import { checkAccessibility, monitor, openStatus, openUnlock, test } from './fixtures'

async function holdFirstCheck(page: Page, fail: (route: Route) => Promise<void>) {
  let attempts = 0
  let release!: () => void
  const pending = new Promise<void>(resolve => { release = resolve })
  await page.route('**/api/health', async route => {
    attempts++
    if (attempts > 1) return route.continue() // Retry against the real listener.
    await pending
    await fail(route)
  })
  return { release, attempts: () => attempts }
}

test('the built server checks SQLite and never serves the app for API misses', async ({ request }) => {
  const health = await request.get('/api/health')
  expect(health.status()).toBe(200)
  expect(await health.json()).toEqual({ ready: true })
  for (const url of ['/api', '/api/unknown', '/api/unknown.html']) {
    const miss = await request.get(url, { headers: { accept: 'text/html' } })
    expect(miss.status()).toBe(404)
    expect(miss.headers()['content-type']).toContain('application/json')
    expect(await miss.json()).toEqual({ error: 'Not found' })
  }
})

test('initial load has no errors and links a working SVG favicon', async ({ page, request, headless }) => {
  const { responses, expectClean } = monitor(page)
  await openUnlock(page)
  expect(responses.get(page.url())).toBe(200)
  const icon = page.locator('head link[rel~="icon"]')
  await expect(icon).toHaveAttribute('type', 'image/svg+xml')
  const href = await icon.evaluate((link: HTMLLinkElement) => link.href)
  expect(new URL(href).origin).toBe(new URL(page.url()).origin)

  // Headless Chrome may skip favicon discovery. Only count real page traffic here.
  if (!headless) await expect.poll(() => responses.get(href)).toBe(200)
  expectClean()

  // Independently verify the linked asset in both modes, without following redirects.
  const asset = await request.get(href, { maxRedirects: 0 })
  expect(asset.status()).toBe(200)
  expect(asset.headers()['cache-control']).toBe('public, max-age=0')
  expect(asset.headers()['content-type']).toMatch(/^image\/svg\+xml(?:;|$)/i)
  const mark = await page.evaluate(svg => {
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
    return root instanceof SVGSVGElement ? root.querySelector('path')?.getAttribute('d') : null
  }, await asset.text())
  expect(mark).toBe('M23 6H7v20h16M25 6v6m0 8v6')
})

test('the page follows the generated typography and control radius', async ({ page }) => {
  const button = await openStatus(page)
  const title = page.getByRole('heading', { level: 1 })
  await expect(title).toHaveCSS('font-size', '32px')
  await expect(button).toHaveCSS('border-radius', '2px')

  // Changing the variables must reach the rendered elements, not just the stylesheet.
  await page.addStyleTag({ content: `:root {
    --brand-font: monospace; --brand-size-body: 18px; --brand-size-title: 30px;
    --brand-weight-body: 500; --brand-weight-label: 700; --brand-weight-title: 800;
    --brand-track-heading: -.1em; --brand-radius: 5px;
  }` })
  const body = page.locator('body')
  await expect(body).toHaveCSS('font-family', 'monospace')
  await expect(body).toHaveCSS('font-size', '18px')
  await expect(body).toHaveCSS('font-weight', '500')
  await expect(title).toHaveCSS('font-size', '30px')
  await expect(title).toHaveCSS('font-weight', '800')
  await expect(title).toHaveCSS('letter-spacing', '-3px')
  await expect(page.locator('svg text')).toHaveCSS('font-weight', '800')
  await expect(button).toHaveCSS('font-weight', '700')
  await expect(button).toHaveCSS('border-radius', '5px')
})

const themes = {
  light: { canvas: 'rgb(251, 248, 241)', ink: 'rgb(36, 39, 44)', accent: 'rgb(33, 71, 189)', positive: 'rgb(36, 96, 68)' },
  dark: { canvas: 'rgb(24, 26, 34)', ink: 'rgb(244, 241, 232)', accent: 'rgb(168, 186, 255)', positive: 'rgb(155, 215, 181)' },
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`1440 ${colorScheme}: keyboard-only check and accessible result`, async ({ page }) => {
    await page.emulateMedia({ colorScheme })
    const button = await openStatus(page)
    const colors = themes[colorScheme]
    await expect(page.locator('body')).toHaveCSS('background-color', colors.canvas)
    await expect(page.locator('body')).toHaveCSS('color', colors.ink)
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(button).toHaveCSS('color', colors.accent)
    const primary = page.getByRole('button', { name: 'Review limits' })
    await expect(primary).toBeEnabled()
    await expect(primary).toHaveCSS('background-color', colors.accent)
    await checkAccessibility(page)
    await page.keyboard.press('Tab')
    await expect(button).toBeFocused()
    await expect(button).toHaveCSS('outline-width', '3px')
    await expect(button).toHaveCSS('outline-color', colors.accent)
    await page.keyboard.down('Space')
    await expect(button).toHaveCSS('transition-duration', '0s')
    await expect(button).toHaveCSS('transform', 'none')
    const checked = page.waitForResponse('**/api/health')
    await page.keyboard.up('Space')
    expect((await checked).status()).toBe(200)
    const result = page.getByRole('status')
    await expect(result).toHaveText('The server and database are ready.')
    await expect(result).toHaveCSS('color', colors.positive)
    await expect(button).toBeFocused()
    await checkAccessibility(page)
  })
}

test('forced colors and reduced motion keep keyboard focus and distinguish pending without shifting', async ({ page }) => {
  const check = await holdFirstCheck(page, route => route.continue())
  const button = await openStatus(page)
  const bounds = await button.boundingBox()
  expect(bounds).not.toBeNull()
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })

  async function expectFocusedEdge(style: 'solid' | 'dashed') {
    await expect(button).toBeFocused()
    await expect(button).toHaveCSS('outline-width', '3px')
    await expect(button).toHaveCSS('forced-color-adjust', 'auto')
    await expect(button).toHaveCSS('border-width', '2px')
    await expect(button).toHaveCSS('border-style', style)
    const face = await button.evaluate(el => getComputedStyle(el).backgroundColor)
    await expect(button).not.toHaveCSS('border-top-color', face)
    expect(await button.boundingBox()).toEqual(bounds)
  }

  await page.keyboard.press('Tab')
  await expect(button).toBeEnabled()
  await expectFocusedEdge('solid')
  await page.keyboard.press('Enter')
  await expect.poll(check.attempts).toBe(1)
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(page.getByRole('status')).toHaveText('Checking the server and database…')
  await expect(button).toHaveCSS('box-shadow', 'none')
  await expectFocusedEdge('dashed')
  check.release()
  await expect(page.getByRole('status')).toHaveText('The server and database are ready.')
  await expect(button).toBeEnabled()
  await expectFocusedEdge('solid')
})

test('a delayed 503 keeps keyboard focus and reports a failed database check', async ({ page }) => {
  const check = await holdFirstCheck(page, route => route.fulfill({ status: 503, json: { ready: false } }))
  const button = await openStatus(page)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect.poll(check.attempts).toBe(1)
  await expect(button).toBeDisabled()
  await expect(button).toBeFocused()
  await expect(button).toHaveCSS('outline-width', '3px')
  await expect(button).toHaveCSS('background-color', 'rgb(255, 253, 250)')
  await expect(button).toHaveCSS('color', 'rgb(83, 89, 99)')
  await page.keyboard.press('Space')
  check.release()
  await expect(page.getByRole('status')).toHaveText('The server responded, but the database check failed.')
  await expect(button).toBeEnabled()
  await expect(button).toBeFocused()
  expect(check.attempts()).toBe(1)
  await checkAccessibility(page)
})

const { userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['iPhone 13']!
const touch = { userAgent, deviceScaleFactor, isMobile, hasTouch }

for (const width of [390, 320]) {
  test.describe(`${width}px touch`, () => {
    test.use({ ...touch, viewport: { width, height: 844 } })

    test('fits without horizontal scrolling and responds to a tap', async ({ page }) => {
      const button = await openStatus(page)
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
      await expect(button).toBeInViewport({ ratio: 1 })
      const box = await button.boundingBox()
      expect(box?.width).toBeGreaterThanOrEqual(44)
      expect(box?.height).toBeGreaterThanOrEqual(44)
      await button.tap()
      await expect(page.getByRole('status')).toHaveText('The server and database are ready.')
      await expect(button).toHaveCSS('text-decoration-line', 'none')
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
      await checkAccessibility(page)
    })
  })
}

test.describe('320px dark touch', () => {
  test.use({ ...touch, viewport: { width: 320, height: 844 }, colorScheme: 'dark' })

  test('a pending check ignores a second tap, then allows one retry after network failure', async ({ page }) => {
    const check = await holdFirstCheck(page, route => route.abort())
    const button = await openStatus(page)
    const status = page.getByRole('status')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(button).toHaveCSS('color', themes.dark.accent)
    await button.tap()
    await expect.poll(check.attempts).toBe(1)
    await expect(status).toHaveText('Checking the server and database…')
    await expect(button).toBeDisabled()
    await expect(button).toHaveCSS('background-color', 'rgb(34, 38, 48)')
    await expect(button).toHaveCSS('color', 'rgb(203, 203, 211)')
    await expect(button).toHaveCSS('opacity', '1')
    await expect(button).toHaveCSS('box-shadow', /inset/)

    // A locator tap would wait for aria-disabled to clear instead of testing the guard.
    const box = await button.boundingBox()
    if (!box) throw new Error('Check status is not visible')
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await checkAccessibility(page)
    expect(check.attempts()).toBe(1)
    await expect(button).toBeDisabled()
    check.release()

    await expect(status).toHaveText('Could not verify readiness. Check the local server and try again.')
    await expect(status).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
    await expect(button).toBeEnabled()
    await expect(button).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
    await expect(button).toHaveCSS('color', themes.dark.accent)
    await checkAccessibility(page)

    const retry = page.waitForResponse('**/api/health')
    await button.tap()
    expect((await retry).status()).toBe(200)
    await expect(status).toHaveText('The server and database are ready.')
    await expect(button).toBeEnabled()
    expect(check.attempts()).toBe(2)
    await checkAccessibility(page)
  })

  test('wrapped readiness feedback stays fully visible with wider font metrics', async ({ page }) => {
    const check = await holdFirstCheck(page, route => route.abort())
    const button = await openStatus(page)
    // Exercise extra line wrapping even on platforms with a compact system font.
    await page.addStyleTag({ content: ':root { --brand-font: monospace; }' })
    const status = page.getByRole('status')
    await expect(button).toBeInViewport({ ratio: 1 })
    await button.tap()
    await expect(status).toHaveText('Checking the server and database…')
    await expect(status).toBeInViewport({ ratio: 1 })
    check.release()
    await expect(status).toHaveText('Could not verify readiness. Check the local server and try again.')
    await expect(status).toBeInViewport({ ratio: 1 })
  })
})

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`pointer feedback with motion preference: ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion })
    const button = await openStatus(page)
    await button.hover()
    await page.mouse.down()
    if (reducedMotion === 'reduce') {
      await expect(button).toHaveCSS('transition-duration', '0s')
      await expect(button).toHaveCSS('transform', 'none')
    } else {
      await expect(button).toHaveCSS('transition-property', 'transform')
      await expect(button).toHaveCSS('transition-duration', '0.12s')
      await expect(button).toHaveCSS('transition-timing-function', 'cubic-bezier(0.23, 1, 0.32, 1)')
      await expect(button).toHaveCSS('transform', 'matrix(0.97, 0, 0, 0.97, 0, 0)')
    }
    await page.mouse.up()
    await expect(button).toHaveCSS('transform', 'none')
    await expect(page.getByRole('status')).toHaveText('The server and database are ready.')
    await checkAccessibility(page)
  })
}
