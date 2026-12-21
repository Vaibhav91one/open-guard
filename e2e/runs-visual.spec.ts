import { writeFileSync } from 'node:fs'
import { devices, expect, type Locator, type Page, type Route } from 'playwright/test'
import type { ControlSnapshot } from '../server/src/control.js'
import type { Run } from '../server/src/run-contract.js'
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

// Fictional records only. The control fixture intercepts the entire run API.
const receipt: Run = {
  id: '10000000-0000-4000-8000-000000000004', replayKey: '20000000-0000-4000-8000-000000000004',
  fork: 'Vaibhav91one/botui', base: 'main', limits: { minutes: 30, costCents: 125, maxFixes: 1 },
  createdAt: '2026-01-01T12:00:00.000Z', status: 'Acknowledged', version: 2,
}
const events = [
  { sequence: 1, time: receipt.createdAt, kind: 'Requested', step: 'start', summary: 'Local echo requested. Acknowledgment not confirmed.' },
  { sequence: 2, time: '2026-01-01T12:00:01.000Z', kind: 'Acknowledged', step: 'start', summary: 'Local echo acknowledged.' },
]
const api = `/api/runs/${receipt.id}`
const running: ControlSnapshot = { runId: receipt.id, version: 2, verified: { state: 'Running', canPause: true } }
const paused: ControlSnapshot = {
  runId: receipt.id, version: 4, verified: { state: 'Paused', canPause: false },
  latest: { verb: 'pause', replayKey: '30000000-0000-4000-8000-000000000004', status: 'Acknowledged', state: 'Paused' },
}
const maxScale = 0.98

function shouldSaveEvidence(headless: boolean) {
  return !headless || process.env.OPEN_GUARD_VISUAL_EVIDENCE === '1'
}

async function expectLocalAcknowledgment(recent: Locator) {
  const row = recent.getByRole('listitem')
  await expect(row).toHaveCount(1)
  await expect(row.locator('p:visible')).toHaveText([
    '#2 · 2026-01-01 12:00:01 UTC', 'Acknowledged · start', 'Local echo acknowledged.',
  ])
}

