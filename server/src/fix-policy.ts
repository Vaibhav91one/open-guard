import { z } from 'zod'
import { startRun } from './run-contract.js'

// A deliberately small fixture vocabulary: one registry name and two exact stable versions.
const version = z.string().regex(/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/)
const subject = z.strictObject({
  runId: z.uuidv4().regex(/^[0-9a-f-]{36}$/),
  fork: startRun.shape.fork, baseRef: startRun.shape.base,
  baseSha: z.string().regex(/^[0-9a-f]{40}$/).refine(value => value !== '0'.repeat(40)),
  packageName: z.string().max(214).regex(/^(?:@[a-z0-9][a-z0-9_-]*\/)?[a-z0-9][a-z0-9_-]*$/),
  fromVersion: version, toVersion: version,
})
const patch = subject.extend({
  patchDigest: z.string().regex(/^[0-9a-f]{64}$/).refine(value => value !== '0'.repeat(64)),
})
export const fixProposal = z.strictObject({ action: z.literal('propose-dependency-update'), patch })
type Subject = z.infer<typeof subject>
type Patch = z.infer<typeof patch>

const count = z.int().nonnegative()
const safety = z.enum(['safe', 'unsafe', 'unknown'])
// Independently supplied host facts. Usage includes outstanding claims; the
// observation window comes from the owner, never the request or the evidence.
const snapshot = z.strictObject({
  expected: patch, maxEvidenceAgeMs: z.int().positive(),
  run: z.strictObject({
    runId: subject.shape.runId, limits: startRun.shape.limits,
    startedAtMs: count, nowMs: count, spentCents: count, fixesClaimed: count,
  }),
  advisory: z.strictObject({ subject, observedAtMs: count, match: z.literal('confirmed') }),
  review: z.strictObject({
    patch, observedAtMs: count, scope: z.literal('single-dependency'), workflows: z.literal('read-only'),
    files: z.tuple([z.literal('package.json'), z.literal('package-lock.json')]),
  }),
  publishProof: z.strictObject({
    source: z.literal('synthetic'), patch, observedAtMs: count, push: safety, draft: safety,
  }).nullable(),
})

// Run limits and usage are never part of the evidence handoff.
export const fixEvidence = snapshot.omit({ run: true })

function isUpgrade({ fromVersion, toVersion }: Subject) {
  const from = fromVersion.split('.')
  for (const [index, part] of toVersion.split('.').entries()) {
    if (part !== from[index]) return Number(part) > Number(from[index])
  }
  return false
}

function sameSubject(a: Subject, b: Subject) {
  return a.runId === b.runId && a.fork === b.fork && a.baseRef === b.baseRef && a.baseSha === b.baseSha &&
    a.packageName === b.packageName && a.fromVersion === b.fromVersion && a.toVersion === b.toVersion
}

function samePatch(a: Patch, b: Patch) {
  return sameSubject(a, b) && a.patchDigest === b.patchDigest
}

export type FixProjection = { kind: 'refused' } |
  { kind: 'local-patch-only' | 'eligible-for-simulated-draft'; patch: Patch }

// Data only: no reservation, receipt, approval or authority to publish.
export function projectFixProposal(request: unknown, trusted: unknown): FixProjection {
  const input = fixProposal.safeParse(request).data
  const facts = snapshot.safeParse(trusted).data
  if (!input || !facts) return { kind: 'refused' }

  const { expected, run, advisory, review, publishProof: proof, maxEvidenceAgeMs } = facts
  const { limits, nowMs, startedAtMs } = run
  if (run.runId !== expected.runId || nowMs < startedAtMs || nowMs - startedAtMs >= limits.minutes * 60_000 ||
      run.spentCents >= limits.costCents || run.fixesClaimed >= limits.maxFixes) return { kind: 'refused' }

  const fresh = (at: number) => at >= startedAtMs && at <= nowMs && nowMs - at < maxEvidenceAgeMs
  if (!isUpgrade(expected) || !samePatch(input.patch, expected) ||
      !sameSubject(advisory.subject, expected) || !fresh(advisory.observedAtMs) ||
      !samePatch(review.patch, expected) || !fresh(review.observedAtMs)) return { kind: 'refused' }

  // An unproven trigger cannot promote an otherwise valid owner-local patch.
  if (!proof || !samePatch(proof.patch, expected) || !fresh(proof.observedAtMs) ||
      proof.observedAtMs < Math.max(advisory.observedAtMs, review.observedAtMs) ||
      proof.push !== 'safe' || proof.draft !== 'safe') return { kind: 'local-patch-only', patch: expected }
  return { kind: 'eligible-for-simulated-draft', patch: expected }
}
