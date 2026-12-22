import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticCheckpointFixture } from './checkpoint-fixture'

const identity = { version: 1, runId: 'synthetic-run-01', checkpointId: 'synthetic-checkpoint-01' }
const stage = Object.freeze({ ...identity, observationId: 'synthetic-observation-01', kind: 'stage', value: 'review' })
const cursor = Object.freeze({ ...identity, observationId: 'synthetic-observation-02', kind: 'cursor', value: 7 })
const snapshot = Object.freeze([stage, cursor])
const formatted = JSON.stringify(snapshot)

function expectBlocked(...args: unknown[]) {
  const result = Reflect.apply(syntheticCheckpointFixture, undefined, args)
  assert.deepEqual(result, { blocked: true, formatted: null })
  assert.ok(Object.isFrozen(result))
}

it('round-trips the frozen checkpoint with exact observation IDs, order, types and values', () => {
  const result = syntheticCheckpointFixture(snapshot)
  assert.ok(Object.isFrozen(result))
  assert.deepEqual(result, { blocked: false, formatted })
  assert.ok(result.formatted !== null)
  const restored = JSON.parse(result.formatted)
  assert.deepEqual(restored, snapshot)
  assert.deepEqual(syntheticCheckpointFixture(restored), result)
  assert.deepEqual(restored, snapshot)
})

it('formats equivalent records identically without reordering or freezing the input', () => {
  const records = snapshot.map(({ observationId, kind, value }) => ({ kind, value, observationId, ...identity }))
  const before = JSON.stringify(records)
  assert.notEqual(before, formatted)
  assert.deepEqual(syntheticCheckpointFixture(records), { blocked: false, formatted })
  assert.equal(JSON.stringify(records), before)
  assert.ok(!Object.isFrozen(records) && records.every(row => !Object.isFrozen(row)))
})

it('rechecks each read without advancing the cursor or remembering a previous result', () => {
  const mutableCursor = { ...cursor, value: 7 }
  const records = [stage, mutableCursor]
  for (let read = 0; read < 3; read++) {
    assert.deepEqual(syntheticCheckpointFixture(records), { blocked: false, formatted })
    assert.deepEqual(records, snapshot)
    mutableCursor.value = 8
    expectBlocked(records)
    expectBlocked(records)
    assert.deepEqual(records, [stage, { ...cursor, value: 8 }])
    mutableCursor.value = 7
  }
})

it.each([
  ['empty', []],
  ['missing stage', [cursor]],
  ['missing cursor', [stage]],
  ['reversed', [cursor, stage]],
  ['duplicate stage', [stage, { ...stage }]],
  ['duplicate cursor', [stage, cursor, { ...cursor }]],
  ['duplicate ID', [stage, { ...cursor, observationId: stage.observationId }]],
  ['contradictory stage', [{ ...stage, value: 'scan' }, stage, cursor]],
  ['contradictory cursor', [stage, cursor, { ...cursor, value: 6 }]],
  ['unknown observation', [stage, { ...cursor, kind: 'unknown' }]],
  ['altered stage', [{ ...stage, value: 'review ' }, cursor]],
  ['altered cursor', [stage, { ...cursor, value: 6 }]],
] as const)('blocks the entire snapshot: %s', (_, records) => {
  expectBlocked(records)
})

it('requires the exact version on both records, even when their versions agree', () => {
  for (const version of [0, 2, -1, 1.5, NaN, Infinity, '1', true, null]) {
    expectBlocked([{ ...stage, version }, cursor])
    expectBlocked([stage, { ...cursor, version }])
    expectBlocked(snapshot.map(row => ({ ...row, version })))
  }
})

it('pins both identities and each observation independently', () => {
  for (const key of ['runId', 'checkpointId', 'observationId', 'kind']) {
    expectBlocked([{ ...stage, [key]: 'other' }, cursor])
    expectBlocked([stage, { ...cursor, [key]: 'other' }])
    expectBlocked(snapshot.map(row => ({ ...row, [key]: 'other' })))
  }
  expectBlocked([{ ...stage, observationId: cursor.observationId }, { ...cursor, observationId: stage.observationId }])
  expectBlocked([stage, { ...cursor, value: '7' }])
})

it('requires one dense array with only the two visible own data slots', () => {
  expectBlocked()
  expectBlocked(snapshot, undefined)
  for (const index of snapshot.keys()) {
    const sparse = [...snapshot]
    Reflect.deleteProperty(sparse, index)
    expectBlocked(sparse)
    expectBlocked(Object.defineProperty([...snapshot], index, { enumerable: false }))
  }
  for (const invalid of [null, undefined, false, formatted, { ...snapshot, length: 2 }, Object.create(snapshot),
    Object.assign([...snapshot], { extra: true })]) {
    expectBlocked(invalid)
  }
})

it('blocks missing, malformed, inherited, extra or hidden fields on either observation', () => {
  for (const [index, row] of snapshot.entries()) {
    for (const invalid of [null, undefined, false, 'review', [], Object.create(row), Object.assign(new Date(0), row),
      { ...row, extra: true }, { ...row, [Symbol()]: true }]) {
      expectBlocked(snapshot.with(index, invalid))
    }
    for (const [key, value] of Object.entries(row)) {
      const partial = { ...row }
      Reflect.deleteProperty(partial, key)
      expectBlocked(snapshot.with(index, partial))
      expectBlocked(snapshot.with(index, Object.defineProperty({ ...row }, key, { enumerable: false })))
      for (const invalid of [undefined, null, false, NaN, Infinity, 1n, Symbol(), Object(value), [value]]) {
        expectBlocked(snapshot.with(index, { ...row, [key]: invalid }))
      }
    }
  }
})

it('does not call getters, proxy traps, iterators, serialization or coercion hooks', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = { toJSON: trap, toString: trap, valueOf: trap, [Symbol.toPrimitive]: trap }
  const traps = { get: trap, getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(snapshot, traps)
  revoked.revoke()
  expectBlocked(revoked.proxy)
  expectBlocked(new Proxy(snapshot, traps))
  expectBlocked(Object.assign([...snapshot], { [Symbol.iterator]: trap }))
  expectBlocked(Object.assign([...snapshot], { toJSON: trap }))
  for (const [index, row] of snapshot.entries()) {
    expectBlocked(Object.defineProperty([...snapshot], index, { get: trap }))
    expectBlocked(snapshot.with(index, new Proxy(row, traps)))
    const withHook = { ...row, toJSON: trap }
    expectBlocked(snapshot.with(index, withHook))
    for (const key of Object.keys(row)) {
      expectBlocked(snapshot.with(index, Object.defineProperty({ ...row }, key, { get: trap })))
      expectBlocked(snapshot.with(index, { ...row, [key]: hooks }))
      expectBlocked(snapshot.with(index, { ...row, [key]: trap }))
    }
  }
  assert.equal(calls, 0)
})
