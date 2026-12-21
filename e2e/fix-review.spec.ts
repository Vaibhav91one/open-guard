import { randomUUID } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { expect, test as base, type APIResponse, type Locator, type Page, type TestInfo } from 'playwright/test'
import { checkAccessibility, enterFixture, test as ordinary } from './fixtures'

const load = createRequire(import.meta.url)
const head = 'c'.repeat(40)
const name = 'widget' + 'x'.repeat(208)

// Only built fixture modules and an in-memory ledger. No ordinary adapter.
function fixture() {
  const { buildFixReviewSite }: typeof import('../server/src/site.js') = load('../server/dist/site.js')
  const { createOwner }: typeof import('../server/src/owner.js') = load('../server/dist/owner.js')
  const { createLedger }: typeof import('../server/src/ledger.js') = load('../server/dist/ledger.js')
  const { target }: typeof import('../server/src/run-contract.js') = load('../server/dist/run-contract.js')
  const { createFixBroker }: typeof import('../server/src/fix-broker.js') = load('../server/dist/fix-broker.js')
  const { installReviewFixture }: typeof import('../server/src/fix-review-fixture.js') = load('../server/dist/fix-review-fixture.js')
  const db = new DatabaseSync(':memory:')
  const ledger = createLedger(db)
  installReviewFixture(db)
  const start = ledger.reserve({ ...target, replayKey: randomUUID(), limits: { minutes: 1, maxFixes: 1, costCents: 10 } })
  if (start.kind !== 'reserved') throw new Error('Expected start')
  const run = ledger.finish(start.run, { status: 'Acknowledged', id: randomUUID() })
  const runId = run.id, fixId = randomUUID(), t = Date.parse(run.createdAt)
  const subject = { runId, fork: target.fork, baseRef: target.base, baseSha: 'a'.repeat(40),
    packageName: name, fromVersion: '1.0.0', toVersion: '1.0.1' }
  const patch = { ...subject, patchDigest: 'b'.repeat(64) }
  const evidence = { expected: patch, maxEvidenceAgeMs: 1000,
    advisory: { subject, observedAtMs: t, match: 'confirmed' },
    review: { patch, observedAtMs: t, scope: 'single-dependency', workflows: 'read-only', files: ['package.json', 'package-lock.json'] },
    publishProof: { source: 'synthetic', patch, observedAtMs: t, push: 'safe', draft: 'safe' } }
  const replayKey = randomUUID(), approvedRunId = () => runId
  const verified = { runId, intentId: 2, replayKey, fork: target.fork, baseRef: target.base,
    baseSha: patch.baseSha, patchDigest: patch.patchDigest, head, observedAtMs: t }
  const broker = createFixBroker(db, { approvedRunId, evidence: () => evidence, spentCents: () => 0,
    nowMs: () => t, verifiedHead: () => verified,
    receipts: () => [{ ...verified, source: 'synthetic', remoteRef: 'fixture-1', draft: true }] })
  const proposal = { replayKey, proposal: { action: 'propose-dependency-update', patch } }
  expect(broker.reserve(proposal).kind).toBe('reserved')
  expect(broker.reconcile(proposal).kind).toBe('adopted')
  const analysis = { projectId: 'fixture-project-1', policyId: 'fixture-policy-1', analysisId: 'fixture-analysis-1', analyzedAtMs: t + 1 }
  function pin(version: number, pass: boolean) {
    const binding = { revision: { fork: target.fork, head, version }, headObservedAtMs: t, expected: analysis, maxEvidenceAgeMs: 60000 }
    const row = { fork: target.fork, head, analysis, observedAtMs: t + 2, source: 'synthetic', replacedBy: null, verdict: 'passed' }
    db.prepare('INSERT INTO fixture_reviews VALUES (?, ?, 2, ?, ?, ?, ?, ?)')
      .run(runId, fixId, head, version, t + 5, JSON.stringify(binding), JSON.stringify(pass ? [row] : []))
  }
  const app = buildFixReviewSite(createOwner('e'.repeat(43), () => t + 10), { db, approvedRunId })
  return { app, pin, path: `/runs/${runId}/fixes/${fixId}`, runId, fixId }
}

const test = base.extend<{ review: ReturnType<typeof fixture> & { url: string } }>({
  review: async ({ page }, use) => {
    const site = fixture()
    try {
      const url = await site.app.listen({ host: '127.0.0.1', port: 0 })
      await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort())
      await use({ ...site, url })
    }
    finally { await site.app.close() }
  },
})

ordinary('ordinary site does not serve a fix review deep link', async ({ request }) => {
  expect((await request.get(`/runs/${randomUUID()}/fixes/${randomUUID()}`)).status()).toBe(404)
})

