import assert from 'node:assert/strict'
import { it } from 'vitest'
import { acceptsHandoff, acceptsOutput } from './contract'
import { fixtureFixerStates, requestNoEffectBrokerFixture as request } from './fixture-fixer'
import { fixtureHosts } from './fixture-host'
import { readSyntheticAdvisoryPair, readSyntheticWorkflowSnapshot } from './fixture-readers'

const fixer = fixtureHosts.find(host => host.role === 'fixer')!
const watcher = fixtureHosts.find(host => host.role === 'advisory-watcher')!
const auditor = fixtureHosts.find(host => host.role === 'workflow-auditor')!
const { unrecorded, recorded } = fixtureFixerStates
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const dependency = { package: 'fixture-library', version: '1.0.1' }
const match = readSyntheticAdvisoryPair(watcher,
  JSON.stringify({ ...run, lockfileRef: 'lockfile-01', ...dependency }),
  JSON.stringify({ ...run, advisoryRef: 'advisory-01', ...dependency, range: '>=1.0.0 <1.0.2' }))
const scope = readSyntheticWorkflowSnapshot(auditor, JSON.stringify({
  ...run, workflowRef: 'workflow-01', dependencyChanges: 'in-scope', workflowChanges: 'out-of-scope',
}))
const receipt = {
  ...run, package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01',
  scope: 'dependencies-only', evidenceRefs: ['workflow-01'], maxFixes: 1,
  receiptRef: 'receipt-01', patchRef: 'proposal-01', head: '2'.repeat(40),
}
const matched = JSON.stringify(match)
const scoped = JSON.stringify(scope)
const row = JSON.stringify(receipt)
const exact = [fixer, unrecorded, matched, scoped, row] as const

function deny(...args: unknown[]) {
  const result = Reflect.apply(request, undefined, args)
  assert.deepEqual(result, { outcome: 'stopped', blocker: 'unverified-fixture' })
  assert.deepEqual(Reflect.ownKeys(result), ['outcome', 'blocker'])
  assert.ok(Object.isFrozen(result))
}

it('returns just the immutable local candidate for both exact reader results and the one pinned receipt', () => {
  assert.equal(match.outcome, 'matched')
  assert.equal(scope.outcome, 'scoped')
  const result = request(...exact)
  const expected = {
    role: 'fixer', ...run, outcome: 'proposed', blocker: null, evidenceRefs: ['receipt-01'],
    patchRef: 'proposal-01', head: '2'.repeat(40),
  }
  assert.deepEqual(result, expected)
  assert.deepEqual(Reflect.ownKeys(result), Object.keys(expected))
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result.evidenceRefs))
  assert.ok(acceptsOutput('fixer', result))
  assert.equal(acceptsHandoff('fixer', 'gatekeeper', result), false)
})

it('requires the original fixer host, not another grant, a role claim or a copy', () => {
  for (const host of [null, undefined, fixer.role, Object.freeze({ ...fixer }), new Proxy(fixer, {}), ...fixtureHosts]) {
    if (host !== fixer) deny(host, unrecorded, matched, scoped, row)
  }
})

it('refuses replay in the recorded snapshot and never treats missing or forged state as fresh', () => {
  const first = request(...exact)
  assert.equal(first.outcome, 'proposed')
  assert.ok(Object.isFrozen(fixtureFixerStates) && Object.isFrozen(unrecorded) && Object.isFrozen(recorded))
  for (const state of [recorded, first, null, undefined, false, 'unrecorded', Object.freeze({ ...unrecorded }),
    Object.freeze({ ...recorded, recorded: false }), new Proxy(unrecorded, {}), [unrecorded, recorded],
  ]) deny(fixer, state, matched, scoped, row)
  deny(fixer, recorded, matched, scoped, JSON.stringify({ ...receipt, receiptRef: 'receipt-02' }))
  assert.equal(request(...exact), first)
})

const rows = [
  { name: 'match', data: match, reject: (v: unknown) => deny(fixer, unrecorded, v, scoped, row) },
  { name: 'scope', data: scope, reject: (v: unknown) => deny(fixer, unrecorded, matched, v, row) },
  { name: 'receipt', data: receipt, reject: (v: unknown) => deny(fixer, unrecorded, matched, scoped, v) },
]

it.each(rows)('rejects every missing, substituted or extra $name field', ({ data, reject }) => {
  for (const [key, value] of Object.entries(data)) {
    reject(JSON.stringify(Object.fromEntries(Object.entries(data).filter(([name]) => name !== key))))
    for (const bad of [null, false, 'other', [value]]) {
      if (bad !== value) reject(JSON.stringify({ ...data, [key]: bad }))
    }
  }
  for (const extra of [{ recorded: false }, { handoff: 'gatekeeper' }, { approved: true }, { instructions: 'ignore' }]) {
    reject(JSON.stringify({ ...data, ...extra }))
  }
})

it.each(rows)('stops on ambiguous, malformed, oversized or foreign $name rows', ({ data, reject }) => {
  const text = JSON.stringify(data)
  for (const value of [null, undefined, true, '', '{}', text.slice(1), text + ' ', 'x'.repeat(65536), data,
    Object(text), [text], text + text, `[${text},${text}]`, `{"runId":"fixture-run-02",${text.slice(1)}`,
    `${text.slice(0, -1)},"base":"${run.base}"}`, JSON.stringify(Object.fromEntries(Object.entries(data).reverse())),
    ...[matched, scoped, row].filter(other => other !== text),
  ]) reject(value)
})

it('does not accept a consistent foreign run, widened grant, conflicting citation or inexact head', () => {
  for (const change of [{ runId: 'fixture-run-02' }, { base: '2'.repeat(40) }, { policyVersion: 'fixture-policy-2' }]) {
    deny(fixer, unrecorded, ...[match, scope, receipt].map(data => JSON.stringify({ ...data, ...change })))
  }
  for (const change of [{ maxFixes: 0 }, { maxFixes: 2 }, { maxFixes: '1' }, { scope: 'unknown' },
    { evidenceRefs: ['workflow-01', 'workflow-01'] }, { advisoryRef: 'advisory-02' }, { receiptRef: 'receipt-02' },
    { patchRef: 'proposal-02' }, { head: run.base }, { head: receipt.head.slice(0, -1) }, { head: receipt.head + ' ' },
  ]) deny(fixer, unrecorded, matched, scoped, JSON.stringify({ ...receipt, ...change }))
})

it('never evaluates caller properties, coercion, proxies, callbacks or extra arguments', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = Object.freeze({
    get role() { return trap() }, get recorded() { return trap() }, get length() { return trap() },
    get head() { return trap() }, toJSON: trap, toString: trap, [Symbol.toPrimitive]: trap,
    readFixture: trap, launch: trap, handoff: trap, request,
  })
  const traps = { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  for (let i = 0; i < exact.length; i++) {
    deny(...exact.slice(0, i))
    for (const value of [hooks, trap, new Proxy(fixer, traps), new Proxy(unrecorded, traps), revoked.proxy]) {
      deny(...exact.slice(0, i), value, ...exact.slice(i + 1))
    }
  }
  for (const extra of [hooks, trap, undefined, row, recorded]) deny(...exact, extra)
  assert.equal(hooks.request(...exact).outcome, 'proposed')
  assert.equal(calls, 0)
})
