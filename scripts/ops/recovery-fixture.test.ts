import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticRecoveryFixture } from './recovery-fixture'

const identity = {
  runId: 'synthetic-run-01',
  requestId: 'synthetic-request-01',
  checkpointId: 'synthetic-checkpoint-01',
}
const request = Object.freeze({ kind: 'request', ...identity })
const receipt = Object.freeze({ kind: 'receipt', ...identity, receiptId: 'synthetic-receipt-01', status: 'confirmed' })
const ledger = Object.freeze([request, receipt])

function expectUnknown(...args: unknown[]) {
  const result = Reflect.apply(syntheticRecoveryFixture, undefined, args)
  assert.deepEqual(result, { receiptState: 'unknown', blocked: true })
  assert.ok(Object.isFrozen(result))
}

it('reports an exact receipt from frozen or parsed fixture data without changing the ledger', () => {
  const parsed = JSON.parse(JSON.stringify(ledger))
  for (const snapshot of [ledger, parsed]) {
    const result = syntheticRecoveryFixture(snapshot)
    assert.deepEqual(result, { receiptState: 'confirmed', blocked: false })
    assert.ok(Object.isFrozen(result))
    assert.deepEqual(snapshot, ledger)
  }
})

it('keeps a request alone blocked, even after seeing a receipt in another snapshot', () => {
  const pending = Object.freeze([request])
  for (let read = 0; read < 2; read++) {
    const result = syntheticRecoveryFixture(pending)
    assert.deepEqual(result, { receiptState: 'requested', blocked: true })
    assert.ok(Object.isFrozen(result))
    assert.equal(syntheticRecoveryFixture(ledger).receiptState, 'confirmed')
  }
})

const failed = { ...receipt, status: 'failed' }
it.each([
  ['empty ledger', []],
  ['orphan receipt', [receipt]],
  ['reversed evidence', [receipt, request]],
  ['missing receipt slot value', [request, undefined]],
  ['ambiguous outcome', [request, { ...receipt, status: 'unknown' }]],
  ['negative outcome', [request, failed]],
  ['request claiming confirmation', [{ ...request, status: 'confirmed' }]],
  ['duplicate request', [request, { ...request }]],
  ['duplicate request before receipt', [request, request, receipt]],
  ['duplicate receipt', [request, receipt, { ...receipt }]],
  ['contradiction before confirmation', [request, failed, receipt]],
  ['contradiction after confirmation', [request, receipt, failed]],
] as const)('never selects a winner: %s', (_, snapshot) => {
  expectUnknown(snapshot)
})

it('pins both rows independently, not just to each other', () => {
  for (const key of Object.keys(identity)) {
    const otherRequest = { ...request, [key]: 'other' }
    const otherReceipt = { ...receipt, [key]: 'other' }
    expectUnknown([otherRequest])
    expectUnknown([otherRequest, receipt])
    expectUnknown([request, otherReceipt])
    expectUnknown([otherRequest, otherReceipt])
  }
  expectUnknown([request, { ...receipt, receiptId: 'synthetic-receipt-02' }])
  expectUnknown([request, { ...receipt, status: 'confirmed ' }])
})

it('requires one ordinary dense ledger with only its data slots', () => {
  expectUnknown()
  expectUnknown(ledger, undefined)
  const sparse = [request]
  sparse.length = 2
  for (const invalid of [undefined, null, false, 0, 'confirmed', { 0: request, length: 1 }, new Array(1),
    sparse, Object.create(ledger), Object.assign([...ledger], { extra: true }),
    Object.defineProperty([...ledger], '0', { enumerable: false })]) {
    expectUnknown(invalid)
  }
})

it('rejects malformed, inherited, hidden or extra row data in either position', () => {
  for (const [index, row] of ledger.entries()) {
    for (const invalid of [null, undefined, true, 'confirmed', [], Object.create(row),
      Object.assign(new Date(0), row), { ...row, extra: true }, { ...row, [Symbol()]: true },
      Object.defineProperty({ ...row }, 'kind', { enumerable: false })]) {
      expectUnknown(ledger.with(index, invalid))
    }
    for (const key of Object.keys(row)) {
      const partial = { ...row }
      Reflect.deleteProperty(partial, key)
      expectUnknown(ledger.with(index, partial))
    }
  }
})

it('does not invoke accessors, iterate caller data or coerce values', () => {
  let calls = 0
  function trap(): never { calls++; throw new Error('unexpected caller hook') }
  const hooks = { toString: trap, valueOf: trap, [Symbol.toPrimitive]: trap }
  const traps = { get: trap, getPrototypeOf: trap, ownKeys: trap, getOwnPropertyDescriptor: trap }
  const revoked = Proxy.revocable(ledger, traps)
  revoked.revoke()
  expectUnknown(revoked.proxy)
  expectUnknown(new Proxy(ledger, traps))
  expectUnknown(Object.assign([...ledger], { [Symbol.iterator]: trap }))
  for (const [index, row] of ledger.entries()) {
    expectUnknown(Object.defineProperty([...ledger], index, { get: trap }))
    expectUnknown(ledger.with(index, new Proxy(row, traps)))
    for (const [key, value] of Object.entries(row)) {
      expectUnknown(ledger.with(index, Object.defineProperty({ ...row }, key, { get: trap })))
      for (const invalid of [null, true, 1, Symbol(), Object(value), [value], hooks, trap]) {
        expectUnknown(ledger.with(index, { ...row, [key]: invalid }))
      }
    }
  }
  assert.equal(calls, 0)
})
