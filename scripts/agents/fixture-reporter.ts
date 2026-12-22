import { readFixture, type FixtureReader } from './fixture-host'

const run = {
  runId: 'fixture-run-01', base: '1111111111111111111111111111111111111111', policyVersion: 'fixture-policy-1',
} as const
const ledgerRef = 'ledger-01' as const
const request = Object.freeze({
  tool: 'read_synthetic_ledger_receipts',
  input: Object.freeze({ ...run, ledgerRef }),
} as const) satisfies Parameters<FixtureReader>[0]

// Pin the exact R07 gate failure and one synthetic ledger row for the fixed
// reporter grant. The timestamp is a fixture pin, not a clock or policy check.
const gateOutcome = Object.freeze({
  role: 'gatekeeper', ...run, outcome: 'failed', blocker: 'check-failed',
  evidenceRefs: Object.freeze(['check-01'] as const),
  head: '2222222222222222222222222222222222222222', analysisId: 'analysis-01',
  checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed',
} as const)
const gateRow = JSON.stringify(gateOutcome)
const ledgerRow = JSON.stringify({
  ...run, ledgerRef, done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'],
})

function exactRow(value: unknown, pin: string): boolean {
  return typeof value === 'string' && value.length === pin.length && value === pin
}

const stopped = Object.freeze({ outcome: 'stopped', blocker: 'unverified-fixture' } as const)
const preview = Object.freeze({
  role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
  evidenceRefs: Object.freeze(['receipt-01', 'check-01', 'pending-01'] as const),
  done: Object.freeze(['receipt-01'] as const),
  failed: Object.freeze(['check-01'] as const),
  needsYou: Object.freeze(['pending-01'] as const),
} as const)
export type ReporterRead = typeof preview | typeof stopped

export function readSyntheticLedgerReceipts(
  host: unknown, gate: unknown, ledger: unknown,
): ReporterRead {
  if (arguments.length !== 3) return stopped
  const result = readFixture(host, request, () => exactRow(gate, gateRow) && exactRow(ledger, ledgerRow))
  return result === 'present' ? preview : stopped
}
