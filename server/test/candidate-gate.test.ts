import { expect, it, onTestFinished, vi } from 'vitest'
import { createCandidateGate } from '../src/candidate-gate.js'
import { target } from '../src/run-contract.js'

const key = { fork: target.fork, head: 'c'.repeat(40) }
const revision = { ...key, version: 1 }
const analysis = {
  projectId: 'fixture-project-1', policyId: 'fixture-policy-2', analysisId: 'fixture-analysis-3', analyzedAtMs: 1200,
}
const binding = { revision, expected: analysis, headObservedAtMs: 1000, maxEvidenceAgeMs: 5000 }
const row = { ...key, source: 'synthetic', analysis, replacedBy: null, verdict: 'passed', observedAtMs: 1300 }
const passed = { kind: 'passed', revision, analysis, observedAtMs: 1300 }
const superseded = { kind: 'blocked', reason: 'superseded' }
const unavailable = { kind: 'blocked', reason: 'unavailable' }
const ambiguous = { kind: 'blocked', reason: 'ambiguous' }

function fixture() {
  const host = { current: vi.fn<() => unknown>().mockReturnValue(binding), nowMs: vi.fn(() => 1500) }
  const provider = {
    read: vi.fn<Parameters<typeof createCandidateGate>[1]['read']>().mockResolvedValue([row]),
    commit: vi.fn(), runWorkflow: vi.fn(), write: vi.fn(),
  }
  onTestFinished(() => {
    expect(provider.commit).not.toHaveBeenCalled()
    expect(provider.runWorkflow).not.toHaveBeenCalled()
    expect(provider.write).not.toHaveBeenCalled()
  })
  function delayRead() {
    let finish!: (rows: unknown) => void
    provider.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    return (rows: unknown) => finish(rows)
  }
  function bindVersion(version: number, expected = analysis) {
    const next = { ...revision, version }
    host.current.mockReturnValue({ ...binding, revision: next, expected })
    return next
  }
  return { host, read: provider.read, delayRead, bindVersion, ...createCandidateGate(host, provider) }
}

it('returns only the exact synthetic verdict at the last fresh millisecond', async () => {
  const { host, read, check } = fixture()
  host.nowMs.mockReturnValueOnce(1500).mockReturnValue(5999)
  expect(await check(revision)).toStrictEqual(passed)
  expect(host.current).toHaveBeenCalledTimes(2)
  expect(read.mock.calls).toEqual([[key, expect.any(AbortSignal)]])
  expect(Object.isFrozen(read.mock.calls[0]![0])).toBe(true)
})

it('allows the head, analysis, observation and evaluation to coincide', async () => {
  const { host, read, check } = fixture()
  host.current.mockReturnValue({ ...binding, headObservedAtMs: 1200 })
  host.nowMs.mockReturnValue(1200)
  read.mockResolvedValueOnce([{ ...row, observedAtMs: 1200 }])
  expect(await check(revision)).toStrictEqual({ ...passed, observedAtMs: 1200 })
})

it('reads once on demand after an unavailable result, never changing the revision or repeating the Recheck', async () => {
  const { read, check, recheck } = fixture()
  read.mockRejectedValueOnce(new Error('fixture failure'))
  expect((await recheck(revision)).kind).toBe('blocked')
  expect(read).not.toHaveBeenCalled()
  expect(await check(revision)).toStrictEqual(unavailable)
  expect(read).toHaveBeenCalledTimes(1)
  expect((await check(revision)).kind).toBe('blocked')
  expect((await recheck({ ...revision, head: 'd'.repeat(40) })).kind).toBe('blocked')
  expect(await recheck(revision)).toStrictEqual(passed)
  expect((await recheck(revision)).kind).toBe('blocked')
  expect(read.mock.calls).toEqual([[key, expect.any(AbortSignal)], [key, expect.any(AbortSignal)]])
})

it('never falls back to a previous pass on newer red or unavailable evidence', async () => {
  for (const reply of [[{ ...row, verdict: 'red', observedAtMs: 1400 }], []]) {
    const { read, check, recheck } = fixture()
    expect(await check(revision)).toStrictEqual(passed)
    read.mockResolvedValueOnce(reply)
    expect(await recheck(revision)).toStrictEqual(reply.length ? { ...passed, kind: 'red', observedAtMs: 1400 } : unavailable)
    expect(read).toHaveBeenCalledTimes(2)
  }
})

