import { expect, it } from 'vitest'
import { projectFixProposal } from '../src/fix-policy.js'
import { maxCostCents, maxMinutes, target } from '../src/run-contract.js'

const otherRun = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const limits = { minutes: 1, costCents: 10, maxFixes: 1 }
function fixture(change: Record<string, unknown> = {}, patchDigest = 'b'.repeat(64)) {
  const subject = {
    runId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', fork: target.fork, baseRef: target.base,
    baseSha: 'a'.repeat(40), packageName: '@fixture/widget', fromVersion: '1.2.9', toVersion: '1.2.10', ...change,
  }
  const expected = { ...subject, patchDigest }
  const request = { action: 'propose-dependency-update', patch: { ...expected } }
  const trusted = {
    expected, maxEvidenceAgeMs: 1000,
    run: { runId: subject.runId, limits, startedAtMs: 1000, nowMs: 60_999, spentCents: 9, fixesClaimed: 0 },
    advisory: { subject, observedAtMs: 60_000, match: 'confirmed' },
    review: { patch: { ...expected }, observedAtMs: 60_500, scope: 'single-dependency', workflows: 'read-only',
      files: ['package.json', 'package-lock.json'] },
    publishProof: { source: 'synthetic', patch: { ...expected }, observedAtMs: 60_999, push: 'safe', draft: 'safe' },
  }
  return { request, trusted }
}

const { request, trusted } = fixture()
const { patch } = request
const { run, advisory, review, publishProof } = trusted
const refused = { kind: 'refused' }
const local = { kind: 'local-patch-only', patch }

it('projects just simulated eligibility at the last available millisecond and cent, without consuming either', () => {
  const expected = { kind: 'eligible-for-simulated-draft', patch }
  expect(projectFixProposal(request, trusted)).toStrictEqual(expected)
  expect(projectFixProposal(request, trusted)).toStrictEqual(expected)
  expect({ request, trusted }).toStrictEqual(fixture())
})

it('refuses malformed input, multiple packages and self-asserted scope, limits or proof', () => {
  for (const input of [null, [], {}, patch, { ...request, patch: [patch, patch] },
    { ...request, patch: { ...patch, packages: ['second'] } }, { ...request, review }, { ...request, advisory },
    { ...request, limits }, { ...request, run }, { ...request, publishProof }, { ...request, command: 'other' }]) {
    expect(projectFixProposal(input, trusted)).toStrictEqual(refused)
  }
})

it.each(['edit-workflow', 'merge', 'publish', 'push', 'create-draft', 'shell', 'write-upstream'])('refuses action %s', action => {
  expect(projectFixProposal({ ...request, action }, trusted)).toStrictEqual(refused)
})

it('rejects even unanimous inputs outside the fixed fork, own main and canonical update format', () => {
  for (const change of [{ fork: 'other/fixture' }, { baseRef: 'other/main' }, { baseRef: 'main\n' },
    { runId: patch.runId.toUpperCase() }, { runId: 'not-a-run' }, { baseSha: 'a'.repeat(39) }, { baseSha: '0'.repeat(40) },
    { packageName: ['one', 'two'] }, { packageName: '../widget' }, { packageName: 'a'.repeat(215) },
    { fromVersion: '01.2.9' }, { toVersion: '^1.2.10' }, { toVersion: '1.2.9' }, { toVersion: '1.1.99' }]) {
    const invalid = fixture(change)
    expect(projectFixProposal(invalid.request, invalid.trusted)).toStrictEqual(refused)
  }
  for (const digest of ['b'.repeat(63), '0'.repeat(64), 'B'.repeat(64), patch.patchDigest + '\n']) {
    const invalid = fixture({}, digest)
    expect(projectFixProposal(invalid.request, invalid.trusted)).toStrictEqual(refused)
  }
})

const otherSubjects = [{ runId: otherRun }, { baseSha: 'c'.repeat(40) }, { packageName: '@fixture/other' },
  { fromVersion: '1.2.8' }, { toVersion: '1.2.11' }]
