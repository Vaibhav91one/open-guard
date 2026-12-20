import { writeFileSync } from 'node:fs'
import { devices, expect, type Locator, type Page } from 'playwright/test'
import { checkAccessibility, monitor, openStatus, test } from './fixtures'

const profiles = [
  ['desktop-light', 1440, 900, 'light', 'mouse', 'no-preference'],
  ['desktop-dark', 1440, 900, 'dark', 'mouse', 'no-preference'],
  ['touch-390', 390, 844, 'light', 'touch', 'no-preference'],
  ['stress-320', 320, 568, 'dark', 'touch', 'reduce'],
  ['landscape-844x320', 844, 320, 'dark', 'touch', 'reduce'],
  ['keyboard', 1440, 900, 'light', 'keyboard', 'no-preference'],
  ['reduced-motion', 1440, 900, 'dark', 'mouse', 'reduce'],
] as const

const maxScale = 0.98

async function samplePress(page: Page, review: Locator, reduced: boolean) {
  await review.hover()
  await expect(review).toHaveCSS('transform', 'none')
  // Capture the exact 3% transition target at pointerdown and at least 2% real shrinkage
  // in an active frame. Locator polling can miss the end of the 120 ms press.
  const observer = await review.evaluateHandle((button, { reduced, maxScale }) => {
    function uniformScale(transform: string) {
      if (transform === 'none') return null
      const { is2D, a, b, c, d, e, f } = new DOMMatrixReadOnly(transform)
      return is2D && a === d && b === 0 && c === 0 && e === 0 && f === 0 ? a : null
    }
    async function sample() {
      let movedOff = false
      function onMove(event: PointerEvent) {
        if (event.isTrusted && event.pointerType === 'mouse' && event.buttons === 0 && !button.matches(':hover')) movedOff = true
      }
      window.addEventListener('pointermove', onMove, true)
      const style = getComputedStyle(button)
      const down = style.transform
      const effect = button.getAnimations().find(a => a instanceof CSSTransition && a.transitionProperty === 'transform')?.effect
      const keyframes = effect instanceof KeyframeEffect ? effect.getKeyframes().map(frame => frame.transform) : []
      const deadline = performance.now() + 250
      for (;;) {
        await new Promise<number>(requestAnimationFrame)
        const active = button.matches(':active')
        const { transform, transitionDuration: duration } = style
        const scale = uniformScale(transform)
        if (reduced || !active || (scale !== null && scale <= maxScale) || performance.now() >= deadline) {
          window.removeEventListener('pointermove', onMove, true)
          return { active, transform, duration, down, keyframes, scale, interrupted: !active && movedOff }
        }
      }
    }
    let press: ReturnType<typeof sample> | undefined
    button.addEventListener('pointerdown', () => { press = sample() }, { once: true })
    return () => press
  }, { reduced, maxScale })
  await page.mouse.down()
  try {
    const press = await observer.evaluate(result => result())
    if (!press) throw new Error('Review limits did not receive pointerdown')
    // Headed Chrome can receive a native buttons=0 move during Playwright's hold.
    // Release that interrupted gesture away from Review so it cannot submit the form.
    if (press.interrupted) await page.mouse.move(0, 0)
    return press
  } finally {
    await page.mouse.up()
    await observer.dispose()
  }
}

async function pressReview(page: Page, review: Locator, reduced: boolean) {
  const first = await samplePress(page, review, reduced)
  let press = first
  if (first.interrupted) {
    await expect(page.getByRole('dialog')).toHaveCount(0)
    press = await samplePress(page, review, reduced)
  }
  expect(press.active).toBe(true)
  if (reduced) expect(press).toMatchObject({ down: 'none', transform: 'none', duration: '0s', keyframes: [] })
  else {
    expect(press.keyframes).toEqual(['none', 'scale(0.97)'])
    expect(press.duration).toBe('0.12s')
    expect(press.scale).toBeGreaterThanOrEqual(0.97)
    expect(press.scale).toBeLessThanOrEqual(maxScale)
  }
  return { ...press, realigned: first.interrupted }
}