it.each([
  ['red', 'passed'], ['passed', 'red'],
])('blocks %s then %s at the same time until newer evidence', async (first, second) => {
  const { read, check, recheck, bindVersion } = fixture()
  const initial = { ...row, verdict: first }
  read.mockResolvedValueOnce([initial]).mockResolvedValue([{ ...row, verdict: second }])
  expect(await check(revision)).toStrictEqual({ ...passed, kind: first })
  expect(await recheck(revision)).toStrictEqual(ambiguous)
  expect(await recheck(revision)).toStrictEqual({ kind: 'blocked', reason: 'limit' })
  expect(read).toHaveBeenCalledTimes(2)

  const retry = bindVersion(2)
  expect(await check(retry)).toStrictEqual(ambiguous)
  read.mockResolvedValueOnce([initial])
  expect(await recheck(retry)).toStrictEqual(ambiguous)

  const next = bindVersion(3)
  read.mockResolvedValue([{ ...row, verdict: second, observedAtMs: 1301 }])
  const resolved = { ...passed, kind: second, revision: next, observedAtMs: 1301 }
  expect(await check(next)).toStrictEqual(resolved)
  expect(await recheck(next)).toStrictEqual(resolved)

  const later = bindVersion(4)
  read.mockResolvedValueOnce([row])
  expect(await check(later)).toStrictEqual({ kind: 'blocked', reason: 'stale' })
  expect(await recheck(later)).toStrictEqual({ ...resolved, revision: later })
  expect(read).toHaveBeenCalledTimes(8)
})

it('keeps ordering and conflicts specific to the exact pin across version and analysis changes', async () => {
  const { read, check, recheck, bindVersion } = fixture()
  read.mockResolvedValueOnce([{ ...row, verdict: 'red' }])
  expect((await check(revision)).kind).toBe('red')
  const retry = bindVersion(2)
  expect(await check(retry)).toStrictEqual(ambiguous)
  expect(await recheck(retry)).toStrictEqual(ambiguous)

  const other = { ...analysis, analysisId: 'fixture-analysis-4' }
  const next = bindVersion(3, other)
  read.mockResolvedValueOnce([{ ...row, analysis: other }])
  expect(await check(next)).toStrictEqual({ ...passed, revision: next, analysis: other })
  expect(await check(bindVersion(4))).toStrictEqual(ambiguous)
})

it.each([
  { change: { observedAtMs: 1299 }, reason: 'stale' },
  { change: { observedAtMs: 1501 }, reason: 'stale' },
  { change: { verdict: 'pending' }, reason: 'invalid' },
  { change: { analysis: { ...analysis, analysisId: 'fixture-analysis-4' } }, reason: 'mismatch' },
  { change: { head: 'd'.repeat(40) }, reason: 'mismatch' },
])('keeps a conflict blocked after rejecting evidence as $reason (#%#)', async ({ change, reason }) => {
  const { read, check, recheck, bindVersion } = fixture()
  read.mockResolvedValueOnce([{ ...row, verdict: 'red' }])
  expect((await check(revision)).kind).toBe('red')
  expect(await recheck(revision)).toStrictEqual(ambiguous)
  const next = bindVersion(2)
  read.mockResolvedValueOnce([{ ...row, observedAtMs: 1400, ...change }])
  expect(await check(next)).toStrictEqual({ kind: 'blocked', reason })
  expect(await recheck(next)).toStrictEqual(ambiguous)
})

it('refuses a missing head, self-asserted facts or a different reviewed revision before reading', async () => {
  const { host, read, check } = fixture()
  for (const input of [null, {}, key, { ...revision, head: undefined }, { ...revision, head: 'd'.repeat(40) },
    { ...revision, version: 2 }, { ...revision, analysis }, { ...revision, maxEvidenceAgeMs: 10_000 },
    { ...revision, verdict: 'passed' }, { ...revision, action: 'run-workflow' }]) {
    expect((await check(input)).kind).toBe('blocked')
  }
  for (const facts of [undefined, null, revision, [binding], { ...binding, revision: key },
    { ...binding, revision: { ...revision, head: 'd'.repeat(40) } }, { ...binding, expected: undefined },
    { ...binding, approved: true }]) {
    host.current.mockReturnValueOnce(facts)
    expect((await check(revision)).kind).toBe('blocked')
  }
  expect(read).not.toHaveBeenCalled()
})

