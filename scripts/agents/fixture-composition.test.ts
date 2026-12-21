import assert from 'node:assert/strict'
import { expect, it, vi } from 'vitest'
import { acceptsHandoff, acceptsOutput } from './contract'
import { fixtureFixerStates, requestNoEffectBrokerFixture } from './fixture-fixer'
import { readSyntheticExactHeadGate } from './fixture-gatekeeper'
import { fixtureHosts, readFixture, type FixtureReader } from './fixture-host'
import { readSyntheticAdvisoryPair, readSyntheticWorkflowSnapshot } from './fixture-readers'
import { readSyntheticLedgerReceipts } from './fixture-reporter'

const watcher = fixtureHosts.find(host => host.role === 'advisory-watcher')!
const auditor = fixtureHosts.find(host => host.role === 'workflow-auditor')!
const fixer = fixtureHosts.find(host => host.role === 'fixer')!
const gatekeeper = fixtureHosts.find(host => host.role === 'gatekeeper')!
const reporter = fixtureHosts.find(host => host.role === 'reporter')!
const run = { runId: 'fixture-run-01', base: '1'.repeat(40), policyVersion: 'fixture-policy-1' }
const dependency = { package: 'fixture-library', version: '1.0.1' }

it('refuses wider scope before reading a receipt and carries only the failed check into an incomplete preview', () => {
  const match = readSyntheticAdvisoryPair(watcher,
    JSON.stringify({ ...run, lockfileRef: 'lockfile-01', ...dependency }),
    JSON.stringify({ ...run, advisoryRef: 'advisory-01', ...dependency, range: '>=1.0.0 <1.0.2' }))
  const audit = readSyntheticWorkflowSnapshot(auditor, JSON.stringify({
    ...run, workflowRef: 'workflow-01', dependencyChanges: 'in-scope', workflowChanges: 'out-of-scope',
  }))
  assert.equal(match.outcome, 'matched')
  assert.equal(audit.outcome, 'scoped')
  assert.equal(audit.scope, 'dependencies-only')
  assert.ok(acceptsOutput(watcher.role, match) && acceptsOutput(auditor.role, audit))

  const request = (scope: string) => Object.freeze({
    tool: 'request_no_effect_broker_fixture',
    input: Object.freeze({ ...run, package: match.package, range: match.range, advisoryRef: match.advisoryRef,
      scope, evidenceRefs: audit.evidenceRefs, maxFixes: 1 }),
  })
  // The fixture host, not a test-side scope check, decides whether this read happens.
  const downstream = vi.fn<FixtureReader>(({ input }) => {
    const proposal = requestNoEffectBrokerFixture(fixer, fixtureFixerStates.unrecorded,
      JSON.stringify(match), JSON.stringify(audit), JSON.stringify({
        ...input, receiptRef: 'receipt-01', patchRef: 'proposal-01', head: '2'.repeat(40),
      }))
    assert.equal(proposal.outcome, 'proposed')
    assert.ok(acceptsOutput(fixer.role, proposal))
    const { head, patchRef } = proposal
    const gateInput = { ...run, patchRef, head }
    assert.ok(acceptsHandoff(fixer.role, gatekeeper.role, gateInput))

    const gate = readSyntheticExactHeadGate(gatekeeper, JSON.stringify(proposal), JSON.stringify({
      ...run, head, analysisId: 'analysis-01', patchRef, checkRef: 'check-01',
      checkedAt: '2026-01-01T00:00:00.000Z', verdict: 'failed',
    }))
    assert.equal(gate.outcome, 'failed')
    assert.equal(gate.head, head)
    assert.equal(gate.verdict, 'failed')
    assert.equal(gate.blocker, 'check-failed')
    assert.ok(acceptsOutput(gatekeeper.role, gate))

    // The reporter reads evidence independently; the failed gate has no onward route.
    const ledger = JSON.stringify({ ...run, ledgerRef: 'ledger-01',
      done: proposal.evidenceRefs, failed: gate.evidenceRefs, needsYou: ['pending-01'] })
    const preview = readSyntheticLedgerReceipts(reporter, JSON.stringify(gate), ledger)
    assert.deepEqual(preview, {
      role: 'reporter', ...run, outcome: 'incomplete', blocker: 'pending-owner',
      evidenceRefs: ['receipt-01', 'check-01', 'pending-01'],
      done: proposal.evidenceRefs, failed: gate.evidenceRefs, needsYou: ['pending-01'],
    })
    for (const { role } of fixtureHosts) {
      assert.equal(acceptsHandoff(gatekeeper.role, role, gate), false)
      assert.equal(acceptsHandoff(gatekeeper.role, role, gateInput), false)
      assert.equal(acceptsHandoff(reporter.role, role, preview), false)
    }
    for (const claim of [
      { approved: true }, { dispatched: true }, { outcome: 'approved', verdict: 'passed', blocker: null },
    ]) {
      assert.equal(acceptsOutput(gatekeeper.role, { ...gate, ...claim }), false)
      assert.equal(acceptsOutput(reporter.role, { ...preview, ...claim }), false)
      assert.deepEqual(readSyntheticLedgerReceipts(reporter, JSON.stringify({ ...gate, ...claim }), ledger),
        { outcome: 'stopped', blocker: 'unverified-fixture' })
    }
    return acceptsOutput(reporter.role, preview)
  })

  assert.equal(readFixture(fixer, request('dependencies-and-workflows'), downstream), 'denied')
  expect(downstream).not.toHaveBeenCalled()
  const scoped = request(audit.scope)
  assert.equal(readFixture(fixer, scoped, downstream), 'present')
  expect(downstream).toHaveBeenCalledExactlyOnceWith(scoped)
})
