import assert from 'node:assert/strict'
import { it } from 'vitest'
import { acceptsHandoff, acceptsOutput, acceptsRequest } from './contract'
import { fixtureHosts } from './fixture-host'
import { readSyntheticLedgerReceipts as read, type ReporterRead } from './fixture-reporter'

const reporter = fixtureHosts.find(host => host.role === 'reporter')!
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const ledger = {
  ...run, ledgerRef: 'ledger-01', done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'],
}
const gateOutcome = {
  role: 'gatekeeper', ...run, outcome: 'failed', blocker: 'check-failed', evidenceRefs: ['check-01'],
  head: '2'.repeat(40), analysisId: 'analysis-01', checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed',
}
const gate = JSON.stringify(gateOutcome)
const row = JSON.stringify(ledger)
const exact = [reporter, gate, row] as const

function deny(...args: unknown[]) {
  const result = Reflect.apply(read, undefined, args)
  assert.deepEqual(result, { outcome: 'stopped', blocker: 'unverified-fixture' })
  assert.deepEqual(Reflect.ownKeys(result), ['outcome', 'blocker'])
  assert.ok(Object.isFrozen(result))
}

it('returns only the immutable local preview for the exact gate failure and fixed ledger row', () => {
  assert.ok(acceptsRequest('reporter', { tool: 'read_synthetic_ledger_receipts', input: { ...run, ledgerRef: 'ledger-01' } }))
  const result = read(...exact)
  const expected = {
    role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
    evidenceRefs: ['receipt-01', 'check-01', 'pending-01'],
    done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'],
  }
  assert.deepEqual(result, expected)
  assert.deepEqual(Reflect.ownKeys(result), Object.keys(expected))
  assert.ok(acceptsOutput('reporter', result))
  for (const { role } of fixtureHosts) assert.equal(acceptsHandoff('reporter', role, result), false)
  assert.ok(Object.isFrozen(result))
  assert.ok(Object.isFrozen(result.evidenceRefs) && Object.isFrozen(result.done)
    && Object.isFrozen(result.failed) && Object.isFrozen(result.needsYou))
  assert.equal(Reflect.set(result, 'outcome', 'published'), false)
  assert.equal(Reflect.set(result.evidenceRefs, '0', 'other'), false)
  assert.equal(Reflect.set(result.done, '0', 'other'), false)
  assert.equal(read(...exact), result)
})

it('requires the original reporter host even for exact rows', () => {
  for (const host of [null, undefined, reporter.role, Object.freeze({ ...reporter }),
    new Proxy(reporter, {}), ...fixtureHosts]) {
    if (host !== reporter) deny(host, gate, row)
  }
})

it('rejects mismatches on either side and mutually consistent foreign bindings', () => {
  for (const change of [{ runId: 'fixture-run-02' }, { base: '2'.repeat(40) }, { policyVersion: 'fixture-policy-2' }]) {
    const otherGate = JSON.stringify({ ...gateOutcome, ...change })
    const otherRow = JSON.stringify({ ...ledger, ...change })
    deny(reporter, otherGate, row)
    deny(reporter, gate, otherRow)
    deny(reporter, otherGate, otherRow)
  }
  for (const change of [{ checkedAt: '2025-12-31T23:59:59.999Z' }, { checkedAt: '2026-01-01T00:00:00Z' },
    { verdict: 'passed' }, { verdict: 'unavailable' }, { blocker: null }, { head: run.base },
    { analysisId: 'analysis-02' }, { evidenceRefs: ['check-02'] }]) {
    deny(reporter, JSON.stringify({ ...gateOutcome, ...change }), row)
  }
  deny(reporter, gate, JSON.stringify({ ...ledger, done: ['receipt-02'] }))
  deny(reporter, gate, JSON.stringify({ ...ledger, failed: ['check-02'] }))
  deny(reporter, gate, JSON.stringify({ ...ledger, needsYou: ['pending-02'] }))
  deny(reporter, row, gate)
})

it('never turns an unavailable, unknown, pending or alleged passing outcome into a report', () => {
  for (const outcome of ['blocked', 'proposed', 'matched', 'scoped', 'passed', 'pending', 'unknown', '']) {
    deny(reporter, JSON.stringify({ ...gateOutcome, outcome }), row)
  }
  for (const verdict of ['unavailable', 'unknown', 'pending', 'pass', 'passed', 'success', 'FAILED', true]) {
    deny(reporter, JSON.stringify({ ...gateOutcome, verdict }), row)
  }
  const stopped = { outcome: 'stopped', blocker: 'unverified-fixture' }
  assert.ok(acceptsOutput('gatekeeper', gateOutcome))
  deny(reporter, JSON.stringify(stopped), row)
  deny(reporter, JSON.stringify({ role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner' }), row)
})

const rows = [
  { name: 'gate', data: gateOutcome, reject: (v: unknown) => deny(reporter, v, row) },
  { name: 'ledger', data: ledger, reject: (v: unknown) => deny(reporter, gate, v) },
]

it.each(rows)('requires every exact $name field and rejects added authority', ({ data, reject }) => {
  for (const [key, value] of Object.entries(data)) {
    reject(JSON.stringify(Object.fromEntries(Object.entries(data).filter(([name]) => name !== key))))
    for (const bad of [null, false, 'other', [value]]) {
      if (bad !== value) reject(JSON.stringify({ ...data, [key]: bad }))
    }
  }
  for (const extra of [{ approved: true }, { published: true }, { handoff: 'fixer' }, { path: '../other' },
    { credentials: 'fixture-only' }, { authorized: true }]) {
    reject(JSON.stringify({ ...data, ...extra }))
  }
})

it.each(rows)('stops on absent, ambiguous, malformed or nonprimitive $name rows', ({ data, reject }) => {
  const text = JSON.stringify(data)
  for (const value of [null, undefined, '', '{}', text.slice(1), text + ' ', 'x'.repeat(65536), data,
    Object(text), [text], text + text, `[${text},${text}]`,
    `{"runId":"fixture-run-02",${text.slice(1)}`, `${text.slice(0, -1)},"extra":true}`,
    JSON.stringify(Object.fromEntries(Object.entries(data).reverse())), text === row ? gate : row,
  ]) reject(value)
})

it('refuses conflicting ledger rows and duplicate order variants', () => {
  const reversed = JSON.stringify({ ...ledger, done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'],
    doneExtra: ['receipt-02'] })
  for (const value of [JSON.stringify({ ...ledger, done: [], failed: [], needsYou: [] }), reversed,
    `{"done":["receipt-01"],${row.slice(1)}`,
    `${row.slice(0, -1)},"needsYou":["pending-01"]}`]) {
    deny(reporter, gate, value)
  }
})

it('does not invoke caller hooks or accept missing or extra arguments', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = Object.freeze({
    get role() { return trap() }, get length() { return trap() }, get done() { return trap() },
    get failed() { return trap() }, get needsYou() { return trap() },
    toJSON: trap, toString: trap, [Symbol.toPrimitive]: trap,
    readFixture: trap, publish: trap, handoff: trap, read,
  })
  const traps = { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  for (let i = 0; i < exact.length; i++) {
    deny(...exact.slice(0, i))
    for (const value of [hooks, trap, new Proxy(reporter, traps), revoked.proxy]) {
      deny(...exact.slice(0, i), value, ...exact.slice(i + 1))
    }
  }
  for (const extra of [hooks, trap, undefined, row, gate]) deny(...exact, extra)
  const result: ReporterRead = hooks.read(...exact)
  assert.equal(result.outcome, 'incomplete')
  assert.equal(calls, 0)
})