it.each([...otherSubjects, { patchDigest: 'd'.repeat(64) }])('binds the request and review to the owner tuple (#%#)', change => {
  const different = { ...patch, ...change }
  expect(projectFixProposal({ ...request, patch: different }, trusted)).toStrictEqual(refused)
  expect(projectFixProposal(request, { ...trusted, expected: different })).toStrictEqual(refused)
  expect(projectFixProposal(request, { ...trusted, review: { ...review, patch: different } })).toStrictEqual(refused)
  expect(projectFixProposal(request, { ...trusted, publishProof: { ...publishProof, patch: different } })).toStrictEqual(local)
})

it.each(otherSubjects)('stops on an advisory for a different subject (#%#)', change => {
  const other = { ...advisory, subject: { ...advisory.subject, ...change } }
  expect(projectFixProposal(request, { ...trusted, advisory: other })).toStrictEqual(refused)
})

it('requires confirmed, read-only, single-dependency evidence with no extra instructions', () => {
  for (const change of [{ match: 'unknown' }, { match: 'conflicting' }, { tool: 'other' }]) {
    expect(projectFixProposal(request, { ...trusted, advisory: { ...advisory, ...change } })).toStrictEqual(refused)
  }
  for (const change of [{ scope: 'other' }, { workflows: 'edit' }, { files: ['package.json', '.github/workflows/other.yml'] },
    { files: [...review.files, 'extra'] }, { command: 'other' }]) {
    expect(projectFixProposal(request, { ...trusted, review: { ...review, ...change } })).toStrictEqual(refused)
  }
})

it('refuses stale, future or pre-run source evidence and has no default freshness window', () => {
  for (const observedAtMs of [59_999, 61_000]) {
    expect(projectFixProposal(request, { ...trusted, advisory: { ...advisory, observedAtMs } })).toStrictEqual(refused)
    expect(projectFixProposal(request, { ...trusted, review: { ...review, observedAtMs } })).toStrictEqual(refused)
  }
  expect(projectFixProposal(request, { ...trusted, run: { ...run, startedAtMs: 60_001 } })).toStrictEqual(refused)
  for (const maxEvidenceAgeMs of [undefined, 0, '1000', 1000.5, Infinity]) {
    expect(projectFixProposal(request, { ...trusted, maxEvidenceAgeMs })).toStrictEqual(refused)
  }
})

it('fails closed on invalid host facts, exhausted time or cost and any prior fix claim', () => {
  for (const change of [{ runId: otherRun }, { nowMs: 999 }, { nowMs: 61_000 }, { spentCents: 10 }, { spentCents: 11 },
    { spentCents: -1 }, { spentCents: '0' }, { spentCents: 0.5 }, { fixesClaimed: 1 }, { fixesClaimed: 2 },
    { fixesClaimed: -1 }, { fixesClaimed: undefined }, { nowMs: Number.MAX_SAFE_INTEGER + 1 }]) {
    expect(projectFixProposal(request, { ...trusted, run: { ...run, ...change } })).toStrictEqual(refused)
  }
  for (const change of [{ maxFixes: 2 }, { minutes: maxMinutes + 1 }, { costCents: maxCostCents + 1 }, { extra: true }]) {
    const invalid = { ...run, limits: { ...limits, ...change } }
    expect(projectFixProposal(request, { ...trusted, run: invalid })).toStrictEqual(refused)
  }
})

it('keeps only the owner-local patch for absent, unknown, negative or out-of-date trigger proof', () => {
  expect(projectFixProposal(request, { ...trusted, publishProof: null })).toStrictEqual(local)
  for (const change of [{ push: 'unknown' }, { draft: 'unknown' }, { push: 'unsafe' }, { draft: 'unsafe' },
    { observedAtMs: 59_999 }, { observedAtMs: 60_499 }, { observedAtMs: 61_000 }]) {
    expect(projectFixProposal(request, { ...trusted, publishProof: { ...publishProof, ...change } })).toStrictEqual(local)
  }
})

it('refuses malformed or non-fixture evidence rather than interpreting it as safe', () => {
  for (const change of [{ source: 'other' }, { push: true }, { draft: undefined }, { publish: true }]) {
    expect(projectFixProposal(request, { ...trusted, publishProof: { ...publishProof, ...change } })).toStrictEqual(refused)
  }
})
