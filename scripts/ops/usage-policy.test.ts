import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticUsagePolicy } from './usage-policy'

const unit = 'percent-used'
const belowBoth = { refuseStart: false, requestStopIfRunning: false }
const refuseOnly = { refuseStart: true, requestStopIfRunning: false }
const failClosed = { refuseStart: true, requestStopIfRunning: true }

it.each([
  [0, belowBoth],
  [0.8, belowBoth],
  [49.99999999999999, belowBoth],
  [50, refuseOnly],
  [50.00000000000001, refuseOnly],
  [79.99999999999999, refuseOnly],
  [80, failClosed],
  [80.00000000000001, failClosed],
  [100, failClosed],
] as const)('compares verified %s%% used without rounding, independently for start and running', (used, expected) => {
  const result = syntheticUsagePolicy(used, unit, true)
  assert.deepEqual(result, expected)
  assert.ok(Object.isFrozen(result))
})

it('fails closed on nonfinite and out-of-range percentages rather than clamping them', () => {
  for (const used of [NaN, Infinity, -Infinity, -Number.MIN_VALUE, -1, 100.00000000000001, Number.MAX_VALUE]) {
    assert.deepEqual(syntheticUsagePolicy(used, unit, true), failClosed)
  }
})

it('requires explicit consumed percent units and a separately verified reading', () => {
  for (const wrongUnit of [undefined, null, '', 'fraction', 'percent-remaining', 'percent-used ', Object(unit)]) {
    assert.deepEqual(syntheticUsagePolicy(0.8, wrongUnit, true), failClosed)
  }
  for (const unverified of [undefined, null, false, 0, 1, 'true', Object(true), { verified: true }]) {
    for (const used of [0, 50, 79.99]) {
      assert.deepEqual(syntheticUsagePolicy(used, unit, unverified), failClosed)
    }
  }
})

it('rejects missing, extra, coercible and self-asserted evidence', () => {
  for (const args of [[], [0], [0, unit], [0, unit, true, undefined], [0, unit, true, 90]]) {
    assert.deepEqual(Reflect.apply(syntheticUsagePolicy, undefined, args), failClosed)
  }
  for (const used of [undefined, null, false, '', '0', 0n, Symbol(), Object(0), [0], { usedPercent: 0, unit, verified: true }]) {
    assert.deepEqual(syntheticUsagePolicy(used, unit, true), failClosed)
  }
})

it('does not read, coerce or call untrusted inputs', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = { get verified() { return trap() }, valueOf: trap, toString: trap, [Symbol.toPrimitive]: trap }
  const revoked = Proxy.revocable(hooks, {})
  revoked.revoke()
  for (const input of [hooks, trap, new Proxy(hooks, { get: trap, ownKeys: trap, getPrototypeOf: trap }), revoked.proxy]) {
    assert.deepEqual(syntheticUsagePolicy(input, unit, true), failClosed)
    assert.deepEqual(syntheticUsagePolicy(0, input, true), failClosed)
    assert.deepEqual(syntheticUsagePolicy(0, unit, input), failClosed)
  }
  assert.equal(calls, 0)
})
