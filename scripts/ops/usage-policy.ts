const refuseStartAtPercent = 50
const requestStopAtPercent = 80

// Consumed percentage (0..100), not a fraction or remaining capacity.
// Verification is a separate synthetic fixture fact, not a claim read from the sample.
export function syntheticUsagePolicy(usedPercent: unknown, unit: unknown, verified: unknown) {
  const valid = arguments.length === 3 && verified === true && unit === 'percent-used'
    && typeof usedPercent === 'number' && Number.isFinite(usedPercent)
    && usedPercent >= 0 && usedPercent <= 100

  return Object.freeze({
    refuseStart: !valid || usedPercent >= refuseStartAtPercent,
    requestStopIfRunning: !valid || usedPercent >= requestStopAtPercent,
  })
}
