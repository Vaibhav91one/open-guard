import { z } from 'zod'
import { fixProposal } from './fix-policy.js'

// Browser-safe fields shared with the fixture. Neither header grants access.
export const fixtureRunHeader = 'Open-Guard-Synthetic-Run'
export const reviewWindowHeader = 'Open-Guard-Review-Remaining-Ms'
const patch = fixProposal.shape.patch.shape
export const reviewRevision = z.strictObject({
  runId: patch.runId, fixId: patch.runId, intentId: z.int().positive(),
  head: patch.baseSha, version: z.int().positive(),
})
export const identity = reviewRevision.extend({
  replayKey: reviewRevision.shape.runId, choice: z.enum(['approve', 'reject']),
})
export const decision = identity.extend({
  // A short single line, not a log. Persist only its exact replay binding.
  reason: z.string().min(1).max(160).regex(/^[\p{L}\p{N} .,;:'()/-]+$/u)
    .refine(text => text === text.trim() && /[\p{L}\p{N}]/u.test(text)),
})
