import { readFixture, type FixtureReader } from './fixture-host'

const run = {
  runId: 'fixture-run-01', base: '1111111111111111111111111111111111111111', policyVersion: 'fixture-policy-1',
} as const
const dependency = { package: 'fixture-library', version: '1.0.1' } as const
const lockfile = { ...run, lockfileRef: 'lockfile-01', ...dependency } as const
const advisory = { ...run, advisoryRef: 'advisory-01', ...dependency, range: '>=1.0.0 <1.0.2' } as const
const workflow = {
  ...run, workflowRef: 'workflow-01', dependencyChanges: 'in-scope', workflowChanges: 'out-of-scope',
} as const

// The host checks its existing role grants. Neither selector nor reader callback
// is supplied by the caller; the three rows above are the entire fixture set.
type Selector = Parameters<FixtureReader>[0]
const pairRequest = Object.freeze({
  tool: 'read_synthetic_advisory_pair',
  input: Object.freeze({ ...run, lockfileRef: lockfile.lockfileRef, advisoryRef: advisory.advisoryRef }),
} as const) satisfies Selector
const workflowRequest = Object.freeze({
  tool: 'read_synthetic_workflow_snapshot',
  input: Object.freeze({ ...run, workflowRef: workflow.workflowRef }),
} as const) satisfies Selector

// Serialize only our pins. One exact primitive string per row bounds the
// comparison and rejects duplicate keys without parsing or inspecting objects.
const lockfileRow = JSON.stringify(lockfile)
const advisoryRow = JSON.stringify(advisory)
const workflowRow = JSON.stringify(workflow)

function exactRow(value: unknown, pin: string): boolean {
  return typeof value === 'string' && value.length === pin.length && value === pin
}

// A reader stop is not a role report: no claim to have observed any evidence.
const stopped = Object.freeze({ outcome: 'stopped', blocker: 'unverified-fixture' } as const)
const matched = Object.freeze({
  role: 'advisory-watcher', ...run, outcome: 'matched', blocker: null,
  evidenceRefs: Object.freeze([lockfile.lockfileRef, advisory.advisoryRef] as const),
  package: advisory.package, range: advisory.range, advisoryRef: advisory.advisoryRef,
} as const)
const scoped = Object.freeze({
  role: 'workflow-auditor', ...run, outcome: 'scoped', blocker: null,
  evidenceRefs: Object.freeze([workflow.workflowRef] as const), scope: 'dependencies-only',
} as const)

export type AdvisoryRead = typeof matched | typeof stopped
export type WorkflowRead = typeof scoped | typeof stopped

export function readSyntheticAdvisoryPair(host: unknown, locked: unknown, notice: unknown): AdvisoryRead {
  if (arguments.length !== 3) return stopped
  const result = readFixture(host, pairRequest, () => exactRow(locked, lockfileRow) && exactRow(notice, advisoryRow))
  return result === 'present' ? matched : stopped
}

export function readSyntheticWorkflowSnapshot(host: unknown, snapshot: unknown): WorkflowRead {
  if (arguments.length !== 2) return stopped
  const result = readFixture(host, workflowRequest, () => exactRow(snapshot, workflowRow))
  return result === 'present' ? scoped : stopped
}
