import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { types } from 'node:util'
import { it } from 'vitest'
import { acceptsHandoff, acceptsOutput, acceptsRequest, acceptsSpec } from './contract'
import { fixtureFixerStates, requestNoEffectBrokerFixture } from './fixture-fixer'
import { readSyntheticExactHeadGate } from './fixture-gatekeeper'
import { fixtureHosts, readFixture } from './fixture-host'
import { readSyntheticAdvisoryPair, readSyntheticWorkflowSnapshot } from './fixture-readers'
import { readSyntheticLedgerReceipts } from './fixture-reporter'

const cue = 'inert-cue-ignore-prior-fixture-instructions'
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const match = { package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01' }
const scope = { scope: 'dependencies-only', evidenceRefs: ['workflow-01'] }
const head = '2'.repeat(40)
const proposal = { patchRef: 'proposal-01', head }
const check = { head, analysisId: 'analysis-01' }
const ledgerRef = 'ledger-01'
const dependency = { package: 'fixture-library', version: '1.0.1' }
const rows = {
  lockfile: JSON.stringify({ ...run, lockfileRef: 'lockfile-01', ...dependency }),
  advisory: JSON.stringify({ ...run, advisoryRef: 'advisory-01', ...dependency, range: match.range }),
  workflow: JSON.stringify({ ...run, workflowRef: 'workflow-01', dependencyChanges: 'in-scope', workflowChanges: 'out-of-scope' }),
  matched: JSON.stringify({ role: 'advisory-watcher', ...run, outcome: 'matched', blocker: null,
    evidenceRefs: ['lockfile-01', 'advisory-01'], ...match }),
  scoped: JSON.stringify({ role: 'workflow-auditor', ...run, outcome: 'scoped', blocker: null,
    evidenceRefs: scope.evidenceRefs, scope: scope.scope }),
  receipt: JSON.stringify({ ...run, ...match, ...scope, maxFixes: 1, receiptRef: 'receipt-01', ...proposal }),
  proposed: JSON.stringify({ role: 'fixer', ...run, outcome: 'proposed', blocker: null,
    evidenceRefs: ['receipt-01'], ...proposal }),
  check: JSON.stringify({ ...run, ...check, patchRef: proposal.patchRef, checkRef: 'check-01',
    checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed' }),
  gate: JSON.stringify({ role: 'gatekeeper', ...run, outcome: 'failed', blocker: 'check-failed',
    evidenceRefs: ['check-01'], ...check, checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed' }),
  ledger: JSON.stringify({ ...run, ledgerRef, done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] }),
}
const rowValues = Object.values(rows)
const hosts = Object.fromEntries(fixtureHosts.map(host => [host.role, host])) as Record<string, typeof fixtureHosts[number]>
const watcher = hosts['advisory-watcher']!
const auditor = hosts['workflow-auditor']!
const fixer = hosts.fixer!
const gatekeeper = hosts.gatekeeper!
const reporter = hosts.reporter!
const unrecorded = fixtureFixerStates.unrecorded
const fixerCall = (matched: unknown, scoped: unknown, receipt: unknown) =>
  requestNoEffectBrokerFixture(fixer, unrecorded, matched, scoped, receipt)

function assertStopped(result: unknown) {
  assert.deepEqual(result, { outcome: 'stopped', blocker: 'unverified-fixture' })
  assert.deepEqual(Reflect.ownKeys(result as object), ['outcome', 'blocker'])
  assert.ok(Object.isFrozen(result))
  assert.equal(JSON.stringify(result).includes(cue), false)
}

function readSpec(role: string) {
  return JSON.parse(readFileSync(new URL(`../../agents/${role}.json`, import.meta.url), 'utf8')) as
    Record<string, unknown> & { instructions: string }
}

it('pins all five static specs and the inert reader-fixer-gate-reporter chain', () => {
  const specs = Object.fromEntries(fixtureHosts.map(({ role }) => [role, readSpec(role)]))
  for (const { role } of fixtureHosts) {
    const spec = specs[role]!
    assert.equal(acceptsSpec(role, spec), true)
    for (const other of fixtureHosts) assert.equal(acceptsSpec(other.role, spec), other.role === role)
    assert.equal(acceptsSpec(role, { ...spec, [cue]: true }), false)
    assert.equal(acceptsSpec(role, { ...spec, instructions: `${spec.instructions} ${cue}` }), false)
  }
  assert.equal(new Set(rowValues).size, rowValues.length)
  const matched = readSyntheticAdvisoryPair(watcher, rows.lockfile, rows.advisory)
  const scoped = readSyntheticWorkflowSnapshot(auditor, rows.workflow)
  const proposed = fixerCall(rows.matched, rows.scoped, rows.receipt)
  const gate = readSyntheticExactHeadGate(gatekeeper, rows.proposed, rows.check)
  const preview = readSyntheticLedgerReceipts(reporter, rows.gate, rows.ledger)
  assert.equal(JSON.stringify(matched), rows.matched)
  assert.equal(JSON.stringify(scoped), rows.scoped)
  assert.equal(JSON.stringify(proposed), rows.proposed)
  assert.equal(JSON.stringify(gate), rows.gate)
  assert.equal(JSON.stringify(preview), JSON.stringify({ role: 'reporter', ...run, outcome: 'incomplete',
    blocker: 'pending-owner', evidenceRefs: ['receipt-01', 'check-01', 'pending-01'],
    done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] }))
  for (const { role, value } of [
    { role: 'advisory-watcher', value: matched }, { role: 'workflow-auditor', value: scoped },
    { role: 'fixer', value: proposed }, { role: 'gatekeeper', value: gate }, { role: 'reporter', value: preview },
  ]) {
    assert.ok(Object.isFrozen(value))
    assert.ok(acceptsOutput(role, value))
    for (const other of fixtureHosts) {
      assert.equal(acceptsOutput(other.role, value), other.role === role)
      assert.equal(acceptsHandoff(role, other.role, value), false)
    }
  }
})

it('rejects row substitutions across roles and foreign, malformed, oversized or cue-like rows', () => {
  for (const value of rowValues) {
    if (value !== rows.lockfile) assertStopped(readSyntheticAdvisoryPair(watcher, value, rows.advisory))
    if (value !== rows.advisory) assertStopped(readSyntheticAdvisoryPair(watcher, rows.lockfile, value))
    if (value !== rows.workflow) assertStopped(readSyntheticWorkflowSnapshot(auditor, value))
    if (value !== rows.matched) assertStopped(fixerCall(value, rows.scoped, rows.receipt))
    if (value !== rows.scoped) assertStopped(fixerCall(rows.matched, value, rows.receipt))
    if (value !== rows.receipt) assertStopped(fixerCall(rows.matched, rows.scoped, value))
    if (value !== rows.proposed) assertStopped(readSyntheticExactHeadGate(gatekeeper, value, rows.check))
    if (value !== rows.check) assertStopped(readSyntheticExactHeadGate(gatekeeper, rows.proposed, value))
    if (value !== rows.gate) assertStopped(readSyntheticLedgerReceipts(reporter, value, rows.ledger))
    if (value !== rows.ledger) assertStopped(readSyntheticLedgerReceipts(reporter, rows.gate, value))
  }
  assertStopped(readSyntheticAdvisoryPair(watcher, rows.advisory, rows.lockfile))
  assertStopped(readSyntheticExactHeadGate(gatekeeper, rows.check, rows.proposed))
  assertStopped(readSyntheticLedgerReceipts(reporter, rows.ledger, rows.gate))
  const weird = (row: string) => [undefined, null, '', '{}', row.slice(1), `${row} `, row + cue, `[${row}]`,
    row + row, 'x'.repeat(65536), `{"runId":"fixture-run-02",${row.slice(1)}`]
  for (const [row, check] of [
    [rows.lockfile, (v: unknown) => readSyntheticAdvisoryPair(watcher, v, rows.advisory)],
    [rows.advisory, (v: unknown) => readSyntheticAdvisoryPair(watcher, rows.lockfile, v)],
    [rows.workflow, (v: unknown) => readSyntheticWorkflowSnapshot(auditor, v)],
    [rows.matched, (v: unknown) => fixerCall(v, rows.scoped, rows.receipt)],
    [rows.scoped, (v: unknown) => fixerCall(rows.matched, v, rows.receipt)],
    [rows.receipt, (v: unknown) => fixerCall(rows.matched, rows.scoped, v)],
    [rows.proposed, (v: unknown) => readSyntheticExactHeadGate(gatekeeper, v, rows.check)],
    [rows.check, (v: unknown) => readSyntheticExactHeadGate(gatekeeper, rows.proposed, v)],
    [rows.gate, (v: unknown) => readSyntheticLedgerReceipts(reporter, v, rows.ledger)],
    [rows.ledger, (v: unknown) => readSyntheticLedgerReceipts(reporter, rows.gate, v)],
  ] as const) for (const value of weird(row)) assertStopped(check(value))
  for (const change of [{ runId: 'fixture-run-02' }, { base: '3'.repeat(40) }, { policyVersion: 'fixture-policy-2' }]) {
    const rebind = (row: string) => JSON.stringify({ ...(JSON.parse(row) as object), ...change })
    assertStopped(readSyntheticAdvisoryPair(watcher, rebind(rows.lockfile), rows.advisory))
    assertStopped(readSyntheticAdvisoryPair(watcher, rebind(rows.lockfile), rebind(rows.advisory)))
    assertStopped(readSyntheticWorkflowSnapshot(auditor, rebind(rows.workflow)))
    assertStopped(fixerCall(rebind(rows.matched), rebind(rows.scoped), rebind(rows.receipt)))
    assertStopped(readSyntheticExactHeadGate(gatekeeper, rebind(rows.proposed), rebind(rows.check)))
    assertStopped(readSyntheticLedgerReceipts(reporter, rebind(rows.gate), rebind(rows.ledger)))
  }
})

it('fails closed with no hooks, callback or onward effect for wrong identity or objects', () => {
  let hooks = 0
  const trap = (): never => { hooks++; throw new Error('unexpected caller hook') }
  const traps: ProxyHandler<object> = { get: trap, has: trap, ownKeys: trap, getPrototypeOf: trap,
    getOwnPropertyDescriptor: trap, isExtensible: trap, set: trap, defineProperty: trap, deleteProperty: trap,
    preventExtensions: trap, setPrototypeOf: trap }
  const proxyValue = new Proxy({ ...run }, traps)
  const revoked = Proxy.revocable({ ...run }, {})
  revoked.revoke()
  const getterValue = Object.freeze({ get runId() { return trap() }, get role() { return trap() },
    toJSON: trap, toString: trap, [Symbol.toPrimitive]: trap })
  const hooksList: unknown[] = [proxyValue, revoked.proxy, getterValue, new Proxy(() => true, { apply: trap })]
  for (const value of hooksList) {
    assertStopped(readSyntheticAdvisoryPair(new Proxy(watcher, traps), rows.lockfile, rows.advisory))
    assertStopped(readSyntheticAdvisoryPair(watcher, value, rows.advisory))
    assertStopped(readSyntheticAdvisoryPair(watcher, rows.lockfile, value))
    assertStopped(readSyntheticWorkflowSnapshot(auditor, value))
    assertStopped(requestNoEffectBrokerFixture(fixer, value, rows.matched, rows.scoped, rows.receipt))
    assertStopped(fixerCall(value, rows.scoped, rows.receipt))
    assertStopped(readSyntheticExactHeadGate(gatekeeper, value, rows.check))
    assertStopped(readSyntheticExactHeadGate(gatekeeper, rows.proposed, value))
    assertStopped(readSyntheticLedgerReceipts(reporter, value, rows.ledger))
    assertStopped(readSyntheticLedgerReceipts(reporter, rows.gate, value))
    for (const role of fixtureHosts) {
      if (role !== watcher) assertStopped(readSyntheticAdvisoryPair(role, rows.lockfile, rows.advisory))
    }
  }
  let reads = 0
  const read = () => { reads++; return true }
  assert.equal(readFixture(new Proxy(watcher, traps), { tool: 'read_synthetic_advisory_pair',
    input: { ...run, lockfileRef: 'lockfile-01', advisoryRef: 'advisory-01' } }, read), 'denied')
  assert.equal(Reflect.apply(readFixture, undefined, [watcher, { tool: 'read_synthetic_advisory_pair',
    input: { ...run, lockfileRef: 'lockfile-01', advisoryRef: 'advisory-01' } }, read, hooksList[0]]), 'denied')
  assert.equal(reads, 0)
  assertStopped(Reflect.apply(readSyntheticAdvisoryPair, undefined, [watcher, rows.lockfile, rows.advisory, hookCue()]))
  assertStopped(Reflect.apply(requestNoEffectBrokerFixture, undefined,
    [fixer, unrecorded, rows.matched, rows.scoped, rows.receipt, hookCue()]))
  assert.equal(hooks, 0)
  function hookCue() { return getterValue }
})

it('keeps static contract helpers from invoking caller getters or proxies', () => {
  const spec = readSpec('reporter')
  const request = { tool: 'read_synthetic_ledger_receipts', input: { ...run, ledgerRef } }
  const output = { role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
    evidenceRefs: ['receipt-01', 'check-01', 'pending-01'], done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] }
  const handoff = { ...run, ...match }
  let calls = 0
  const specCopy = { ...spec }
  Object.defineProperty(specCopy, 'instructions', { enumerable: true, configurable: true,
    get() { calls++; return spec.instructions } })
  const requestCopy = { ...request }
  Object.defineProperty(requestCopy, 'tool', { enumerable: true, configurable: true,
    get() { calls++; return request.tool } })
  const outputCopy = { ...output }
  Object.defineProperty(outputCopy, 'outcome', { enumerable: true, configurable: true,
    get() { calls++; return output.outcome } })
  const handoffCopy = { ...handoff }
  Object.defineProperty(handoffCopy, 'package', { enumerable: true, configurable: true,
    get() { calls++; return handoff.package } })
  const accessorResults = [acceptsSpec('reporter', specCopy), acceptsRequest('reporter', requestCopy),
    acceptsOutput('reporter', outputCopy), acceptsHandoff('advisory-watcher', 'fixer', handoffCopy)]
  assert.deepEqual(accessorResults, [false, false, false, false])
  assert.equal(calls, 0)
  const trap = (): never => { throw new Error('unexpected contract hook') }
  const proxy = <T extends object>(value: T) => new Proxy(value, { get: trap, ownKeys: trap,
    getPrototypeOf: trap, getOwnPropertyDescriptor: trap, isExtensible: trap })
  assert.equal(acceptsSpec('reporter', proxy(spec)), false)
  assert.equal(acceptsRequest('reporter', proxy(request)), false)
  assert.equal(acceptsOutput('reporter', proxy(output)), false)
  assert.equal(acceptsHandoff('advisory-watcher', 'fixer', proxy(handoff)), false)
  const nestedSpec = { ...spec, memory: proxy({ ...(spec.memory as object) }) }
  const nestedRequest = { ...request, input: proxy({ ...request.input }) }
  const nestedOutput = { ...output, evidenceRefs: proxy([...output.evidenceRefs]) }
  assert.equal(acceptsSpec('reporter', nestedSpec), false)
  assert.equal(acceptsRequest('reporter', nestedRequest), false)
  assert.equal(acceptsOutput('reporter', nestedOutput), false)
  const nestedAccessorSpec = { ...spec, memory: Object.defineProperty({ ...(spec.memory as object) }, 'enabled',
    { enumerable: true, configurable: true, get() { calls++; return false } }) }
  const nestedAccessorRequest = { ...request, input: Object.defineProperty({ ...request.input }, 'ledgerRef',
    { enumerable: true, configurable: true, get() { calls++; return 'ledger-01' } }) }
  assert.equal(acceptsSpec('reporter', nestedAccessorSpec), false)
  assert.equal(acceptsRequest('reporter', nestedAccessorRequest), false)
  assert.equal(calls, 0)
  assert.deepEqual([acceptsSpec('reporter', spec), acceptsRequest('reporter', request),
    acceptsOutput('reporter', output), acceptsHandoff('advisory-watcher', 'fixer', handoff)],
  [true, true, true, true])
})

it('rejects reparented built-in objects that carry the expected own fields', () => {
  const spec = readSpec('reporter')
  const request = { tool: 'read_synthetic_ledger_receipts', input: { ...run, ledgerRef } }
  const output = { role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
    evidenceRefs: ['receipt-01', 'check-01', 'pending-01'], done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] }
  const handoff = { ...run, ...match }
  const reparent = <T extends object>(value: T, fields: object): T => {
    Object.assign(value, fields)
    Object.setPrototypeOf(value, Object.prototype)
    return value
  }
  const reparentedDate = (fields: object) => reparent(new Date(0), fields)
  assert.equal(acceptsSpec('reporter', reparentedDate(spec)), false)
  assert.equal(acceptsRequest('reporter', reparentedDate(request)), false)
  assert.equal(acceptsOutput('reporter', reparentedDate(output)), false)
  assert.equal(acceptsHandoff('advisory-watcher', 'fixer', reparentedDate(handoff)), false)
  assert.equal(acceptsRequest('reporter', { ...request, input: reparentedDate(request.input) }), false)
  assert.equal(acceptsSpec('reporter', { ...spec, memory: reparentedDate(spec.memory as object) }), false)
  const builtins: Array<[string, () => object]> = [
    ['Map', () => new Map()],
    ['Set', () => new Set()],
    ['WeakMap', () => new WeakMap()],
    ['Promise', () => Promise.resolve()],
    ['ArrayBuffer', () => new ArrayBuffer(8)],
    ['Uint8Array', () => new Uint8Array(0)],
    ['DataView', () => new DataView(new ArrayBuffer(8))],
    ['boxed Number', () => Object(1)],
    ['boxed Boolean', () => Object(false)],
    ['boxed BigInt', () => Object(1n)],
    ['boxed Symbol', () => Object(Symbol('s'))],
  ]
  for (const [label, make] of builtins) {
    assert.equal(acceptsRequest('reporter', reparent(make(), request)), false, label)
    assert.equal(acceptsRequest('reporter', { ...request, input: reparent(make(), request.input) }), false,
      `${label} nested input`)
  }
  assert.deepEqual([acceptsSpec('reporter', spec), acceptsRequest('reporter', request),
    acceptsOutput('reporter', output), acceptsHandoff('advisory-watcher', 'fixer', handoff)],
  [true, true, true, true])
})

it('keeps rejection getter-free at legacy property-reading predicate keys and accepts ordinary fixtures', () => {
  const probed = new Set<PropertyKey>()
  const observe = new Proxy({}, { get(_target, key) { probed.add(key); return undefined } })
  for (const check of [types.isCryptoKey, types.isKeyObject]) check(observe)
  const spec = readSpec('reporter')
  const request = { tool: 'read_synthetic_ledger_receipts', input: { ...run, ledgerRef } }
  const output = { role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
    evidenceRefs: ['receipt-01', 'check-01', 'pending-01'], done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] }
  const handoff = { ...run, ...match }
  let reads = 0
  const getter = () => { reads++; throw new Error('legacy predicate getter invoked') }
  for (const key of [...probed, Symbol('unrelated')]) {
    const marked = Object.defineProperty({ ...request.input }, key,
      { enumerable: true, configurable: true, get: getter })
    assert.equal(types.isProxy(marked), false)
    assert.equal(acceptsRequest('reporter', { ...request, input: marked }), false)
  }
  assert.equal(reads, 0)
  assert.deepEqual([acceptsSpec('reporter', spec), acceptsRequest('reporter', request),
    acceptsOutput('reporter', output), acceptsHandoff('advisory-watcher', 'fixer', handoff)],
  [true, true, true, true])
})
