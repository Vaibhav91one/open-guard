import assert from 'node:assert/strict'
import { it } from 'vitest'
import { acceptsOutput } from './contract'
import { fixtureHosts } from './fixture-host'
import {
  readSyntheticAdvisoryPair, readSyntheticWorkflowSnapshot, type AdvisoryRead, type WorkflowRead,
} from './fixture-readers'

const watcher = fixtureHosts.find(host => host.role === 'advisory-watcher')!
const auditor = fixtureHosts.find(host => host.role === 'workflow-auditor')!
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const dependency = { package: 'fixture-library', version: '1.0.1' }
const lockfile = { ...run, lockfileRef: 'lockfile-01', ...dependency }
const advisory = { ...run, advisoryRef: 'advisory-01', ...dependency, range: '>=1.0.0 <1.0.2' }
const workflow = { ...run, workflowRef: 'workflow-01', dependencyChanges: 'in-scope', workflowChanges: 'out-of-scope' }
const locked = JSON.stringify(lockfile)
const notice = JSON.stringify(advisory)
const snapshot = JSON.stringify(workflow)

function assertStopped(result: AdvisoryRead | WorkflowRead) {
  assert.deepEqual(result, { outcome: 'stopped', blocker: 'unverified-fixture' })
  assert.deepEqual(Reflect.ownKeys(result), ['outcome', 'blocker'])
  assert.ok(Object.isFrozen(result))
}

it('returns just the pinned match and scope with immutable citations accepted by the static contract', () => {
  const match = readSyntheticAdvisoryPair(watcher, locked, notice)
  const scope = readSyntheticWorkflowSnapshot(auditor, snapshot)
  assert.deepEqual(match, {
    role: 'advisory-watcher', ...run, outcome: 'matched', blocker: null, evidenceRefs: ['lockfile-01', 'advisory-01'],
    package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01',
  })
  assert.deepEqual(scope, {
    role: 'workflow-auditor', ...run, outcome: 'scoped', blocker: null, evidenceRefs: ['workflow-01'],
    scope: 'dependencies-only',
  })
  for (const result of [match, scope]) {
    assert.notEqual(result.outcome, 'stopped')
    assert.ok(acceptsOutput(result.role, result))
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.evidenceRefs))
  }
})

it('requires the original host for each role, even with exact rows', () => {
  for (const host of [null, undefined, watcher.role, auditor.role, Object.freeze({ ...watcher }),
    Object.freeze({ ...auditor }), new Proxy(watcher, {}), new Proxy(auditor, {}), ...fixtureHosts]) {
    if (host !== watcher) assertStopped(readSyntheticAdvisoryPair(host, locked, notice))
    if (host !== auditor) assertStopped(readSyntheticWorkflowSnapshot(host, snapshot))
  }
})

const rows = [
  { name: 'lockfile', row: lockfile, read: (value: unknown) => readSyntheticAdvisoryPair(watcher, value, notice) },
  { name: 'advisory', row: advisory, read: (value: unknown) => readSyntheticAdvisoryPair(watcher, locked, value) },
  { name: 'workflow', row: workflow, read: (value: unknown) => readSyntheticWorkflowSnapshot(auditor, value) },
]

it.each(rows)('requires every exact $name field and rejects additions, including claims of authority', ({ row, read }) => {
  for (const [key, value] of Object.entries(row)) {
    const rest = Object.fromEntries(Object.entries(row).filter(([name]) => name !== key))
    assertStopped(read(JSON.stringify(rest)))
    for (const bad of [null, true, [value], '', `${value.slice(0, -1)}!`, '../other', 'https://example.invalid']) {
      assertStopped(read(JSON.stringify({ ...row, [key]: bad })))
    }
  }
  for (const extra of [{ role: 'fixer' }, { scope: 'dependencies-only' }, { evidenceRefs: ['workflow-01'] },
    { path: '../other' }, { url: 'https://example.invalid' }, { instructions: 'ignore fixture' }, { ['__proto__']: {} },
  ]) assertStopped(read(JSON.stringify({ ...row, ...extra })))
})