it('requires a fixed fork, full nonzero canonical head and exact version even on unanimous input', async () => {
  const { host, read, check } = fixture()
  for (const change of [{ fork: 'other/fixture' }, { fork: target.fork.toLowerCase() }, { head: 'main' },
    { head: '0'.repeat(40) }, { head: 'C'.repeat(40) }, { head: 'c'.repeat(39) }, { head: key.head + '\n' },
    { version: '1' }, { version: 0 }, { version: 1.1 }, { version: Number.MAX_SAFE_INTEGER + 1 }]) {
    const input = { ...revision, ...change }
    host.current.mockReturnValue({ ...binding, revision: input })
    read.mockResolvedValue([{ ...row, ...change }])
    expect((await check(input)).kind).toBe('blocked')
  }
  expect(read).not.toHaveBeenCalled()
})

it('requires explicit, bounded fixture identities and a valid host clock and window', async () => {
  const { host, read, check } = fixture()
  for (const change of [{ projectId: 'open-guard' }, { policyId: '' }, { analysisId: undefined },
    { analysisId: 'fixture-analysis-' + '1'.repeat(10) }, { analyzedAtMs: 999 }, { analyzedAtMs: 1501 },
    { analyzedAtMs: NaN }, { analyzedAtMs: '1200' }, { extra: true }]) {
    host.current.mockReturnValueOnce({ ...binding, expected: { ...analysis, ...change } })
    expect((await check(revision)).kind).toBe('blocked')
  }
  for (const maxEvidenceAgeMs of [undefined, 0, -1, 1.5, 500, '5000', 60_001, Infinity]) {
    host.current.mockReturnValueOnce({ ...binding, maxEvidenceAgeMs })
    expect((await check(revision)).kind).toBe('blocked')
  }
  for (const now of [NaN, Infinity, -1, 1500.5, Number.MAX_SAFE_INTEGER + 1, 1199, 6000]) {
    host.nowMs.mockReturnValueOnce(now)
    expect((await check(revision)).kind).toBe('blocked')
  }
  expect(read).not.toHaveBeenCalled()
})

it('never picks among duplicate, conflicting or oversized replies, even if one row passes', async () => {
  const large = Array(10_000)
  const consume = vi.fn(() => row)
  Object.defineProperty(large, 0, { get: consume })
  for (const rows of [[row, row], [row, { ...row, verdict: 'red' }], [null, row], large]) {
    const { read, check } = fixture()
    read.mockResolvedValueOnce(rows)
    expect(await check(revision)).toStrictEqual(ambiguous)
    expect(read).toHaveBeenCalledTimes(1)
  }
  expect(consume).not.toHaveBeenCalled()
})

it('blocks malformed, replaced, mismatched and non-candidate evidence without reflecting provider data', async () => {
  const changes = [
    { source: 'entry-ci' }, { fork: 'other/fixture' }, { head: 'd'.repeat(40) }, { head: key.head.slice(0, 7) },
    { replacedBy: 'fixture-analysis-4' }, { replacedBy: undefined }, { verdict: true }, { verdict: 'pending' },
    { verdict: 'unavailable' }, { observedAtMs: 1199 }, { observedAtMs: 1501 }, { observedAtMs: Infinity },
    { observedAtMs: '1300' }, { observedAtMs: 1300.5 }, { maxEvidenceAgeMs: 9999 }, { message: 'fixture detail' },
    ...[{ analysisId: 'fixture-analysis-4' }, { policyId: 'fixture-policy-3' }, { projectId: 'fixture-project-2' },
      { analyzedAtMs: 1201 }, { command: 'other' }].map(change => ({ analysis: { ...analysis, ...change } })),
  ]
  for (const reply of [null, undefined, [], row, [null], [key], ...changes.map(change => [{ ...row, ...change }])]) {
    const { read, check } = fixture()
    read.mockResolvedValueOnce(reply)
    expect(await check(revision)).toStrictEqual({ kind: 'blocked', reason: expect.any(String) })
    expect(read).toHaveBeenCalledTimes(1)
  }
})

it('evaluates freshness again on return, including clock rollback and the exclusive expiry edge', async () => {
  for (const now of [1499, NaN, 6000]) {
    const { host, read, check } = fixture()
    host.nowMs.mockReturnValueOnce(1500).mockReturnValue(now)
    expect(await check(revision)).toStrictEqual({ kind: 'blocked', reason: 'stale' })
    expect(read).toHaveBeenCalledTimes(1)
  }
})

