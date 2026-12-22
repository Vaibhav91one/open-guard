const durationLimitMs = 390 * 60_000
const totalLimitCents = 300
const fixLimit = 1

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

// One synthetic clock and cumulative run totals, including outstanding claims.
// An invalid snapshot blocks every dimension; clear flags never authorize work.
export function syntheticBudgetPolicy(
  startedAtMs: unknown, nowMs: unknown, timeUnit: unknown,
  totalCostCents: unknown, costUnit: unknown, fixesClaimed: unknown,
) {
  const valid = arguments.length === 6 && timeUnit === 'ms' && costUnit === 'total-usd-cents'
    && isCount(startedAtMs) && isCount(nowMs) && nowMs >= startedAtMs
    && isCount(totalCostCents) && isCount(fixesClaimed)

  // Ordered nonnegative safe integers have an exact difference even when
  // adding the duration to the clock origin would overflow the safe range.
  return Object.freeze({
    invalidReading: !valid,
    timeBlocked: !valid || nowMs - startedAtMs >= durationLimitMs,
    costBlocked: !valid || totalCostCents >= totalLimitCents,
    fixBlocked: !valid || fixesClaimed >= fixLimit,
  })
}
