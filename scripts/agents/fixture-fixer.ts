import { readFixture, type FixtureReader } from './fixture-host'

const run = {
  runId: 'fixture-run-01', base: '1111111111111111111111111111111111111111', policyVersion: 'fixture-policy-1',
} as const
const match = { package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01' } as const
const scope = { scope: 'dependencies-only', evidenceRefs: Object.freeze(['workflow-01'] as const) } as const
const request = Object.freeze({
  tool: 'request_no_effect_broker_fixture',
  input: Object.freeze({ ...run, ...match, ...scope, maxFixes: 1 }),
} as const) satisfies Parameters<FixtureReader>[0]

// Only the trusted fixture harness selects a snapshot. These are identities,
// not caller-supplied flags, a mutable ledger or a reservation across calls.
export const fixtureFixerStates = Object.freeze({
  unrecorded: Object.freeze({ ...run, recorded: false } as const),
  recorded: Object.freeze({ ...run, recorded: true } as const),
})

// Pin both complete reader results and one receipt for the exact granted input.
// Serialize only private data; never parse, coerce or traverse a caller's row.
const matchRow = JSON.stringify({
  role: 'advisory-watcher', ...run, outcome: 'matched', blocker: null,
  evidenceRefs: ['lockfile-01', match.advisoryRef], ...match,
})
const scopeRow = JSON.stringify({
  role: 'workflow-auditor', ...run, outcome: 'scoped', blocker: null, evidenceRefs: scope.evidenceRefs, scope: scope.scope,
})
const receiptRef = 'receipt-01'
const proposal = { patchRef: 'proposal-01', head: '2222222222222222222222222222222222222222' } as const
const receiptRow = JSON.stringify({ ...request.input, receiptRef, ...proposal })

function exactRow(value: unknown, pin: string): boolean {
  return typeof value === 'string' && value.length === pin.length && value === pin
}

const stopped = Object.freeze({ outcome: 'stopped', blocker: 'unverified-fixture' } as const)
const candidate = Object.freeze({
  role: 'fixer', ...run, outcome: 'proposed', blocker: null, evidenceRefs: Object.freeze([receiptRef] as const), ...proposal,
} as const)
export type FixerReceiptResult = typeof candidate | typeof stopped

export function requestNoEffectBrokerFixture(
  host: unknown, state: unknown, matched: unknown, scoped: unknown, receipt: unknown,
): FixerReceiptResult {
  if (arguments.length !== 5 || state !== fixtureFixerStates.unrecorded) return stopped
  const result = readFixture(host, request, () =>
    exactRow(matched, matchRow) && exactRow(scoped, scopeRow) && exactRow(receipt, receiptRow))
  return result === 'present' ? candidate : stopped
}
