import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticUsageReading } from './usage-reading'

const nowMs = 90_000
const reading = {
  runId: 'synthetic-run-01',
  windowId: 'synthetic-window-01',
  windowStartMs: 60_000,
  windowEndMs: 120_000,
  observedAtMs: 89_000,
  usedPercent: 10,
  unit: 'percent-used',
}
const belowBoth = { refuseStart: false, requestStopIfRunning: false }
const refuseOnly = { refuseStart: true, requestStopIfRunning: false }
const failClosed = { refuseStart: true, requestStopIfRunning: true }

it.each([
  [10, belowBoth],
  [50, refuseOnly],
  [80, failClosed],
  [NaN, failClosed],
  [-1, failClosed],
] as const)('returns only the frozen policy flags for %s%% used', (usedPercent, expected) => {
  const result = syntheticUsageReading([{ ...reading, usedPercent }], nowMs, true)
  assert.deepEqual(result, expected)
  assert.ok(Object.isFrozen(result))
})

it.each([
  [90_001, failClosed],
  [90_000, belowBoth],
  [89_999, belowBoth],
  [85_001, belowBoth],
  [85_000, belowBoth],
  [84_999, failClosed],
] as const)('requires age in [0, 5000] ms at clock 90000 (observed at %s)', (observedAtMs, expected) => {
  assert.deepEqual(syntheticUsageReading([{ ...reading, observedAtMs }], nowMs, true), expected)
})

it('requires both times inside the same half-open window even when the sample is fresh', () => {
  for (const [observedAtMs, clock, expected] of [
    [59_999, 60_000, failClosed],
    [60_000, 60_000, belowBoth],
    [119_999, 119_999, belowBoth],
    [119_999, 120_000, failClosed],
    [120_000, 120_000, failClosed],
  ] as const) {
    assert.deepEqual(syntheticUsageReading([{ ...reading, observedAtMs }], clock, true), expected)
  }
})

it('requires exact run, window and interval matches, not just overlapping times', () => {
  for (const mismatch of [
    { runId: 'synthetic-run-02' }, { runId: 'synthetic-run-01 ' }, { runId: '' },
    { windowId: 'synthetic-window-02' }, { windowId: 'Synthetic-window-01' }, { windowId: '' },
    { windowStartMs: 59_999 }, { windowEndMs: 120_001 },
    { windowStartMs: 120_000, windowEndMs: 60_000 },
  ]) {
    assert.deepEqual(syntheticUsageReading([{ ...reading, ...mismatch }], nowMs, true), failClosed)
  }
})

it('rejects missing and invalid identities, observation times and clocks without coercion', () => {
  for (const field of ['runId', 'windowId', 'windowStartMs', 'windowEndMs', 'observedAtMs'] as const) {
    const incomplete: Partial<typeof reading> = { ...reading }
    delete incomplete[field]
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[incomplete], nowMs, true]), failClosed)
  }
  for (const invalid of [
    { runId: null }, { windowId: [reading.windowId] },
    { windowStartMs: '60000' }, { windowEndMs: '120000' },
  ]) {
    const sample = { ...reading, ...invalid }
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[sample], nowMs, true]), failClosed)
  }
  for (const time of [undefined, null, '90000', NaN, Infinity, -Infinity, -1, 89_999.5, 2 ** 53]) {
    const sample = { ...reading, observedAtMs: time }
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[sample], nowMs, true]), failClosed)
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[reading], time, true]), failClosed)
  }
})

it('never selects among absent, duplicate or conflicting samples', () => {
  for (const readings of [
    [], [reading, reading],
    [reading, { ...reading, usedPercent: 80 }],
    [{ ...reading, runId: 'other' }, reading],
  ]) {
    assert.deepEqual(syntheticUsageReading(readings, nowMs, true), failClosed)
  }
  for (const args of [
    [], [undefined, nowMs, true], [[null], nowMs, true],
    [[reading], nowMs], [[reading], nowMs, 'true'], [[reading], nowMs, true, reading],
  ]) {
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, args), failClosed)
  }
})