async function hierarchy(scope: Locator, primary: Locator, reject: Locator, accent: string, blocked: string) {
  await expect(primary).toHaveAttribute('data-slot', 'button')
  await expect(primary).toHaveCSS('background-color', accent)
  await expect(reject).toHaveClass('destructive')
  await expect(reject).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)')
  await expect(reject).toHaveCSS('color', blocked)
  await expect(reject).toHaveCSS('border', `1px solid ${blocked}`)
  expect((await reject.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  const filled = await scope.getByRole('button').evaluateAll(buttons => buttons
    .filter(button => getComputedStyle(button).backgroundColor !== 'rgba(0, 0, 0, 0)')
    .map(button => button.textContent))
  expect(filled).toEqual([await primary.textContent()])
}

async function swipeDiff(page: Page, diff: Locator, max: number) {
  const input = await page.context().newCDPSession(page)
  try {
    // Home can finish scrolling the pre before the outer viewport settles. Wait
    // for stable geometry, not a delay, and leave room for the entire swipe.
    const distance = max + 32 // include Chromium's touch slop
    const start = await diff.evaluate(async (el, distance) => {
      const viewport = window.visualViewport!
      let previous: number[] = []
      const deadline = performance.now() + 2000
      while (performance.now() < deadline) {
        await new Promise(requestAnimationFrame)
        const box = el.getBoundingClientRect()
        const { offsetLeft, offsetTop, width, height } = viewport
        const left = Math.max(box.left, offsetLeft), right = Math.min(box.right, offsetLeft + width)
        const top = Math.max(box.top, offsetTop + distance), bottom = Math.min(box.bottom, offsetTop + height)
        const geometry = [box.x, box.y, box.width, box.height, offsetLeft, offsetTop, width, height, el.scrollTop]
        const x = Math.floor((left + right) / 2), y = Math.floor((top + bottom) / 2)
        if (el.scrollTop === 0 && geometry.every((value, i) => value === previous[i]) &&
            left < x && x < right && top < y && y < bottom && el.contains(document.elementFromPoint(x, y))) {
          return { x, y }
        }
        previous = geometry
      }
      throw new Error('No stable, visible touch target inside the diff after Home')
    }, distance)
    // One native drag in viewport CSS pixels. No DOM scroll or gesture retries.
    const received = await diff.evaluateHandle(el => {
      const trusted = { start: false, move: false }
      el.addEventListener('touchstart', event => { trusted.start = event.isTrusted }, { once: true, passive: true })
      el.addEventListener('touchmove', event => { trusted.move = event.isTrusted }, { once: true, passive: true })
      return trusted
    })
    await input.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    for (let i = 1; i <= 12; i++) {
      const point = { x: start.x, y: start.y - distance * i / 12 }
      await input.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point] })
    }
    await input.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    const trusted = await received.jsonValue()
    await received.dispose()
    expect(trusted).toEqual({ start: true, move: true })
    return { ...start, distance, trusted }
  } finally { await input.detach() }
}

async function exerciseDiff(page: Page, diff: Locator, touch: boolean) {
  const extent = await diff.evaluate(el => ({ max: el.scrollHeight - el.clientHeight, horizontal: el.scrollWidth - el.clientWidth }))
  expect(extent.horizontal).toBe(0)
  expect(await diff.evaluate(el => el.scrollTop)).toBe(0)
  if (touch) expect(extent.max).toBeGreaterThan(0)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Back to run' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(diff).toBeFocused()
  await expect(diff).toHaveCSS('outline-width', '3px')
  await diff.scrollIntoViewIfNeeded()
  await expect(diff).toBeInViewport({ ratio: 1 })
  const help = page.getByText(/Scroll the diff/)
  if (!extent.max) {
    await expect(help).toHaveCount(0)
    return extent
  }
  await expect(help).toBeInViewport({ ratio: 1 })
  await expect(diff).toHaveAccessibleDescription(/arrow keys or swipe/)
  const replacement = diff.locator('span').last()
  await expect(replacement).toHaveText(`+ ${name}@1.0.1`)
  // Read the actual scroll position. Only native input moves the diff itself.
  async function atEnd() {
    await expect(diff).toHaveJSProperty('scrollTop', extent.max)
    await expect(diff).toBeInViewport({ ratio: 1 })
    await expect(help).toBeInViewport({ ratio: 1 })
    await expect(replacement).toBeInViewport({ ratio: 1 })
    return diff.evaluate(el => el.scrollTop)
  }
  await page.keyboard.press('End')
  const keyboardEnd = await atEnd()
  await page.keyboard.press('Home')
  await expect(diff).toHaveJSProperty('scrollTop', 0)
  if (!touch) return { ...extent, keyboardEnd }
  await expect(diff).toBeFocused()
  await expect(replacement).not.toBeInViewport({ ratio: 1 })
  const swipe = await swipeDiff(page, diff, extent.max)
  const touchEnd = await atEnd()
  return { ...extent, keyboardEnd, swipe, touchEnd }
}

