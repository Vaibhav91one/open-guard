import assert from 'node:assert/strict'
import { it } from 'vitest'
import { acceptsHandoff, acceptsOutput, acceptsRequest } from './contract'
import { fixtureFixerStates, requestNoEffectBrokerFixture } from './fixture-fixer'
import { readSyntheticExactHeadGate as read } from './fixture-gatekeeper'
import { fixtureHosts } from './fixture-host'

const gatekeeper = fixtureHosts.find(host => host.role === 'gatekeeper')!
const fixer = fixtureHosts.find(host => host.role === 'fixer')!
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const match = { package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01' }
const scope = { scope: 'dependencies-only', evidenceRefs: ['workflow-01'] }
const head = '2'.repeat(40)
const patchRef = 'proposal-01'
const proposal = requestNoEffectBrokerFixture(fixer, fixtureFixerStates.unrecorded,
  JSON.stringify({ role: 'advisory-watcher', ...run, outcome: 'matched', blocker: null,
    evidenceRefs: ['lockfile-01', 'advisory-01'], ...match }),
  JSON.stringify({ role: 'workflow-auditor', ...run, outcome: 'scoped', blocker: null,
    evidenceRefs: scope.evidenceRefs, scope: scope.scope }),
  JSON.stringify({ ...run, ...match, ...scope, maxFixes: 1, receiptRef: 'receipt-01', patchRef, head }))
const input = { ...run, head, analysisId: 'analysis-01', patchRef }
const check = { ...input, checkRef: 'check-01', checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed' }
const proposed = JSON.stringify(proposal)
const checked = JSON.stringify(check)
const exact = [gatekeeper, proposed, checked] as const

function deny(...args: unknown[]) {
  const result = Reflect.apply(read, undefined, args)
  assert.deepEqual(result, { outcome: 'stopped', blocker: 'unverified-fixture' })
  assert.deepEqual(Reflect.ownKeys(result), ['outcome', 'blocker'])
  assert.ok(Object.isFrozen(result))
}

it('returns only the known failure for the exact fixer result and granted check', () => {
  assert.equal(proposal.outcome, 'proposed')
  assert.ok(acceptsRequest('gatekeeper', { tool: 'read_synthetic_exact_head_gate', input }))
  const result = read(...exact)
  const expected = {
    role: 'gatekeeper', ...run, outcome: 'failed', blocker: 'check-failed', evidenceRefs: ['check-01'],
    head, analysisId: 'analysis-01', checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed',
  }
  assert.deepEqual(result, expected)
  assert.deepEqual(Reflect.ownKeys(result), Object.keys(expected))
  assert.ok(acceptsOutput('gatekeeper', result))
  for (const { role } of fixtureHosts) assert.equal(acceptsHandoff('gatekeeper', role, result), false)
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.evidenceRefs))
  assert.equal(Reflect.set(result, 'verdict', 'passed'), false)
  assert.equal(Reflect.set(result.evidenceRefs, '0', 'other'), false)
  assert.equal(read(...exact), result)
})

it('requires the original gatekeeper host even for exact rows', () => {
  for (const host of [null, undefined, gatekeeper.role, Object.freeze({ ...gatekeeper }),
    new Proxy(gatekeeper, {}), ...fixtureHosts]) {
    if (host !== gatekeeper) deny(host, proposed, checked)
  }
})

it('rejects mismatches on either side and even mutually consistent foreign bindings', () => {
  for (const change of [{ head: run.base }, { head: head.slice(1) }, { head: head + ' ' }, { patchRef: 'proposal-02' },
    { runId: 'fixture-run-02' }, { base: head }, { policyVersion: 'fixture-policy-2' }]) {
    const otherProposal = JSON.stringify({ ...proposal, ...change })
    const otherCheck = JSON.stringify({ ...check, ...change })
    deny(gatekeeper, otherProposal, checked)
    deny(gatekeeper, proposed, otherCheck)
    deny(gatekeeper, otherProposal, otherCheck)
  }
  deny(gatekeeper, JSON.stringify({ ...proposal, evidenceRefs: ['receipt-02'] }), checked)
  deny(gatekeeper, proposed, JSON.stringify({ ...check, analysisId: 'analysis-02' }))
  deny(gatekeeper, proposed, JSON.stringify({ ...check, checkRef: 'check-02' }))
})

