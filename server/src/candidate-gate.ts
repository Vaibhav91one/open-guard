import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { fixProposal } from './fix-policy.js'

const patch = fixProposal.shape.patch.shape
const key = z.strictObject({ fork: patch.fork, head: patch.baseSha })
const revision = key.extend({ version: z.int().positive() })
const time = z.int().nonnegative()
const analysis = z.strictObject({
  projectId: z.string().regex(/^fixture-project-[1-9]\d{0,8}$/),
  policyId: z.string().regex(/^fixture-policy-[1-9]\d{0,8}$/),
  analysisId: z.string().regex(/^fixture-analysis-[1-9]\d{0,8}$/),
  analyzedAtMs: time,
})
// Independent host snapshot. The ceiling is for fixtures only, not a default
// freshness policy. Neither the request nor the reader selects the analysis.
const binding = z.strictObject({
  revision, headObservedAtMs: time, expected: analysis, maxEvidenceAgeMs: z.int().positive().max(60_000),
})
const observation = key.extend({
  source: z.literal('synthetic'), analysis, replacedBy: z.null(),
  verdict: z.enum(['passed', 'red']), observedAtMs: time,
})

// The local review ledger validates the original fixture data, not a cached check result.
export { binding as fixtureGateBinding, observation as fixtureGateObservation }

type Host = { current: () => unknown; nowMs: () => number }
type ReadFixture = (query: Readonly<z.infer<typeof key>>, signal: AbortSignal) => Promise<unknown>
type Attempt = {
  binding: z.infer<typeof binding>
  rechecked: boolean
  controller: AbortController
  evaluatedAtMs: number
}
type Latest = {
  observedAtMs: number
  verdict: z.infer<typeof observation>['verdict'] | 'ambiguous'
}

function blocked(reason: 'invalid' | 'mismatch' | 'unavailable' | 'ambiguous' | 'stale' | 'superseded' | 'limit') {
  return { kind: 'blocked', reason } as const
}

async function readOnce(read: ReadFixture, { binding, controller }: Attempt, budgetMs: number) {
  const { fork, head } = binding.revision
  const { signal } = controller
  if (signal.aborted) return blocked('superseded')
  const deadline = performance.now() + budgetMs
  const expired = new Promise<undefined>(resolve => {
    signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
  const timer = setTimeout(() => controller.abort(), budgetMs)
  try {
    const rows = await Promise.race([read(Object.freeze({ fork, head }), signal), expired])
    // Never traverse, filter or deduplicate an ambiguous result.
    if (!Array.isArray(rows) || rows.length === 0) return blocked('unavailable')
    if (rows.length !== 1) return blocked('ambiguous')
    const result = observation.safeParse(rows[0]).data
    if (signal.aborted || performance.now() >= deadline) return blocked('unavailable')
    if (!result) return blocked('invalid')
    if (result.fork !== fork || result.head !== head || !isDeepStrictEqual(result.analysis, binding.expected)) {
      return blocked('mismatch')
    }
    return result
  } catch {
    return blocked('unavailable')
  } finally {
    clearTimeout(timer)
  }
}

// One local review of one fix. Versions increase even if a head returns to
// an earlier SHA. A new version resets the read budget, not the evidence
// ordering for the same pin. Never answer a read from the stored verdict.
export function createCandidateGate(host: Host, { read }: { readonly read: ReadFixture }) {
  let active: Attempt | undefined
  const latest = new Map<string, Latest>()

  async function inspect(request: unknown, rechecked: boolean) {
    try {
      const requested = revision.safeParse(request).data
      if (!requested) return blocked('invalid')
      const facts = binding.safeParse(host.current()).data
      if (!facts || !isDeepStrictEqual(requested, facts.revision)) return blocked('mismatch')
      const started = time.safeParse(host.nowMs()).data
      const previous = active
      if (rechecked) {
        if (!previous || previous.rechecked || !isDeepStrictEqual(previous.binding, facts)) return blocked('limit')
      } else if (previous && requested.version <= previous.binding.revision.version) return blocked('limit')

      // Head <= pinned analysis <= observation <= evaluation. The oldest
      // independent observation must remain fresh through completion.
      const { headObservedAtMs, expected, maxEvidenceAgeMs } = facts
      if (started === undefined || (previous && started < previous.evaluatedAtMs) ||
          headObservedAtMs > expected.analyzedAtMs || expected.analyzedAtMs > started ||
          started - headObservedAtMs >= maxEvidenceAgeMs) return blocked('stale')

      const attempt: Attempt = { binding: facts, rechecked, controller: new AbortController(), evaluatedAtMs: started }
      active = attempt
      previous?.controller.abort()
      const budgetMs = Math.min(2000, maxEvidenceAgeMs - (started - headObservedAtMs))
      const result = await readOnce(read, attempt, budgetMs)
      if (attempt !== active) return blocked('superseded')
      const current = binding.safeParse(host.current()).data
      const now = time.safeParse(host.nowMs()).data
      if (attempt !== active || !isDeepStrictEqual(facts, current)) return blocked('superseded')
      if (now === undefined || now < started || now - headObservedAtMs >= maxEvidenceAgeMs) return blocked('stale')
      attempt.evaluatedAtMs = now
      if ('kind' in result) return result
      const { observedAtMs, verdict, analysis } = result
      if (observedAtMs < expected.analyzedAtMs || observedAtMs > now) return blocked('stale')

      const pin = JSON.stringify([result.fork, result.head, analysis.projectId, analysis.policyId,
        analysis.analysisId, analysis.analyzedAtMs])
      const prior = latest.get(pin)
      if (!prior || observedAtMs > prior.observedAtMs) {
        latest.set(pin, { observedAtMs, verdict })
      } else if (observedAtMs < prior.observedAtMs) {
        return blocked('stale')
      } else if (prior.verdict !== verdict) {
        // Neither verdict can resolve a contradiction at this same timestamp.
        prior.verdict = 'ambiguous'
        return blocked('ambiguous')
      }
      return { kind: verdict, revision: requested, analysis, observedAtMs } as const
    } catch {
      return blocked('unavailable')
    }
  }

  return {
    check: (revision: unknown) => inspect(revision, false),
    recheck: (revision: unknown) => inspect(revision, true),
  }
}