function evidence(page: Page, info: TestInfo, profile: string, width: number, headless: boolean) {
  const saveEvidence = !headless || process.env.OPEN_GUARD_VISUAL_EVIDENCE === '1'
  const states: Record<string, unknown> = {}
  async function capture(state: string, scope: Locator, focus?: Locator) {
    if (focus) {
      await expect(focus).toBeFocused()
      await expect(focus).toBeInViewport({ ratio: 1 })
      await expect(focus).toHaveCSS('outline-width', '3px')
    }
    const layout = await scope.evaluate(el => ({
      focus: document.activeElement?.id || document.activeElement?.textContent?.trim(), scrollY,
      pageWidth: document.documentElement.scrollWidth, overflow: el.scrollWidth - el.clientWidth,
      scrollTop: el.scrollTop, height: el.clientHeight, contentHeight: el.scrollHeight,
    }))
    expect(layout).toMatchObject({ pageWidth: width, overflow: 0 })
    if (saveEvidence) {
      await page.screenshot({ path: info.outputPath(`${profile}-${state}.png`), scale: 'css' })
      if (width < 1440 && !await page.getByRole('dialog').count()) {
        await page.screenshot({ path: info.outputPath(`${profile}-${state}-full.png`), scale: 'css', fullPage: true })
      }
    }
    states[state] = { ...layout, axe: await checkAccessibility(page) }
    return layout
  }
  function save(checks: object) {
    if (saveEvidence) writeFileSync(info.outputPath(`${profile}-checks.json`), JSON.stringify({
      profile, headless, version: page.context().browser()?.version(), states, ...checks,
    }, null, 2))
  }
  return { capture, save }
}