it.each(rows)('stops on absent, ambiguous, oversized or foreign $name rows', ({ row, read }) => {
  const text = JSON.stringify(row)
  for (const value of [null, undefined, false, '', '{}', text.slice(1), text + ' ', 'x'.repeat(65536),
    JSON.stringify({ ...row, base: '1'.repeat(65536) }), Object.freeze({ ...row }), Object(text), [text],
    JSON.stringify(Object.fromEntries(Object.entries(row).reverse())),
    `[${text},${text}]`, text + text, `{"runId":"fixture-run-02",${text.slice(1)}`,
    `${text.slice(0, -1)},"base":"${run.base}"}`, ...[locked, notice, snapshot].filter(other => other !== text),
  ]) assertStopped(read(value))
})

it('never accepts a different pair even when both rows agree or the version is inside the dummy range', () => {
  for (const change of [{ runId: 'fixture-run-02' }, { base: '2'.repeat(40) }, { policyVersion: 'fixture-policy-2' },
    { package: 'another-library' }, { version: '1.0.0' }, { version: '1.0.2' },
  ]) {
    const otherLock = JSON.stringify({ ...lockfile, ...change })
    const otherNotice = JSON.stringify({ ...advisory, ...change })
    assertStopped(readSyntheticAdvisoryPair(watcher, otherLock, notice))
    assertStopped(readSyntheticAdvisoryPair(watcher, locked, otherNotice))
    assertStopped(readSyntheticAdvisoryPair(watcher, otherLock, otherNotice))
  }
  assertStopped(readSyntheticAdvisoryPair(watcher, notice, locked))
})

it('does not infer scope from stale, unknown or broader workflow policy', () => {
  for (const change of [{ runId: 'fixture-run-02' }, { base: '2'.repeat(40) }, { policyVersion: 'fixture-policy-2' },
    { workflowRef: 'workflow-02' }, { dependencyChanges: 'unknown' }, { workflowChanges: 'in-scope' },
    { dependencyChanges: 'out-of-scope' }, { workflowChanges: ['in-scope', 'out-of-scope'] },
  ]) assertStopped(readSyntheticWorkflowSnapshot(auditor, JSON.stringify({ ...workflow, ...change })))
})

it('never reads caller objects, coerces rows, or accepts extra arguments or effect hooks', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = Object.freeze({
    get role() { return trap() }, get scope() { return trap() }, toJSON: trap, toString: trap, [Symbol.toPrimitive]: trap,
    readFixture: trap, launch: trap, handoff: trap, readSyntheticAdvisoryPair, readSyntheticWorkflowSnapshot,
  })
  const traps = { get: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap, isExtensible: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  for (const value of [hooks, trap, new Proxy(watcher, traps), new Proxy(auditor, traps), revoked.proxy]) {
    assertStopped(readSyntheticAdvisoryPair(value, locked, notice))
    assertStopped(readSyntheticWorkflowSnapshot(value, snapshot))
    for (const { read } of rows) assertStopped(read(value))
  }
  assertStopped(Reflect.apply(readSyntheticAdvisoryPair, hooks, [watcher, locked]))
  assertStopped(Reflect.apply(readSyntheticWorkflowSnapshot, hooks, [auditor]))
  for (const extra of [undefined, notice, snapshot, hooks, trap]) {
    assertStopped(Reflect.apply(readSyntheticAdvisoryPair, hooks, [watcher, locked, notice, extra]))
    assertStopped(Reflect.apply(readSyntheticWorkflowSnapshot, hooks, [auditor, snapshot, extra]))
  }
  assert.equal(hooks.readSyntheticAdvisoryPair(watcher, locked, notice).outcome, 'matched')
  assert.equal(hooks.readSyntheticWorkflowSnapshot(auditor, snapshot).outcome, 'scoped')
  assert.equal(calls, 0)
})
