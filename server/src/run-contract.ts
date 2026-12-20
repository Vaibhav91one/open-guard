import { z } from 'zod'

// Shared with the dashboard. These are local echo ceilings, not a spending grant.
export const target = { fork: 'Vaibhav91one/botui', base: 'main' } as const
export const maxMinutes = 390
export const maxCostCents = 300
export const listSize = 50

const limits = z.strictObject({
  minutes: z.int().min(1).max(maxMinutes),
  costCents: z.int().min(1).max(maxCostCents),
  maxFixes: z.literal(1),
})

export const startRun = z.strictObject({
  fork: z.literal(target.fork),
  base: z.literal(target.base),
  limits,
  replayKey: z.uuidv4().toLowerCase(),
})

export const runView = startRun.extend({
  id: z.uuidv4().toLowerCase(),
  createdAt: z.iso.datetime(),
  version: z.int().positive(),
  status: z.enum(['Requested', 'Acknowledged', 'Blocked']),
}).refine(run => run.status === 'Requested' || run.version >= 2)
export const runList = z.strictObject({
  runs: z.array(runView).max(listSize).refine(rows =>
    new Set(rows.map(row => row.id)).size === rows.length &&
    new Set(rows.map(row => row.replayKey)).size === rows.length),
})
export type StartRun = z.infer<typeof startRun>
export type Run = z.infer<typeof runView>
