import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticLogFixture } from './log-fixture'

const runId = 'synthetic-run-01'
const scan = Object.freeze({ runId, step: 1, kind: 'scan' })
const review = Object.freeze({ runId, step: 2, kind: 'review' })
const checkpoint = Object.freeze({ runId, step: 3, kind: 'checkpoint' })
const report = Object.freeze({ runId, step: 4, kind: 'report' })
const cycle = Object.freeze([scan, review, checkpoint, report])

function expectRefused(...args: unknown[]) {
  assert.equal(Reflect.apply(syntheticLogFixture, undefined, args), null)
}

it('projects all four fictional events in canonical field order from frozen or parsed data', () => {
  for (const event of cycle) {
    const reordered = { kind: event.kind, step: event.step, runId }
    for (const input of [Object.freeze([event]), JSON.parse(JSON.stringify([reordered]))]) {
      const result = syntheticLogFixture(input)
      assert.deepEqual(result, [event])
      assert.equal(JSON.stringify(result), JSON.stringify([event]))
    }
  }
})

it('drops unknown, hidden, symbol and nested fields rather than retaining or formatting them', () => {
  const row = {
    ...review, message: 'fictional note'.repeat(1000), detail: { ...report },
    ['__proto__']: scan, [Symbol()]: checkpoint,
  }
  Object.defineProperty(row, 'hidden', { value: 'fictional note' })
  const result = syntheticLogFixture([row])
  assert.ok(result && result[0])
  assert.deepEqual(Reflect.ownKeys(result[0]), ['runId', 'step', 'kind'])
  assert.deepEqual(result, [review])
})

it('rotates the oldest row first at every boundary through the maximum batch', () => {
  const batch = [...cycle, ...cycle, ...cycle, ...cycle]
  for (let size = 0; size <= 16; size++) {
    const prefix = batch.slice(0, size)
    const result = syntheticLogFixture(prefix)
    assert.deepEqual(result, prefix.slice(-3))
    assert.ok(Object.isFrozen(result))
  }
  expectRefused([...batch, scan])
  expectRefused(new Array(1_000_000))
})

it('bounds compact JSON even with repeated copies of the longest event', () => {
  for (const event of cycle) {
    assert.ok(Buffer.byteLength(JSON.stringify(event)) <= 57)
  }
  const result = syntheticLogFixture(Array(16).fill(checkpoint))
  assert.deepEqual(result, [checkpoint, checkpoint, checkpoint])
  assert.equal(Buffer.byteLength(JSON.stringify(result)), 175)
})

it('preserves arrival order and duplicates without sorting or carrying state between calls', () => {
  const batch = Object.freeze([review, report, scan, report, review])
  for (let read = 0; read < 3; read++) {
    assert.deepEqual(syntheticLogFixture(batch), [scan, report, review])
    assert.deepEqual(syntheticLogFixture([report, report]), [report, report])
    assert.deepEqual(syntheticLogFixture([]), [])
  }
})

it('freezes only the projected rows and array, with no caller references', () => {
  const mutable = { ...scan }
  const input = [mutable]
  const result = syntheticLogFixture(input)
  assert.ok(result && result[0])
  assert.notEqual(result, input)
  assert.notEqual(result[0], mutable)
  assert.ok(Object.isFrozen(result) && Object.isFrozen(result[0]))
  assert.equal(Reflect.set(result, '0', report), false)
  assert.equal(Reflect.set(result[0], 'step', 4), false)
  assert.deepEqual(input, [scan])
  assert.ok(Reflect.set(mutable, 'step', 4))
  expectRefused(input)
  input.pop()
  assert.deepEqual(result, [scan])
})

it('refuses mismatched steps and kinds, even in a prefix that would rotate out', () => {
  for (const row of cycle) {
    for (const other of cycle) {
      if (row !== other) expectRefused([{ ...row, step: other.step }, ...cycle])
    }
    expectRefused([scan, { ...row, runId: 'synthetic-run-02' }, review])
    expectRefused([...cycle, { ...row, kind: `${row.kind} ` }])
  }
})

it('requires one ordinary array with visible own data slots and plain rows', () => {
  expectRefused()
  expectRefused(cycle, 3)
  for (const invalid of [null, undefined, false, 'scan', { 0: scan, length: 1 }, Object.create(cycle),
    new Array(1), Object.defineProperty([...cycle], 1, { enumerable: false })]) {
    expectRefused(invalid)
  }
  for (const invalid of [null, undefined, false, 'scan', [], Object.create(scan), Object.assign(new Date(0), scan)]) {
    expectRefused([invalid])
  }
})

it('refuses missing, hidden and mistyped allowlisted fields without conversion', () => {
  for (const [key, value] of Object.entries(scan)) {
    const partial = { ...scan }
    Reflect.deleteProperty(partial, key)
    expectRefused([partial])
    expectRefused([Object.defineProperty({ ...scan }, key, { enumerable: false })])
    for (const invalid of [undefined, null, false, NaN, Infinity, -1, 0, 1.5, '1', 1n, Symbol(), Object(value), [value]]) {
      expectRefused([{ ...scan, [key]: invalid }])
    }
  }
})

it('never calls input accessors, proxy traps, iterators, serialization or coercion hooks', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = { toJSON: trap, toString: trap, valueOf: trap, [Symbol.toPrimitive]: trap }
  const traps = { get: trap, getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(cycle, traps)
  revoked.revoke()
  expectRefused(revoked.proxy)
  expectRefused(new Proxy(cycle, traps))
  expectRefused([new Proxy(scan, traps)])
  expectRefused(Object.defineProperty([...cycle], 0, { get: trap }))
  for (const key of Object.keys(scan)) {
    expectRefused([Object.defineProperty({ ...scan }, key, { get: trap })])
    expectRefused([{ ...scan, [key]: hooks }])
    expectRefused([{ ...scan, [key]: trap }])
  }
  const row = Object.defineProperty({ ...scan, ...hooks }, 'extra', { enumerable: true, get: trap })
  const batch = Object.assign([row], { [Symbol.iterator]: trap, toJSON: trap })
  assert.deepEqual(syntheticLogFixture(batch), [scan])
  assert.equal(calls, 0)
})