const profiles = [
  ['desktop-light', 1440, 900, 'light'], ['desktop-dark', 1440, 900, 'dark'],
  ['touch-390', 390, 844, 'dark'], ['reduced-320', 320, 568, 'dark'],
] as const
for (const [profile, width, height, colorScheme] of profiles) test.describe(`Owner fix review: ${profile}`, () => {
  const touch = width !== 1440
  test.use({ viewport: { width, height }, colorScheme,
    reducedMotion: width === 320 ? 'reduce' : 'no-preference', hasTouch: touch, isMobile: touch })
  test('protects the deep link, bounds the diff and restores focus without repeating a decision', async ({ page, review, headless, channel }, info) => {
    const { capture, save } = evidence(page, info, profile, width, headless)
    const { url, runId, fixId, path, pin } = review
    pin(1, width === 1440)
    const posts: string[] = []
    page.on('request', request => {
      if (request.method() === 'POST') posts.push(new URL(request.url()).pathname)
    })
    await page.goto(url + path)
    await expect(page).toHaveURL(`${url}/unlock?run=${runId}&fix=${fixId}`)
    await expect(page.getByLabel('Startup secret')).toBeFocused()
    await enterFixture(page)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(url + path)
    const diff = page.getByRole('region', { name: 'Dependency diff' })
    await expect(diff).toHaveText(`- ${name}@1.0.0\n+ ${name}@1.0.1`)
    const media = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, touch: navigator.maxTouchPoints > 0,
      dark: matchMedia('(prefers-color-scheme: dark)').matches, reduced: matchMedia('(prefers-reduced-motion: reduce)').matches }))
    expect(media).toEqual({ width, height, touch, dark: colorScheme === 'dark', reduced: width === 320 })
    const main = page.getByRole('main')
    await expect(main.getByRole('term')).toHaveText(['Before', 'After'])
    await expect(main.getByRole('definition')).toHaveText(['1.0.0', '1.0.1'])
    for (const item of await main.locator('dt, dd').all()) await expect(item).toBeInViewport({ ratio: 1 })
    const approve = page.getByRole('button', { name: 'Approve', exact: true })
    const reject = page.getByRole('button', { name: 'Reject', exact: true })
    const recheck = page.getByRole('button', { name: 'Recheck gate' })
    const accent = await page.getByRole('link', { name: 'Back to run' }).evaluate(el => getComputedStyle(el).color)
    const blocked = await diff.locator('span').first().evaluate(el => getComputedStyle(el).color)
    const gate = page.getByRole('region', { name: 'Candidate quality gate' })
    await hierarchy(gate, touch ? recheck : approve, reject, accent, blocked)
    if (touch) {
      await expect(approve).toBeDisabled()
      await expect(reject).toBeEnabled()
    }
    expect((await capture('review', main)).scrollY).toBe(0)
    const scroll = await exerciseDiff(page, diff, touch)
    await capture('diff-focus', diff, diff)
    const dialog = page.getByRole('dialog')
    const confirm = dialog.getByRole('button', { name: new RegExp(head) })
    const action = touch ? reject : approve
    for (const opener of touch ? [reject] : [reject, approve]) {
      const rejecting = opener === reject
      const label = rejecting ? 'reject' : 'approve'
      await opener.focus()
      await page.keyboard.press('Enter')
      const safe = dialog.getByRole('button', { name: rejecting ? 'Keep fix' : 'Back' })
      await expect(dialog).toHaveJSProperty('scrollTop', 0)
      for (const item of [dialog.getByRole('heading'), dialog.locator('#effect'), safe, confirm]) {
        await expect(item).toBeInViewport({ ratio: 1 })
      }
      if (rejecting) await hierarchy(dialog, safe, confirm, accent, blocked)
      else await expect(confirm).toHaveCSS('background-color', accent)
      await capture(`${label}-confirmation`, dialog, safe)
      await page.keyboard.press('Tab')
      await capture(`${label}-focus`, dialog, confirm)
      await page.keyboard.press('Tab')
      await expect(dialog.getByRole('textbox')).toBeFocused()
      await page.keyboard.press('Escape')
      await capture(`${label}-return`, main, opener)
    }
    await expect(action).toBeFocused()
    await page.keyboard.press('Enter')
    await page.keyboard.press('Shift+Tab')
    await page.keyboard.insertText('Reviewed locally')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await capture('decision-focus', dialog, confirm)
    await page.keyboard.press('Enter')
    await expect(page.getByRole('status')).toContainText('Decision recorded')
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
    pin(2, true)
    await page.getByText('Recheck gate', { exact: true }).click()
    await expect(page.getByRole('status')).toContainText('earlier decision is final')
    await expect(approve).toHaveCount(0)
    await expect(reject).toHaveCount(0)
    await gate.scrollIntoViewIfNeeded()
    await expect(page.getByRole('status')).toBeInViewport({ ratio: 1 })
    await capture('historical', main)
    await page.getByText('Back to run').click()
    await expect(page.getByRole('link', { name: 'Open fix review' })).toHaveAttribute('href', path)
    expect(posts).toEqual(['/api/unlock', `/api${path}/decision`])
    save({ channel, media, scroll, posts, accent, blocked })
  })

  test('a real conflict stays read-only on replayed passing detail', async ({ page, review, headless, channel }, info) => {
    const { capture, save } = evidence(page, info, profile, width, headless)
    const { url, path, pin } = review
    const api = `${url}/api${path}`
    const methods: string[] = []
    page.on('request', req => { if (req.url().startsWith(api)) methods.push(req.method()) })
    // Replay the original synthetic detail while the real ledger has already advanced.
    let snapshot: APIResponse | undefined
    await page.route(api, async route => {
      snapshot ??= await route.fetch()
      await route.fulfill({ response: snapshot })
    })
    pin(1, true)
    await page.goto(url + path)
    await expect(page.getByLabel('Startup secret')).toBeFocused()
    await enterFixture(page)
    await page.keyboard.press('Enter')
    const approve = page.getByRole('button', { name: 'Approve', exact: true })
    await approve.click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('textbox').fill('Reviewed locally')
    const submit = dialog.getByRole('button', { name: `Approve ${head}` })
    await submit.focus()
    await capture('approval', dialog)
    pin(2, false)
    const result = page.waitForResponse(`${api}/decision`)
    await page.keyboard.press('Enter')
    expect((await result).status()).toBe(409)
    const recheck = page.getByRole('button', { name: 'Recheck gate' })
    const gate = page.getByRole('region', { name: 'Candidate quality gate' })
    async function expectHold() {
      await expect(recheck).toBeEnabled()
      await expect(gate).toContainText('Decision conflict on version 1')
      await expect(gate.getByRole('status')).toContainText('exact receipt or a newer review version with fresh, verified gate evidence')
      await expect(gate).not.toContainText('Passed')
      await expect(page.getByRole('button', { name: /Approve|Reject|Retry/ })).toHaveCount(0)
      await expect(recheck).toHaveAttribute('data-slot', 'button')
    }
    await expectHold()
    await recheck.click()
    await expectHold()
    await gate.scrollIntoViewIfNeeded()
    await expect(page.getByRole('status')).toBeInViewport({ ratio: 1 })
    await capture('stale', page.getByRole('main'))
    await page.unroute(api)
    await recheck.click()
    await expect(gate).toContainText('Unavailable · Version 2')
    await expectHold()
    await gate.scrollIntoViewIfNeeded()
    await expect(gate.getByRole('status')).toBeInViewport({ ratio: 1 })
    await capture('unavailable-conflict', page.getByRole('main'))
    pin(3, true)
    await recheck.click()
    await expect(gate).toContainText('Passed · Version 3')
    await expect(approve).toBeEnabled()
    expect(methods).toEqual(['GET', 'POST', 'GET', 'GET', 'GET', 'GET'])
    save({ channel, methods })
  })
})