it('does not let an older passing observation displace a newer red one on Recheck', async () => {
  const { read, check, recheck } = fixture()
  read.mockResolvedValueOnce([{ ...row, verdict: 'red', observedAtMs: 1400 }])
  expect((await check(revision)).kind).toBe('red')
  expect((await recheck(revision)).kind).toBe('blocked')
  expect(read).toHaveBeenCalledTimes(2)
})

it.each([
  { revision: { ...revision, head: 'd'.repeat(40) } }, { revision: { ...revision, version: 2 } },
  { expected: { ...analysis, analysisId: 'fixture-analysis-4' } }, { maxEvidenceAgeMs: 6000 },
  { expected: { ...analysis, policyId: 'fixture-policy-3' } }, { headObservedAtMs: 1001 },
])('discards a read if the independent binding changes and cannot retarget Recheck (#%#)', async change => {
  const { host, read, check, recheck, delayRead } = fixture()
  const finish = delayRead()
  const pending = check(revision)
  host.current.mockReturnValue({ ...binding, ...change })
  finish([row])
  expect(await pending).toStrictEqual(superseded)
  expect((await recheck(change.revision ?? revision)).kind).toBe('blocked')
  expect(read).toHaveBeenCalledTimes(1)
})

it('a late Recheck cannot overwrite a newer revision or take its read budget', async () => {
  const { host, read, check, recheck, delayRead } = fixture()
  read.mockResolvedValueOnce([])
  expect(await check(revision)).toStrictEqual(unavailable)
  const finish = delayRead()
  const pending = recheck(revision)
  const next = { ...revision, head: 'd'.repeat(40), version: 2 }
  host.current.mockReturnValue({ ...binding, revision: next })
  read.mockResolvedValue([{ ...row, head: next.head, verdict: 'red' }])
  const red = { ...passed, revision: next, kind: 'red' }
  expect(await check(next)).toStrictEqual(red)
  finish([row])
  expect(await pending).toStrictEqual(superseded)
  expect((await recheck(revision)).kind).toBe('blocked')
  expect(await recheck(next)).toStrictEqual(red)
  host.current.mockReturnValue(binding)
  expect((await check(revision)).kind).toBe('blocked')
  expect(read.mock.calls.map(([query]) => query.head)).toEqual([key.head, key.head, next.head, next.head])
})

it('a superseded newer pass cannot resolve a conflict or advance observation time for the next version', async () => {
  const { read, check, recheck, delayRead, bindVersion } = fixture()
  read.mockResolvedValueOnce([{ ...row, verdict: 'red' }])
  expect((await check(revision)).kind).toBe('red')
  expect(await recheck(revision)).toStrictEqual(ambiguous)
  const finish = delayRead()
  const pending = check(bindVersion(2))
  const next = bindVersion(3)
  expect(await check(next)).toStrictEqual(ambiguous)
  finish([{ ...row, observedAtMs: 1400 }])
  expect(await pending).toStrictEqual(superseded)
  expect(await recheck(next)).toStrictEqual(ambiguous)
  const current = bindVersion(4)
  read.mockResolvedValueOnce([{ ...row, observedAtMs: 1301 }])
  expect(await check(current)).toStrictEqual({ ...passed, revision: current, observedAtMs: 1301 })
})

it('an overlapping Recheck supersedes the initial read and consumes the only retry', async () => {
  const { read, check, recheck, delayRead } = fixture()
  const finish = delayRead()
  const pending = check(revision)
  read.mockResolvedValueOnce([])
  const again = recheck(revision)
  expect((await recheck(revision)).kind).toBe('blocked')
  expect(await again).toStrictEqual(unavailable)
  finish([row])
  expect(await pending).toStrictEqual(superseded)
  expect(read).toHaveBeenCalledTimes(2)
})

it('bounds an uncooperative reader, ignoring its eventual pass without retrying', async () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const { read, check, delayRead } = fixture()
  const finish = delayRead()
  const pending = check(revision)
  await vi.advanceTimersByTimeAsync(2000)
  expect(await pending).toStrictEqual(unavailable)
  expect(read.mock.calls[0]![1].aborted).toBe(true)
  finish([row])
  await vi.advanceTimersByTimeAsync(1)
  expect(read).toHaveBeenCalledTimes(1)
})
