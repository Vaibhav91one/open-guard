import { readFixture, type FixtureReader } from './fixture-host'

const run = {
  runId: 'fixture-run-01', base: '1111111111111111111111111111111111111111', policyVersion: 'fixture-policy-1',
} as const
const proposal = { patchRef: 'proposal-01', head: '2222222222222222222222222222222222222222' } as const
const check = { head: proposal.head, analysisId: 'analysis-01' } as const
const request = Object.freeze({
  tool: 'read_synthetic_exact_head_gate',
  input: Object.freeze({ ...run, ...check, patchRef: proposal.patchRef }),
} as const) satisfies Parameters<FixtureReader>[0]

// Pin the complete fixer result and one observation for the fixed grant.
// The timestamp is part of the row, not a clock or a freshness policy.
const proposalRow = JSON.stringify({
  role: 'fixer', ...run, outcome: 'proposed', blocker: null, evidenceRefs: ['receipt-01'], ...proposal,
})
const checkRef = 'check-01'
const observation = { checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed' } as const
const checkRow = JSON.stringify({ ...request.input, checkRef, ...observation })

function exactRow(value: unknown, pin: string): boolean {
  return typeof value === 'string' && value.length === pin.length && value === pin
}

const stopped = Object.freeze({ outcome: 'stopped', blocker: 'unverified-fixture' } as const)
const failed = Object.freeze({
  role: 'gatekeeper', ...run, outcome: 'failed', blocker: 'check-failed',
  evidenceRefs: Object.freeze([checkRef] as const), ...check, ...observation,
} as const)
export type GateRead = typeof failed | typeof stopped

export function readSyntheticExactHeadGate(host: unknown, proposed: unknown, checked: unknown): GateRead {
  if (arguments.length !== 3) return stopped
  const result = readFixture(host, request, () => exactRow(proposed, proposalRow) && exactRow(checked, checkRow))
  return result === 'present' ? failed : stopped
}
