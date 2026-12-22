import { types } from 'node:util'

const run = Object.freeze({
  runId: 'fixture-run-01', base: '1111111111111111111111111111111111111111', policyVersion: 'fixture-policy-1',
} as const)
const roles = ['advisory-watcher', 'workflow-auditor', 'fixer', 'gatekeeper', 'reporter'] as const
type Role = typeof roles[number]

// Synthetic host identities, separate from the request. A role string or a
// copy of a context is not an identity. This is a test fixture, not authentication.
export const fixtureHosts = Object.freeze(roles.map(role => Object.freeze({ role, ...run })))

function grant<const Tool extends string, const Fields extends object>(tool: Tool, fields: Fields) {
  return Object.freeze({ tool, input: Object.freeze({ ...run, ...fields }) })
}

// Independent of the portable specs. Even the fixer can only look up a fixture.
const grants = Object.freeze({
  'advisory-watcher': grant('read_synthetic_advisory_pair', {
    lockfileRef: 'lockfile-01', advisoryRef: 'advisory-01',
  }),
  'workflow-auditor': grant('read_synthetic_workflow_snapshot', { workflowRef: 'workflow-01' }),
  fixer: grant('request_no_effect_broker_fixture', {
    package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01',
    scope: 'dependencies-only', evidenceRefs: Object.freeze(['workflow-01'] as const), maxFixes: 1,
  }),
  gatekeeper: grant('read_synthetic_exact_head_gate', {
    head: '2222222222222222222222222222222222222222', analysisId: 'analysis-01', patchRef: 'proposal-01',
  }),
  reporter: grant('read_synthetic_ledger_receipts', { ledgerRef: 'ledger-01' }),
} satisfies Record<Role, ReturnType<typeof grant>>)

// Only the fixed pin determines recursion and which descriptors we inspect.
// Never coerce, invoke accessors, or follow an extra field on the candidate.
function matchesFrozen(value: unknown, pin: unknown): boolean {
  if (pin === null || typeof pin !== 'object') return value === pin
  if (value === null || typeof value !== 'object' || types.isProxy(value)
    || Object.getPrototypeOf(value) !== Object.getPrototypeOf(pin)
    || Array.isArray(value) !== Array.isArray(pin) || !Object.isFrozen(value)) return false

  const keys = Reflect.ownKeys(pin)
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key)
    const expected = Object.getOwnPropertyDescriptor(pin, key)!
    if (!field || !Object.hasOwn(field, 'value') || field.enumerable !== expected.enumerable
      || !matchesFrozen(field.value, expected.value)) return false
  }
  // Includes symbols, hidden properties and the exact array length.
  return Reflect.ownKeys(value).length === keys.length
}

export type FixtureReader = (fixture: (typeof grants)[Role]) => boolean

export function readFixture(host: unknown, request: unknown, read: FixtureReader): 'denied' | 'present' | 'missing' {
  const identity = fixtureHosts.find(context => context === host)
  if (!identity || arguments.length !== 3 || typeof read !== 'function') return 'denied'
  const fixture = grants[identity.role]
  if (!matchesFrozen(request, fixture)) return 'denied'

  // Only the trusted, deeply frozen selector reaches the in-memory reader.
  return read(fixture) === true ? 'present' : 'missing'
}