async function expectReadOnlyControls(main: Locator, snapshot: 'present' | 'unavailable') {
  const controls = main.getByRole('region', { name: 'Run controls' })
  const explanation = snapshot === 'present'
    ? 'A read-only snapshot cannot authorize a control.'
    : 'No current worker state has been verified for this run.'
  await expect(controls.getByText(explanation, { exact: true })).toBeVisible()
  await expect(controls.getByText('Omega has no guarded control call in this build', { exact: true })).toBeVisible()
  const buttons = ['Pause run', 'Resume run', 'Cancel run']
  await expect(controls.getByRole('button')).toHaveText(buttons)
  for (const name of buttons) await expect(controls.getByRole('button', { name, exact: true })).toBeDisabled()
}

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
    const device = width === 320 ? 'iPhone SE' : width === 844 ? 'iPhone 13 landscape' : 'iPhone 13'
    const { isMobile, hasTouch, deviceScaleFactor, userAgent } = devices[device]!
    test.use({
      viewport: { width, height }, colorScheme, reducedMotion,
      ...(touch ? { isMobile, hasTouch, deviceScaleFactor, userAgent } : {}),
    })

    test('read Runs in order and follow the fixture to Run detail', async ({ page, site, browser, channel, headless }, info) => {
      const { expectClean } = monitor(page)
      const reads: string[] = []
      const detailPath = `/runs/${receipt.id}`
      await page.route('**/*', (route, request) => {
        const { origin, pathname, search } = new URL(request.url())
        if (origin !== site.url || (request.method() !== 'GET' && pathname !== '/api/unlock')) return route.abort()
        if (!pathname.startsWith('/api/runs')) return route.continue()
        reads.push(pathname + search)
        if (pathname === '/api/runs') return route.fulfill({ json: { runs: [receipt] } })
        if (pathname === `/api${detailPath}`) return route.fulfill({ json: {
          run: receipt, events, log: events.map(row => row.summary).join('\n'), crew: [],
        } })
        return route.abort()
      })

      const check = await openStatus(page)
      const main = page.getByRole('main')
      const title = main.getByRole('heading', { level: 1 })
      const view = main.getByRole('link', { name: /View run/ })
      const time = main.getByLabel('Time limit (minutes)')
      const cost = main.getByLabel('Cost limit (USD)')
      const review = main.getByRole('button', { name: 'Review limits' })
      const refresh = main.getByRole('button', { name: 'Refresh list' })
      await expect(view).toHaveAttribute('href', detailPath)
      await expect(title).toBeFocused()
      const media = await page.evaluate(() => ({
        width: innerWidth, height: innerHeight, coarse: matchMedia('(pointer: coarse)').matches,
        touch: navigator.maxTouchPoints > 0, dark: matchMedia('(prefers-color-scheme: dark)').matches,
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches,
      }))
      expect(media).toEqual({ width, height, coarse: touch, touch, dark: colorScheme === 'dark', reduced: reducedMotion === 'reduce' })
      const stacked = width < 1000
      const headings = stacked ? ['Start a run', 'Local status', 'Recent runs'] : ['Local status', 'Recent runs', 'Start a run']
      await expect(main.getByRole('heading', { level: 2 })).toHaveText(headings)
      if (stacked) {
        const start = main.getByRole('heading', { name: 'Start a run' })
        await expect(start).toBeInViewport({ ratio: 1 })
        for (const name of headings.slice(1)) {
          const other = main.getByRole('heading', { name })
          expect((await start.boundingBox())!.y).toBeLessThan((await other.boundingBox())!.y)
        }
      }
      async function capture(state: string) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await expect(page.getByLabel('Startup secret')).toHaveCount(0)
        await expect(main).not.toContainText(receipt.replayKey)
        if (shouldSaveEvidence(headless)) {
          await page.screenshot({ path: info.outputPath(`${profile}-${state}.png`), scale: 'css' })
          if (touch) await page.screenshot({ path: info.outputPath(`${profile}-${state}-full.png`), fullPage: true, scale: 'css' })
        }
        return { accessibility: await main.ariaSnapshot(), axe: await checkAccessibility(page) }
      }
      const runs = await capture('runs-history')
      const tabOrder: string[] = []
      const fields = [time, cost, review]
      const history = [check, refresh, main.locator('summary'), view]
      for (const target of stacked ? [...fields, ...history] : [...history, ...fields]) {
        await page.keyboard.press('Tab')
        await expect(target).toBeFocused()
        tabOrder.push(await target.evaluate(el => el.id || el.textContent!.trim()))
      }
      if (!stacked) for (const target of [cost, time, view]) {
        await page.keyboard.press('Shift+Tab')
        await expect(target).toBeFocused()
      }
      await expect(view).toHaveCSS('outline-width', '3px')
      if (keyboard) await capture('view-focus')
      if (touch) await view.tap()
      else if (keyboard) await page.keyboard.press('Enter')
      else await view.click()

      await expect(page).toHaveURL(site.url + detailPath)
      await expect(title).toHaveText('Run detail')
      await expect(title).toBeFocused()
      await expect(main.getByRole('heading', { level: 2 })).toHaveText(['Recent events', 'Crew'])
      await expect(main.getByRole('listitem')).toHaveCount(2)
      await expect(main.locator('time').last()).toHaveText('2026-01-01 12:00:01 UTC')
      await expect(main.getByText(receipt.id, { exact: true })).toBeVisible()
      await expect(main.getByRole('button')).toHaveCount(0)
      const back = main.getByRole('link', { name: 'Back to Runs' })
      if (media.reduced) {
        await expect(back).toHaveCSS('transition-duration', '0s')
        await expect(back).toHaveCSS('transform', 'none')
      }
      if (touch) expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      await page.keyboard.press('Tab')
      await expect(back).toBeFocused()
      await expect(back).toBeInViewport({ ratio: 1 })
      await expect(back).toHaveCSS('outline-width', '3px')
      const detail = await capture('run-detail')
      if (touch) await back.tap()
      else await page.keyboard.press('Enter')
      await expect(title).toHaveText('Runs')
      await expect(title).toBeFocused()
      await expect(view).toBeVisible()
      expect(reads).toEqual(['/api/runs', `/api${detailPath}`, '/api/runs'])
      expectClean()
      if (shouldSaveEvidence(headless)) writeFileSync(info.outputPath(`${profile}-detail-checks.json`), JSON.stringify({
        profile, channel, version: browser.version(), headless, media, device: touch ? device : undefined,
        input, headings, tabOrder, reads, runs, detail,
      }, null, 2))
    })

    const focused = profile === 'desktop-light' || profile === 'touch-390'
    if (focused) test('renders verified, empty, partial and unavailable read-only snapshots without controls', async ({ page, site, browser, channel, headless }, info) => {
      const { expectClean } = monitor(page)
      const local = { ...events[1]! }
      const detailBody = (omega?: unknown) => ({
        run: receipt, events: [local], log: local.summary, crew: [],
        ...(omega === undefined ? {} : { omega }),
      })
      const partialOmega = {
        runId: receipt.id, status: 'succeeded', startedAt: '2026-01-01T12:00:01.000Z', endedAt: '2026-01-01T12:00:05.000Z', steps: 3,
        crew: null, trace: null,
      }
      const populatedOmega = {
        ...partialOmega, crew: { participants: 2, completedCalls: 3 },
        trace: { events: 4, spans: [
          { kind: 'run', status: 'succeeded', startedAt: '2026-01-01T12:00:01.000Z', endedAt: '2026-01-01T12:00:05.000Z' },
          { kind: 'model', status: 'succeeded', startedAt: '2026-01-01T12:00:02.000Z', endedAt: '2026-01-01T12:00:03.000Z' },
          { kind: 'tool', status: 'interrupted', startedAt: '2026-01-01T12:00:03.000Z', endedAt: null },
        ] },
      }
      const emptyOmega = {
        ...partialOmega, steps: 0, crew: { participants: 0, completedCalls: 0 }, trace: { events: 0, spans: [] },
      }
      const pages = [partialOmega, populatedOmega, emptyOmega, undefined]
      const reads: string[] = []
      const controlRequests: string[] = []
      let detailReads = 0
      await page.route('**/*', (route, request) => {
        const { origin, pathname, search } = new URL(request.url())
        if (origin !== site.url) return route.abort()
        if (request.method() !== 'GET' && pathname !== '/api/unlock') {
          controlRequests.push(`${request.method()} ${pathname}`)
          return route.abort()
        }
        if (!pathname.startsWith('/api/runs')) return route.continue()
        reads.push(pathname + search)
        if (pathname === '/api/runs') return route.fulfill({ json: { runs: [receipt] } })
        if (pathname === `/api${detailPath}`) {
          const omega = pages[detailReads++]!
          return route.fulfill({ json: detailBody(omega), headers: { 'Open-Guard-Control-Limit': 'no-guarded-call' } })
        }
        return route.abort()
      })
      await openStatus(page)
      const main = page.getByRole('main')
      const title = main.getByRole('heading', { level: 1 })
      const view = main.getByRole('link', { name: /View run/ })
      const detailPath = `/runs/${receipt.id}`
      const crew = main.getByRole('region', { name: 'Crew' })
      const recent = main.getByRole('region', { name: 'Recent events' })
      const media = await page.evaluate(() => ({ width: innerWidth, height: innerHeight,
        touch: navigator.maxTouchPoints > 0, coarse: matchMedia('(pointer: coarse)').matches }))
      expect(media).toEqual({ width, height, touch, coarse: touch })
      async function openDetail() {
        await expect(view).toHaveAttribute('href', detailPath)
        if (touch) await view.tap()
        else await view.click()
        await expect(page).toHaveURL(site.url + detailPath)
        await expect(title).toHaveText('Run detail')
        await expect(title).toBeFocused()
        await expectLocalAcknowledgment(recent)
      }
      async function capture(state: string, evidence: Locator) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await expect(main).not.toContainText(receipt.replayKey)
        await expectReadOnlyControls(main, state === 'snapshot-unavailable' ? 'unavailable' : 'present')
        await expect(page.getByRole('dialog')).toHaveCount(0)
        await evidence.scrollIntoViewIfNeeded()
        await expect(evidence).toBeVisible()
        if (shouldSaveEvidence(headless)) {
          await page.screenshot({ path: info.outputPath(`${profile}-${state}.png`), scale: 'css' })
          if (touch) await page.screenshot({ path: info.outputPath(`${profile}-${state}-full.png`), fullPage: true, scale: 'css' })
        }
        const accessibility = await main.ariaSnapshot()
        const axe = await checkAccessibility(page)
        return { state, accessibility, axe, controlRequests: [...controlRequests], sessionStorage: await page.evaluate(() => sessionStorage.length) }
      }
      const states = []

      await openDetail()
      const omega = main.getByRole('region', { name: 'Omega snapshot' })
      await expect(omega).toContainText('Partial snapshot. Activity summaries, not a live event stream.')
      await expect(omega).toContainText('Run succeeded · Steps: 3')
      await expect(omega).toContainText('Trace log unavailable.')
      await expect(crew).toContainText('No verified crew records. Participant data unavailable.')
      await expect(page.getByRole('button', { name: 'Refresh status' })).toHaveCount(0)
      states.push(await capture('snapshot-partial', omega))

      await main.getByRole('link', { name: 'Back to Runs' }).click()
      await expect(title).toHaveText('Runs')
      await openDetail()
      await expect(omega).toContainText('Activity summaries, not a live event stream.')
      await expect(omega).not.toContainText('Partial snapshot')
      await expect(omega).toContainText('Run succeeded · Steps: 3')
      await expect(omega).toContainText('Recorded events: 4 · Trace spans: 3')
      await expect(omega.getByRole('listitem')).toHaveText([
        /run · succeeded/, /model · succeeded/, /tool · interrupted/,
      ])
      await expect(crew).toContainText('Distinct agents observed: 2 · Completed delegations: 3')
      await expect(crew).toContainText('Linked, completed asks only. Not a full roster.')
      await expect(omega).not.toContainText('Local echo acknowledged.')
      await expect(crew).not.toContainText('Local echo acknowledged.')
      states.push(await capture('snapshot-populated', omega))

      await main.getByRole('link', { name: 'Back to Runs' }).click()
      await expect(title).toHaveText('Runs')
      await openDetail()
      await expect(omega).toContainText('Run succeeded · Steps: 0')
      await expect(omega).toContainText('No events recorded in this trace.')
      await expect(omega).not.toContainText('Partial snapshot')
      await expect(omega).not.toContainText('Recorded events:')
      await expect(crew).toContainText('No completed delegations observed.')
      await expect(crew).toContainText('Linked, completed asks only. Not a full roster.')
      await expect(crew).not.toContainText('Distinct agents observed')
      states.push(await capture('snapshot-empty', omega))

      await main.getByRole('link', { name: 'Back to Runs' }).click()
      await expect(title).toHaveText('Runs')
      await openDetail()
      const unavailable = main.getByText('Omega snapshot unavailable.', { exact: true })
      await expect(unavailable).toBeVisible()
      await expect(crew).toContainText('No verified crew records. Participant data unavailable.')
      await expect(main).toContainText('Local echo acknowledged.')
      states.push(await capture('snapshot-unavailable', unavailable))

      expect(detailReads).toBe(pages.length)
      expect(reads).toEqual(['/api/runs', `/api${detailPath}`, '/api/runs', `/api${detailPath}`,
        '/api/runs', `/api${detailPath}`, '/api/runs', `/api${detailPath}`])
      expect(controlRequests).toEqual([])
      for (const state of states) expect(state).toMatchObject({ controlRequests: [], sessionStorage: 0 })
      expectClean()
      if (shouldSaveEvidence(headless)) writeFileSync(info.outputPath(`${profile}-snapshot-checks.json`), JSON.stringify({
        profile, channel, version: browser.version(), headless, device: touch ? device : undefined, media,
        reads, controlRequests, states,
      }, null, 2))
    })
    if (focused) test('a safe subsequent read replaces the initial local detail with a partial snapshot', async ({ page, site, headless }, info) => {
      const { expectClean } = monitor(page)
      const detailPath = `/runs/${receipt.id}`
      const requested: Run = { ...receipt, status: 'Requested', version: 1 }
      const local = events[1]!
      const partialOmega = {
        runId: receipt.id, status: 'succeeded', startedAt: '2026-01-01T12:00:01.000Z', endedAt: '2026-01-01T12:00:05.000Z',
        steps: 3, crew: null, trace: null,
      }
      const limitHeaders = { 'Open-Guard-Control-Limit': 'no-guarded-call' }
      let details = 0
      let cursorReads = 0
      const controlRequests: string[] = []
      await page.clock.install()
      await page.route('**/*', (route, request) => {
        const { origin, pathname, search, searchParams } = new URL(request.url())
        if (origin !== site.url) return route.abort()
        if (request.method() !== 'GET' && pathname !== '/api/unlock') {
          controlRequests.push(`${request.method()} ${pathname}`)
          return route.abort()
        }
        if (!pathname.startsWith('/api/runs')) return route.continue()
        if (pathname === '/api/runs') return route.fulfill({ json: { runs: [requested] } })
        if (pathname === `/api${detailPath}`) {
          details++
          return details === 1
            ? route.fulfill({ json: { run: requested, events: [], log: '', crew: [] }, headers: limitHeaders })
            : route.fulfill({ json: { run: receipt, events: [local], log: local.summary, crew: [], omega: partialOmega }, headers: limitHeaders })
        }
        if (pathname === `/api${detailPath}/events`) {
          cursorReads++
          expect(searchParams.get('cursor')).toBe('0')
          expect(search).toBe('?cursor=0')
          return route.fulfill({ json: { runId: receipt.id, events: [], nextCursor: 0 } })
        }
        return route.abort()
      })
      await openStatus(page)
      const view = page.getByRole('link', { name: /View run/ })
      await expect(view).toHaveAttribute('href', detailPath)
      await view.click()
      await expect(page).toHaveURL(site.url + detailPath)
      const main = page.getByRole('main')
      await expect(main.getByRole('heading', { level: 1, name: 'Run detail' })).toBeFocused()
      await expect(main).toContainText('Version 1')
      await expect(main.getByText('Omega snapshot unavailable.', { exact: true })).toBeVisible()
      const recent = main.getByRole('region', { name: 'Recent events' })
      await expect(recent.getByText('No events yet.')).toBeVisible()
      await expectReadOnlyControls(main, 'unavailable')
      await page.clock.fastForward(2000)
      await expect(main).toContainText('Version 2')
      await expect(main.getByRole('region', { name: 'Omega snapshot' })).toContainText('Partial snapshot.')
      await expectLocalAcknowledgment(recent)
      await expectReadOnlyControls(main, 'present')
      await expect(main.getByRole('status')).toHaveCount(0)
      expect(details).toBe(2)
      expect(cursorReads).toBe(1)
      expect(controlRequests).toEqual([])
      await checkAccessibility(page)
      expectClean()
      if (shouldSaveEvidence(headless)) await page.screenshot({ path: info.outputPath(`${profile}-snapshot-transition.png`), scale: 'css' })
    })
    if (focused) test('default site explains disabled controls without sending requests', async ({ page, site, headless }, info) => {
      const { expectClean } = monitor(page)
      const unexpected: string[] = []
      await page.route('**/*', (route, request) => {
        const { origin, pathname } = new URL(request.url())
        if (origin !== site.url || (request.method() !== 'GET' && pathname !== '/api/unlock') ||
            /\/(pause|resume|cancel|control-receipt)$/.test(pathname)) {
          unexpected.push(`${request.method()} ${pathname}`)
          return route.abort()
        }
        return route.continue()
      })
      await openStatus(page)
      // Seed a local blocked start through the existing owner API. No adapter or mocked detail.
      const { csrf } = await (await page.request.get('/api/session')).json()
      const { fork, base, limits, replayKey } = receipt
      const seed = await page.request.post('/api/runs', { headers: { Origin: site.url, 'X-CSRF-Token': csrf },
        data: { fork, base, limits, replayKey } })
      expect(seed.status()).toBe(503)
      const run = await seed.json()
      expect(run.status).toBe('Blocked')
      await page.goto(`/runs/${run.id}`)
      const region = page.getByRole('region', { name: 'Run controls' })
      const reason = 'Omega has no guarded control call in this build'
      await expect(region.getByText(reason, { exact: true })).toBeVisible()
      await expect(region).toContainText('No current worker state has been verified')
      await expect(region.getByRole('button')).toHaveCount(3)
      const media = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
        touch: navigator.maxTouchPoints > 0, coarse: matchMedia('(pointer: coarse)').matches,
        mobile: /iPhone/.test(navigator.userAgent), dpr: devicePixelRatio }))
      expect(media).toEqual({ width, scroll: width, touch, coarse: touch, mobile: touch, dpr: touch ? deviceScaleFactor : 1 })
      await region.scrollIntoViewIfNeeded()
      await expect(region.getByText(reason)).toBeInViewport({ ratio: 1 })
      for (const name of ['Pause run', 'Resume run', 'Cancel run']) {
        const action = region.getByRole('button', { name, exact: true })
        await expect(action).toHaveJSProperty('disabled', true)
        await expect(action).toHaveAccessibleDescription(reason)
        await expect(action).toBeInViewport({ ratio: 1 })
        const box = (await action.boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        if (touch) await page.touchscreen.tap(x, y)
        else await page.mouse.click(x, y)
        await expect(page.getByRole('dialog')).toHaveCount(0)
      }
      await checkAccessibility(page)
      expect(await page.evaluate(() => sessionStorage.length)).toBe(0)
      expect(unexpected).toEqual([])
      expectClean()
      if (shouldSaveEvidence(headless)) await page.screenshot({ path: info.outputPath(`${profile}-controls-unavailable.png`), scale: 'css' })
    })

    async function openControls(page: Page, url: string, headless: boolean, snapshot: () => ControlSnapshot) {
      const writes: string[] = []
      page.on('request', request => {
        if (request.method() !== 'GET' && request.url() !== `${url}/api/unlock`) {
          writes.push(`${request.method()} ${new URL(request.url()).pathname}`)
        }
      })
      await page.route('**/*', (route, request) => {
        const { origin, pathname, search } = new URL(request.url())
        if (origin !== url) return route.abort()
        if (request.method() === 'POST' && pathname + search === '/api/unlock') return route.continue()
        if (request.method() !== 'GET') return route.abort()
        if (!pathname.startsWith('/api/runs')) return route.continue()
        const controls = snapshot()
        const run = { ...receipt, version: controls.version }
        if (pathname + search === '/api/runs') return route.fulfill({ json: { runs: [run] } })
        if (pathname + search === api) return route.fulfill({ json: { run, events: [], log: '', crew: [], controls } })
        if (pathname + search === `${api}/events?cursor=0`) return route.fulfill({ json: {
          runId: receipt.id, events: [], nextCursor: 0,
        } })
        return route.abort()
      })
      await openStatus(page)
      // A full page.goto here can abort the in-flight Runs favicon in headed Chrome.
      // Follow the fixture link in the same document and keep monitoring every request.
      const view = page.getByRole('link', { name: /View run/ })
      await expect(view).toHaveAttribute('href', `/runs/${receipt.id}`)
      if (touch) await view.tap()
      else if (keyboard) {
        await view.focus()
        await page.keyboard.press('Enter')
      } else await view.click()
      await expect(page).toHaveURL(`${url}/runs/${receipt.id}`)
      await expect(page.getByRole('heading', { level: 1, name: 'Run detail' })).toBeFocused()
      const region = page.getByRole('region', { name: 'Run controls' })
      await expect(region.getByRole('status')).toHaveText(snapshot() === paused
        ? 'Run paused. Worker state: Paused' : 'Worker state: Running')
      const media = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, dpr: devicePixelRatio,
        touch: navigator.maxTouchPoints > 0, coarse: matchMedia('(pointer: coarse)').matches,
        reduced: matchMedia('(prefers-reduced-motion: reduce)').matches, mobile: /iPhone/.test(navigator.userAgent) }))
      expect(media).toEqual({ width, height, dpr: touch ? deviceScaleFactor : 1, touch, coarse: touch,
        reduced: reducedMotion === 'reduce', mobile: touch })
      async function capture(state: string) {
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
        await expect(page.getByRole('main')).not.toContainText(receipt.replayKey)
        const key = snapshot().latest?.replayKey
        if (key) await expect(page.getByRole('main')).not.toContainText(key)
        if (shouldSaveEvidence(headless)) await page.screenshot({ path: test.info().outputPath(`${profile}-control-${state}.png`), scale: 'css' })
        return checkAccessibility(page)
      }
      await region.scrollIntoViewIfNeeded()
      return { region, media, writes, capture }
    }

    for (const initial of focused ? [running, paused] : [running]) {
      const isPaused = initial === paused
      const title = isPaused ? 'injected control Resume returns safely without dispatch'
        : 'injected control confirmations return safely without dispatch'
      test(title, async ({ page, site, headless, browser }, info) => {
        const { expectClean } = monitor(page)
        const { region, media, writes, capture } = await openControls(page, site.url, headless, () => initial)
        await expect(region.getByRole('button')).toHaveText([isPaused ? 'Resume run' : 'Pause run', 'Cancel run'])
        const checks = [await capture(isPaused ? 'paused' : 'running')]
        if (keyboard) await page.keyboard.press('Tab') // Back to Runs
        for (const verb of isPaused ? ['Resume'] : ['Pause', 'Cancel']) {
          const name = `${verb} run`
          const opener = region.getByRole('button', { name })
          await expect(opener).toBeEnabled()
          if (touch) await opener.tap()
          else if (keyboard) {
            await page.keyboard.press('Tab')
            await expect(opener).toBeFocused()
            await page.keyboard.press('Enter')
          } else await opener.click()
          const dialog = page.getByRole('dialog', { name: `${name}?` })
          const safe = dialog.getByRole('button', { name: verb === 'Cancel' ? 'Keep run' : 'Back' })
          await expect(safe).toBeFocused()
          await expect(dialog.getByText(`Run ${receipt.id} · Version ${initial.version}`, { exact: true })).toBeVisible()
          if (isPaused) await expect(dialog).toContainText('Continue this run from its saved state.')
          expect(await dialog.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth)).toBe(true)
          for (const action of [safe, dialog.getByRole('button', { name })]) {
            await expect(action).toBeInViewport({ ratio: 1 })
            if (touch) expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44)
          }
          checks.push(await capture(verb.toLowerCase()))
          if (touch) await safe.tap()
          else await page.keyboard.press('Escape')
          await expect(dialog).toHaveCount(0)
          await expect(opener).toBeFocused()
        }
        expect(writes).toEqual([])
        expectClean()
        if (shouldSaveEvidence(headless)) writeFileSync(info.outputPath(`${profile}-control-${isPaused ? 'paused-' : ''}checks.json`), JSON.stringify({
          profile, version: browser.version(), headless, device: touch ? device : undefined, media, writes, checks,
        }, null, 2))
      })
    }

    if (focused) test('injected control Pause stays Requested after an unknown reply', async ({ page, site, headless, browser }, info) => {
      const pauseUrl = `${site.url}${api}/pause`
      // Only this fixture produces a 503. Require the exact response and Chrome diagnostic once each.
      const errors: string[] = []
      page.on('pageerror', () => errors.push('Page exception'))
      page.on('requestfailed', req => errors.push(`Request failed: ${req.resourceType()}`))
      page.on('response', res => {
        if (res.status() >= 400) errors.push(res.url() === pauseUrl ? `${res.request().method()} pause ${res.status()}` : 'Unexpected HTTP error')
      })
      page.on('console', msg => {
        if (msg.type() === 'error') errors.push(msg.location().url === pauseUrl &&
          msg.text() === 'Failed to load resource: the server responded with a status of 503 (Service Unavailable)'
          ? 'Pause 503 diagnostic' : 'Unexpected console error')
      })
      let current = running
      const { region, media, writes, capture } = await openControls(page, site.url, headless, () => current)
      const activate = (target: Locator) => touch ? target.tap() : target.click()
      await activate(region.getByRole('button', { name: 'Pause run' }))
      const dialog = page.getByRole('dialog', { name: 'Pause run?' })
      await expect(dialog.getByRole('button', { name: 'Back' })).toBeFocused()
      let hold!: (route: Route) => void
      const pending = new Promise<Route>(resolve => { hold = resolve })
      await page.route(pauseUrl, hold, { times: 1 })
      await activate(dialog.getByRole('button', { name: 'Pause run' }))
      const route = await pending
      expect(route.request().method()).toBe('POST')
      const body = route.request().postDataJSON()
      expect(body).toEqual({ version: 2, replayKey: expect.any(String) })
      const refresh = region.getByRole('button', { name: 'Refresh status' })
      async function expectHeld() {
        await expect(region.getByRole('status')).toHaveText('Pause: Requested. Waiting for confirmation from the worker. Do not repeat this request.')
        await expect(region.getByRole('button')).toHaveText(['Refresh status'])
      }
      await expectHeld()
      await expect(refresh).toBeDisabled()
      const control = { verb: 'pause', replayKey: body.replayKey } as const
      current = { runId: receipt.id, version: 3, latest: { ...control, status: 'Requested' } }
      await route.fulfill({ status: 503, json: { ...receipt, version: 3, status: 'Requested', control } })
      await expect(page.getByText('Version 3', { exact: true })).toBeVisible()
      await expect(refresh).toBeEnabled()
      await expectHeld()
      const read = page.waitForResponse(site.url + api)
      await activate(refresh)
      expect((await read).status()).toBe(200)
      await expect(refresh).toBeEnabled()
      await expectHeld()
      await expect(region.getByRole('status')).toBeInViewport({ ratio: 1 })
      const checks = [await capture('requested')]
      expect(writes).toEqual([`POST ${api}/pause`])
      expect(errors.sort()).toEqual(['POST pause 503', 'Pause 503 diagnostic'])
      if (shouldSaveEvidence(headless)) writeFileSync(info.outputPath(`${profile}-control-requested-checks.json`), JSON.stringify({
        profile, version: browser.version(), headless, device: touch ? device : undefined, media, writes, errors, checks,
      }, null, 2))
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
        if (shouldSaveEvidence(headless)) await page.screenshot({ path: info.outputPath(`${profile}-${state}.png`), scale: 'css' })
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
      if (shouldSaveEvidence(headless)) writeFileSync(info.outputPath(`${profile}-checks.json`), JSON.stringify({
        profile, channel, version: browser.version(), headless, media, input, press, initial, confirmation, returned, runsMethods,
      }, null, 2))
    })
  })
}
