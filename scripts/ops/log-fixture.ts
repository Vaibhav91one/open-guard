import { types } from 'node:util'

const maxInputRows = 16
const capacity = 3
const runId = 'synthetic-run-01'

// Only these local rows can be retained. At most 57 ASCII bytes each in
// compact JSON, so the three-row array including punctuation fits in 175 bytes.
const events = [
  Object.freeze({ runId, step: 1, kind: 'scan' }),
  Object.freeze({ runId, step: 2, kind: 'review' }),
  Object.freeze({ runId, step: 3, kind: 'checkpoint' }),
  Object.freeze({ runId, step: 4, kind: 'report' }),
] as const

type LogRow = typeof events[number]

function ownData(target: object, key: PropertyKey): unknown {
  const field = Object.getOwnPropertyDescriptor(target, key)
  return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined
}

function project(row: unknown) {
  if (row === null || typeof row !== 'object' || types.isProxy(row) || Array.isArray(row)
    || Object.getPrototypeOf(row) !== Object.prototype || ownData(row, 'runId') !== runId) return

  // Never enumerate, copy or serialize caller fields, even on a match.
  const step = ownData(row, 'step')
  const kind = ownData(row, 'kind')
  return events.find(event => event.step === step && event.kind === kind)
}

export function syntheticLogFixture(snapshot: readonly unknown[]): readonly LogRow[] | null {
  if (arguments.length !== 1 || types.isProxy(snapshot) || !Array.isArray(snapshot)
    || Object.getPrototypeOf(snapshot) !== Array.prototype || snapshot.length > maxInputRows) return null

  const rows: LogRow[] = []
  for (let index = 0; index < snapshot.length; index++) {
    const row = project(ownData(snapshot, index))
    if (!row) return null
    if (rows.length === capacity) rows.shift()
    rows.push(row)
  }
  return Object.freeze(rows)
}
