import { types } from 'node:util'

const checkpoint = {
  version: 1,
  runId: 'synthetic-run-01',
  checkpointId: 'synthetic-checkpoint-01',
}
const observations = [
  { ...checkpoint, observationId: 'synthetic-observation-01', kind: 'stage', value: 'review' },
  { ...checkpoint, observationId: 'synthetic-observation-02', kind: 'cursor', value: 7 },
] as const

// There is only one exact snapshot. Format the local template, never caller objects.
const exact = Object.freeze({ blocked: false, formatted: JSON.stringify(observations) })
const blocked = Object.freeze({ blocked: true, formatted: null })

function ownData(target: object, key: PropertyKey): unknown {
  const field = Object.getOwnPropertyDescriptor(target, key)
  return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined
}

function matches(row: unknown, expected: typeof observations[number]) {
  if (row === null || typeof row !== 'object' || types.isProxy(row) || Array.isArray(row)
    || Object.getPrototypeOf(row) !== Object.prototype) return false

  const fields = Object.entries(expected)
  return Reflect.ownKeys(row).length === fields.length
    && fields.every(([key, value]) => ownData(row, key) === value)
}

// Compare the entire ordered checkpoint, without selecting or merging observations.
export function syntheticCheckpointFixture(snapshot: readonly unknown[]) {
  if (arguments.length !== 1 || types.isProxy(snapshot) || !Array.isArray(snapshot)
    || Object.getPrototypeOf(snapshot) !== Array.prototype || snapshot.length !== observations.length
    || Reflect.ownKeys(snapshot).length !== observations.length + 1) return blocked

  return observations.every((expected, index) => matches(ownData(snapshot, index), expected))
    ? exact : blocked
}