it('keeps the clock, freshness limit and verification separate from the sample', () => {
  const selfAsserted = { ...reading, verified: true, nowMs: 89_000, maxAgeMs: 60_000 }
  assert.deepEqual(syntheticUsageReading([selfAsserted], nowMs, false), failClosed)
  assert.deepEqual(syntheticUsageReading([selfAsserted], 94_001, true), failClosed)
})

it('requires the R01 consumption unit', () => {
  assert.deepEqual(syntheticUsageReading([{ ...reading, unit: 'percent-remaining' }], nowMs, true), failClosed)
})

it('accepts ordinary JSON data and frozen fixtures', () => {
  const parsed = JSON.parse(JSON.stringify([reading]))
  assert.deepEqual(syntheticUsageReading(parsed, nowMs, true), belowBoth)
  const frozen = Object.freeze([Object.freeze({ ...reading, usedPercent: 50 })])
  assert.deepEqual(syntheticUsageReading(frozen, nowMs, true), refuseOnly)
})

it.each([
  ['usedPercent', false, {}],
  ['unit', false, {}],
  ['runId', false, {}],
  ['usedPercent', true, { observedAtMs: 84_999 }],
  ['unit', true, { observedAtMs: 84_999 }],
  ['usedPercent', true, { windowId: 'synthetic-window-02' }],
  ['unit', true, { windowId: 'synthetic-window-02' }],
  ...Object.keys(reading).map(field => [field, true, {}] as const),
] as const)('rejects a %s getter without calling it (verified=%s, overrides=%j)', (field, verified, overrides) => {
  let calls = 0
  const sample = Object.defineProperty({ ...reading, ...overrides }, field, {
    enumerable: true,
    get(): never { calls++; throw new Error('unexpected sample getter') },
  })
  const result = syntheticUsageReading([sample], nowMs, verified)
  assert.equal(calls, 0)
  assert.deepEqual(result, failClosed)
  assert.ok(Object.isFrozen(result))
})

it('never invokes an index getter, even if it would supply a matching sample', () => {
  let calls = 0
  const samples = Object.defineProperty([reading], '0', {
    get() { calls++; return reading },
  })
  for (const args of [
    [samples, nowMs, true], [samples, nowMs, false], [samples, nowMs, 'true'],
    [samples, NaN, true], [samples, 120_000, true], [samples, nowMs, true, 0],
  ]) {
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, args), failClosed)
    assert.equal(calls, 0)
  }
})

it('requires a single own slot and an ordinary record with exactly the visible fixture fields', () => {
  let calls = 0
  const extra = { get extra() { calls++; return 0 } }
  for (const samples of [
    new Array(1), [Object.create(reading)], [Object.assign(new Date(0), reading)],
    [Object.defineProperty({ ...reading }, 'unit', { enumerable: false })],
    [{ ...reading, [Symbol()]: true }], [{ ...reading, verified: true }],
    [Object.assign(extra, reading)], Object.defineProperty([reading], 'extra', { get() { calls++; return 0 } }),
  ]) {
    assert.deepEqual(syntheticUsageReading(samples, nowMs, true), failClosed)
    assert.equal(calls, 0)
  }
})

it('does not coerce values or invoke caller hooks during validation', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const coercible = { valueOf: trap, toString: trap, [Symbol.toPrimitive]: trap }
  for (const value of [trap, coercible, Object(true), 1n, Symbol()]) {
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[reading], nowMs, value]), failClosed)
    assert.deepEqual(Reflect.apply(syntheticUsageReading, undefined, [[reading], value, true]), failClosed)
    for (const key of Object.keys(reading)) {
      const sample = { ...reading, [key]: value }
      assert.deepEqual(syntheticUsageReading([sample], nowMs, true), failClosed)
    }
  }
  const traps = { get: trap, ownKeys: trap, getPrototypeOf: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable([reading], traps)
  revoked.revoke()
  for (const samples of [new Proxy([reading], traps), [new Proxy(reading, traps)], revoked.proxy]) {
    assert.deepEqual(syntheticUsageReading(samples, nowMs, true), failClosed)
  }
  assert.equal(calls, 0)
})
