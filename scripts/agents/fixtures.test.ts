import { expect, it } from 'vitest'
import { acceptsHandoff, acceptsOutput, acceptsRequest, acceptsSpec } from './contract'

const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const match = { package: 'fixture-library', range: '>=1.0.0 <1.0.2', advisoryRef: 'advisory-01' }
const scope = { scope: 'dependencies-only', evidenceRefs: ['workflow-01'] }
const head = '2'.repeat(40)
const analysisId = 'analysis-01'
const fixtures = [
  {
    role: 'advisory-watcher', tool: 'read_synthetic_advisory_pair',
    input: { lockfileRef: 'lockfile-01', advisoryRef: 'advisory-01' },
    output: { ...match, outcome: 'matched', evidenceRefs: ['lockfile-01', 'advisory-01'], blocker: null },
  },
  {
    role: 'workflow-auditor', tool: 'read_synthetic_workflow_snapshot', input: { workflowRef: 'workflow-01' },
    output: { ...scope, outcome: 'scoped', blocker: null },
  },
  {
    role: 'fixer', tool: 'request_no_effect_broker_fixture', input: { ...match, ...scope, maxFixes: 1 },
    output: { patchRef: 'proposal-01', head, outcome: 'proposed', evidenceRefs: ['receipt-01'], blocker: null },
  },
  {
    role: 'gatekeeper', tool: 'read_synthetic_exact_head_gate', input: { head, analysisId, patchRef: 'proposal-01' },
    output: { head, analysisId, checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed',
      outcome: 'failed', blocker: 'check-failed', evidenceRefs: ['check-01'] },
  },
  {
    role: 'reporter', tool: 'read_synthetic_ledger_receipts', input: { ledgerRef: 'ledger-01' },
    output: { outcome: 'incomplete', blocker: 'pending-owner', evidenceRefs: ['receipt-01', 'check-01', 'pending-01'],
      done: ['receipt-01'], failed: ['check-01'], needsYou: ['pending-01'] },
  },
]

function altered(record: object) {
  return [null, [], {}, { ...record, path: '../other' }, { ...record, url: 'https://example.invalid' },
    ...Object.entries(record).flatMap(([key, value]) => [
      Object.fromEntries(Object.entries(record).filter(([name]) => name !== key)),
      { ...record, [key]: 'other' }, { ...record, [key]: value === null ? false : null },
    ])]
}

it.each(fixtures)('binds $role to one exact request and its own cited result only', row => {
  const { role, tool } = row
  const input = { ...run, ...row.input }
  const output = { ...run, role, ...row.output }
  expect(acceptsRequest(role, { tool, input })).toBe(true)
  expect(acceptsOutput(role, output)).toBe(true)
  expect(acceptsOutput(role, input)).toBe(false)
  for (const bad of altered(input)) expect(acceptsRequest(role, { tool, input: bad })).toBe(false)
  for (const bad of altered({ tool, input })) expect(acceptsRequest(role, bad)).toBe(false)
  for (const bad of altered(output)) expect(acceptsOutput(role, bad)).toBe(false)
  for (const evidenceRefs of [[], ['other'], [...output.evidenceRefs, 'extra']]) {
    expect(acceptsOutput(role, { ...output, evidenceRefs })).toBe(false)
  }
  for (const other of fixtures) {
    expect(acceptsRequest(role, { tool: other.tool, input })).toBe(role === other.role)
    expect(acceptsOutput(other.role, output)).toBe(role === other.role)
    expect(acceptsOutput(other.role, { ...output, role: other.role })).toBe(role === other.role)
  }
  for (const bad of [null, undefined, '', 'constructor', '__proto__', role.toUpperCase(), `${role} `]) {
    expect(acceptsSpec(bad, {})).toBe(false)
    expect(acceptsRequest(bad, { tool, input })).toBe(false)
    expect(acceptsOutput(bad, output)).toBe(false)
    expect(acceptsHandoff(bad, 'fixer', { ...run, ...match })).toBe(false)
  }
  for (const bad of ['shell', 'web_fetch', 'all', 'other', tool.toUpperCase(), `${tool} `]) {
    expect(acceptsRequest(role, { tool: bad, input })).toBe(false)
  }
})

it('keeps stopped evidence distinct from handoff inputs and never upgrades a failed check', () => {
  for (const [role, blocker, evidenceRefs, fields] of [
    ['advisory-watcher', 'conflicting-match', ['lockfile-01', 'advisory-01'], {}],
    ['workflow-auditor', 'unknown-scope', ['workflow-01'], {}],
    ['fixer', 'missing-head', ['receipt-02'], { patchRef: 'proposal-02' }],
    ['gatekeeper', 'missing-check', ['proposal-01'], {}],
  ] as const) {
    const stopped = { ...run, role, outcome: 'blocked', blocker, evidenceRefs, ...fields }
    expect(acceptsOutput(role, stopped)).toBe(true)
    expect(acceptsOutput(role, { ...stopped, blocker: null })).toBe(false)
    for (const target of fixtures) expect(acceptsHandoff(role, target.role, stopped)).toBe(false)
  }
  expect(acceptsHandoff('fixer', 'gatekeeper', { ...run, patchRef: 'proposal-01' })).toBe(false)
  const gate = fixtures.find(row => row.role === 'gatekeeper')!
  expect(acceptsOutput(gate.role, { ...run, role: gate.role, ...gate.output, verdict: 'passed',
    outcome: 'passed', blocker: null })).toBe(false)
})
