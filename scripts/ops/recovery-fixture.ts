import { types } from 'node:util'

const identity = {
  runId: 'synthetic-run-01',
  requestId: 'synthetic-request-01',
  checkpointId: 'synthetic-checkpoint-01',
}
const request = { ...identity, kind: 'request' }
const receipt = { ...identity, kind: 'receipt', receiptId: 'synthetic-receipt-01', status: 'confirmed' }

const unknownReport = Object.freeze({ receiptState: 'unknown', blocked: true })
const requested = Object.freeze({ receiptState: 'requested', blocked: true })
const confirmed = Object.freeze({ receiptState: 'confirmed', blocked: false })

// Only visible own data slots count, never inherited values or getters.
function ownData(target: object, key: string): unknown {
  const field = Object.getOwnPropertyDescriptor(target, key)
  return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined
}

function matches(row: unknown, expected: Readonly<Record<string, string>>) {
  if (row === null || typeof row !== 'object' || types.isProxy(row) || Array.isArray(row)
    || Object.getPrototypeOf(row) !== Object.prototype) return false

  const fields = Object.entries(expected)
  return Reflect.ownKeys(row).length === fields.length
    && fields.every(([key, value]) => ownData(row, key) === value)
}

// One ordered local fixture, not a search for a matching pair in a longer ledger.
// The report describes receipt evidence only; it never authorizes work.
export function syntheticRecoveryFixture(snapshot: readonly unknown[]) {
  if (arguments.length !== 1 || types.isProxy(snapshot) || !Array.isArray(snapshot)
    || Object.getPrototypeOf(snapshot) !== Array.prototype
    || (snapshot.length !== 1 && snapshot.length !== 2)
    || Reflect.ownKeys(snapshot).length !== snapshot.length + 1
    || !matches(ownData(snapshot, '0'), request)) return unknownReport

  if (snapshot.length === 1) return requested
  return matches(ownData(snapshot, '1'), receipt) ? confirmed : unknownReport
}