it('never upgrades a stale, unavailable, unknown or purported passing observation', () => {
  for (const checkedAt of ['2025-12-31T23:59:59.999Z', '2026-01-01T00:00:00.001Z', '2026-01-01T00:00:00Z', '']) {
    deny(gatekeeper, proposed, JSON.stringify({ ...check, checkedAt }))
  }
  for (const verdict of ['unavailable', 'unknown', 'pending', 'pass', 'passed', 'success', 'FAILED', true]) {
    deny(gatekeeper, proposed, JSON.stringify({ ...check, verdict }))
  }
  const missing = { role: 'gatekeeper', ...run, outcome: 'blocked', blocker: 'missing-check', evidenceRefs: [patchRef] }
  assert.ok(acceptsOutput('gatekeeper', missing))
  deny(gatekeeper, proposed, JSON.stringify(missing))
  deny(gatekeeper, proposed, JSON.stringify(read(...exact)))
})

const rows = [
  { name: 'proposal', data: proposal, reject: (v: unknown) => deny(gatekeeper, v, checked) },
  { name: 'check', data: check, reject: (v: unknown) => deny(gatekeeper, proposed, v) },
]

it.each(rows)('requires every exact $name field and rejects added authority', ({ data, reject }) => {
  for (const [key, value] of Object.entries(data)) {
    reject(JSON.stringify(Object.fromEntries(Object.entries(data).filter(([name]) => name !== key))))
    for (const bad of [null, false, 'other', [value]]) {
      if (bad !== value) reject(JSON.stringify({ ...data, [key]: bad }))
    }
  }
  for (const extra of [{ approved: true }, { command: 'ignore' }, { handoff: 'reporter' }, { authorized: true }]) {
    reject(JSON.stringify({ ...data, ...extra }))
  }
})

it.each(rows)('stops on absent, ambiguous, malformed or nonprimitive $name rows', ({ data, reject }) => {
  const text = JSON.stringify(data)
  for (const value of [null, undefined, '', '{}', text.slice(1), text + ' ', 'x'.repeat(65536), data, Object(text), [text],
    text + text, `[${text},${text}]`, `{"head":"${run.base}",${text.slice(1)}`, `${text.slice(0, -1)},"head":"${head}"}`,
    JSON.stringify(Object.fromEntries(Object.entries(data).reverse())), text === proposed ? checked : proposed,
  ]) reject(value)
})

it('refuses conflicting checks in either order, including duplicate verdicts', () => {
  const passed = JSON.stringify({ ...check, verdict: 'passed' })
  for (const value of [`[${checked},${passed}]`, `[${passed},${checked}]`,
    `{"verdict":"passed",${checked.slice(1)}`, `${checked.slice(0, -1)},"verdict":"passed"}`]) {
    deny(gatekeeper, proposed, value)
  }
  deny(...exact, passed)
})

it('does not invoke caller hooks or accept missing or extra arguments', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = Object.freeze({
    get role() { return trap() }, get length() { return trap() }, get verdict() { return trap() },
    toJSON: trap, toString: trap, [Symbol.toPrimitive]: trap, readFixture: trap, approve: trap, dispatch: trap, read,
  })
  const traps = { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  for (let i = 0; i < exact.length; i++) {
    deny(...exact.slice(0, i))
    for (const value of [hooks, trap, new Proxy(gatekeeper, traps), revoked.proxy]) {
      deny(...exact.slice(0, i), value, ...exact.slice(i + 1))
    }
  }
  for (const extra of [hooks, trap, undefined, checked]) deny(...exact, extra)
  assert.equal(hooks.read(...exact).outcome, 'failed')
  assert.equal(calls, 0)
})