for (const [profile, width, height, colorScheme, input, reducedMotion] of profiles) {
  test.describe(`Runs visual: ${profile}`, () => {
    const touch = input === 'touch'
    const keyboard = input === 'keyboard'
    const { isMobile, hasTouch, deviceScaleFactor } = devices['iPhone 13']!
    test.use({
      viewport: { width, height }, colorScheme, reducedMotion,
      ...(touch ? { isMobile, hasTouch, deviceScaleFactor } : {}),
    })

    test('review and safely return without starting', async ({ page, site, browser, channel, headless }, info) => {
      const { expectClean } = monitor(page)
      const runsMethods: string[] = []
      await page.route('**/*', (route, request) => {
        const { origin, pathname } = new URL(request.url())
        if (origin !== site.url) return route.abort()
        if (pathname === '/api/runs') runsMethods.push(request.method())
        if (request.method() !== 'GET' && pathname !== '/api/unlock') return route.abort()
        return route.continue()
      })

      const check = await openStatus(page)
      const title = page.getByRole('heading', { level: 1, name: 'Runs' })
      const review = page.getByRole('button', { name: 'Review limits' })
      const time = page.getByLabel('Time limit (minutes)')
      const cost = page.getByLabel('Cost limit (USD)')
      await expect(page.getByRole('heading', { name: 'No runs yet.' })).toBeVisible()
      await expect(review).toBeEnabled()
      const media = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight, coarse: matchMedia('(pointer: coarse)').matches,
        dark: matchMedia('(prefers-color-scheme: dark)').matches,
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      }))
      expect(media).toEqual({ width, height, coarse: touch, dark: colorScheme === 'dark', reduced: reducedMotion === 'reduce' })

      const accent = await check.evaluate(el => getComputedStyle(el).color)
      // Capture the actual viewport before axe or any interaction can move focus or scroll it.
      async function capture(state: string, scope: Locator, focus: Locator, primary: string) {
        await expect(focus).toBeFocused()
        await expect(focus).toBeInViewport({ ratio: 1 })
        if (keyboard || state === 'confirmation') await expect(focus).toHaveCSS('outline', `3px solid ${accent}`)
        await expect(scope.getByRole('button', { name: primary })).toHaveCSS('background-color', accent)
        const filled = await scope.getByRole('button').evaluateAll(buttons => buttons
          .filter(button => getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)')
          .map(button => button.textContent?.trim()))
        expect(filled).toEqual([primary])
        const layout = await scope.evaluate(el => ({
          focus: document.activeElement?.textContent?.trim(), outline: getComputedStyle(document.activeElement!).outline,
          scrollY, scrollTop: el.scrollTop, pageWidth: document.documentElement.scrollWidth, overflow: el.scrollWidth - el.clientWidth,
        }))
        expect(layout).toMatchObject({ pageWidth: width, overflow: 0 })
        if (!headless) await page.screenshot({ path: info.outputPath(`${profile}-${state}.png`), scale: 'css' })
        const accessibility = await scope.ariaSnapshot()
        const axe = await checkAccessibility(page)
        return { ...layout, filled, accessibility, axe }
      }

      const body = page.locator('body')
      const initial = await capture('runs', body, title, 'Review limits')
      expect(initial.scrollY).toBe(0)
      if (keyboard) {
        for (const control of [check, page.getByRole('button', { name: 'Refresh list' })]) {
          await page.keyboard.press('Tab')
          await expect(control).toBeFocused()
        }
      }
      for (const [field, value] of [[time, '30'], [cost, '1.25']] as const) {
        if (keyboard) await page.keyboard.press('Tab')
        else if (touch) await field.tap()
        else await field.click()
        await expect(field).toBeFocused()
        await page.keyboard.type(value)
      }
      let press
      if (keyboard) {
        await page.keyboard.press('Tab')
        await expect(review).toBeFocused()
        await expect(review).toHaveCSS('outline', `3px solid ${accent}`)
        await page.keyboard.press('Enter')
      } else if (touch) await review.tap()
      else press = await pressReview(page, review, media.reduced)

      const dialog = page.getByRole('dialog', { name: 'Start this run?' })
      const back = dialog.getByRole('button', { name: 'Back' })
      const start = dialog.getByRole('button', { name: 'Start run' })
      const consequence = 'Send one local echo. No repository will be read or changed.'
      await expect(dialog).toHaveAccessibleDescription(consequence)
      expect(await dialog.evaluate(el => el.matches(':modal'))).toBe(true)
      await expect(dialog).toHaveJSProperty('scrollTop', 0)
      await expect(dialog.locator('dd')).toHaveText(['Vaibhav91one/botui · main', '30 min', '$1.25', '1'])
      for (const item of [dialog.getByRole('heading'), dialog.getByText(consequence), dialog.locator('dl'), back, start]) {
        await expect(item).toBeVisible()
        await expect(item).toBeInViewport({ ratio: 1 })
      }
      for (const action of [back, start]) {
        await expect(action).toBeEnabled()
        if (media.reduced) await expect(action).toHaveCSS('transition-duration', '0s')
        if (touch) expect((await action.boundingBox())?.height).toBeGreaterThanOrEqual(44)
      }
      const confirmation = await capture('confirmation', dialog, back, 'Start run')
      if (keyboard) {
        await page.keyboard.press('Tab')
        await expect(start).toBeFocused()
        await expect(start).toHaveCSS('outline', `3px solid ${accent}`)
        await page.keyboard.press('Escape')
      } else if (touch) await back.tap()
      else await back.click()
      await expect(dialog).toHaveCount(0)
      await expect(time).toHaveValue('30')
      await expect(cost).toHaveValue('1.25')
      const returned = await capture('return', body, review, 'Review limits')
      expect(runsMethods).toEqual(['GET'])
      expectClean()
      if (!headless) writeFileSync(info.outputPath(`${profile}-checks.json`), JSON.stringify({
        profile, channel, version: browser.version(), headless, media, input, press, initial, confirmation, returned, runsMethods,
      }, null, 2))
    })
  })
}
