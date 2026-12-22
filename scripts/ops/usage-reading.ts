import { types } from 'node:util'
import { syntheticUsagePolicy } from './usage-policy'

const refused = syntheticUsagePolicy(undefined, undefined, false)

// Fixed fixture expectations, never taken from the reading. Times are synthetic milliseconds.
const fixture = Object.freeze({
  runId: 'synthetic-run-01',
  windowId: 'synthetic-window-01',
  windowStartMs: 60_000,
  windowEndMs: 120_000,
  maxAgeMs: 5_000,
})

type UsageReading = Readonly<{
  runId: string
  windowId: string
  windowStartMs: number
  windowEndMs: number
  observedAtMs: number
  usedPercent: number
  unit: string
}>

// Missing, inherited, hidden and accessor properties supply no fixture data.
function ownData(target: object, key: '0' | keyof UsageReading): unknown {
  const field = Object.getOwnPropertyDescriptor(target, key)
  return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined
}

export function syntheticUsageReading(readings: readonly UsageReading[], nowMs: number, verified: boolean) {
  if (arguments.length !== 3 || verified !== true || !Number.isSafeInteger(nowMs)
    || nowMs < fixture.windowStartMs || nowMs >= fixture.windowEndMs) return refused

  // Local JSON-like fixtures only: index 0 and length, then exactly the seven reading fields.
  if (types.isProxy(readings) || !Array.isArray(readings) || Object.getPrototypeOf(readings) !== Array.prototype
    || readings.length !== 1 || Reflect.ownKeys(readings).length !== 2) return refused

  const reading = ownData(readings, '0')
  if (reading === null || typeof reading !== 'object' || types.isProxy(reading) || Array.isArray(reading)
    || Object.getPrototypeOf(reading) !== Object.prototype || Reflect.ownKeys(reading).length !== 7) return refused

  if (ownData(reading, 'runId') !== fixture.runId || ownData(reading, 'windowId') !== fixture.windowId
    || ownData(reading, 'windowStartMs') !== fixture.windowStartMs
    || ownData(reading, 'windowEndMs') !== fixture.windowEndMs) return refused

  const observedAtMs = ownData(reading, 'observedAtMs')
  if (typeof observedAtMs !== 'number' || !Number.isSafeInteger(observedAtMs)
    || observedAtMs < fixture.windowStartMs || observedAtMs > nowMs
    || nowMs - observedAtMs > fixture.maxAgeMs) return refused

  const unit = ownData(reading, 'unit')
  const usedPercent = ownData(reading, 'usedPercent')
  if (typeof unit !== 'string' || typeof usedPercent !== 'number') return refused
  return syntheticUsagePolicy(usedPercent, unit, true)
}
