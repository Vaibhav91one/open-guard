import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticBudgetPolicy } from './budget-policy'

const startMs = 1_800_000_000_000
const clear = { invalidReading: false, timeBlocked: false, costBlocked: false, fixBlocked: false }
const failClosed = { invalidReading: true, timeBlocked: true, costBlocked: true, fixBlocked: true }

it.each([
  [0, 0, 0, clear],
  [1_234_567, 125, 0, clear],
  [23_399_999, 299, 0, clear],
  [23_400_000, 299, 0, { ...clear, timeBlocked: true }],
  [23_400_001, 0, 0, { ...clear, timeBlocked: true }],
  [23_399_999, 300, 0, { ...clear, costBlocked: true }],
  [0, 301, 0, { ...clear, costBlocked: true }],
  [23_399_999, 299, 1, { ...clear, fixBlocked: true }],
  [0, 0, 2, { ...clear, fixBlocked: true }],
  [23_400_000, 300, 0, { ...clear, timeBlocked: true, costBlocked: true }],
  [23_400_000, 0, 1, { ...clear, timeBlocked: true, fixBlocked: true }],
  [0, 300, 1, { ...clear, costBlocked: true, fixBlocked: true }],
  [23_400_000, 300, 1, { ...failClosed, invalidReading: false }],
] as const)('compares %i elapsed ms, %i total USD cents and %i claims independently', (elapsed, cents, fixes, expected) => {
  const result = syntheticBudgetPolicy(startMs, startMs + elapsed, 'ms', cents, 'total-usd-cents', fixes)
  assert.deepEqual(result, expected)
  assert.ok(Object.isFrozen(result))
})

it('keeps exact boundaries at the last safe clock tick without adding a deadline', () => {
  const last = Number.MAX_SAFE_INTEGER
  assert.deepEqual(syntheticBudgetPolicy(last - 23_399_999, last, 'ms', 0, 'total-usd-cents', 0), clear)
  assert.deepEqual(syntheticBudgetPolicy(last - 23_400_000, last, 'ms', 0, 'total-usd-cents', 0),
    { ...clear, timeBlocked: true })
  assert.deepEqual(syntheticBudgetPolicy(last, last, 'ms', last, 'total-usd-cents', last),
    { ...clear, costBlocked: true, fixBlocked: true })
})

const sample: readonly unknown[] = [0, 2_000, 'ms', 125, 'total-usd-cents', 0]

function expectInvalid(args: readonly unknown[]) {
  const result = Reflect.apply(syntheticBudgetPolicy, undefined, args)
  assert.deepEqual(result, failClosed)
  assert.ok(Object.isFrozen(result))
}

it('rejects a reversed clock, missing or extra readings and ambiguous units', () => {
  expectInvalid([1_000, 999, 'ms', 0, 'total-usd-cents', 0])
  for (let length = 0; length < sample.length; length++) expectInvalid(sample.slice(0, length))
  expectInvalid([...sample, undefined])
  expectInvalid([...sample, 1])
  for (const unit of ['s', 'minutes', 'ms ', 'total-usd-cents', Object('ms')]) {
    expectInvalid(sample.with(2, unit))
  }
  for (const unit of ['ms', 'usd', 'remaining-usd-cents', 'total-usd-cents ', Object('total-usd-cents')]) {
    expectInvalid(sample.with(4, unit))
  }
})

it('rejects nonfinite, negative, fractional and unsafe integers in each count', () => {
  for (const value of [NaN, Infinity, -Infinity, -1, -Number.MIN_VALUE, 0.5, Number.MAX_SAFE_INTEGER + 1, Number.MAX_VALUE]) {
    for (const index of [0, 1, 3, 5]) expectInvalid(sample.with(index, value))
  }
})

it('rejects wrong types without coercion, property access or calls in any position', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = { get nowMs() { return trap() }, valueOf: trap, toString: trap, [Symbol.toPrimitive]: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  const inputs = [undefined, null, false, true, '', '0', 0n, Symbol(), Object(0), [0], hooks, trap,
    new Proxy(hooks, { get: trap, ownKeys: trap, getPrototypeOf: trap }), revoked.proxy]
  for (const value of inputs) {
    for (const index of sample.keys()) expectInvalid(sample.with(index, value))
  }
  assert.equal(calls, 0)
})
