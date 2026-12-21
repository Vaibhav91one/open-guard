import { z } from 'zod'

// Shared with the dashboard. These are local echo ceilings, not a spending grant.
export const target = { fork: 'Vaibhav91one/botui', base: 'main' } as const
export const maxMinutes = 390
export const maxCostCents = 300
export const listSize = 50
export const eventLimit = 100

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

const ledgerTime = z.iso.datetime().max(32)
export const runView = startRun.extend({
  id: z.uuidv4().toLowerCase(),
  createdAt: ledgerTime,
  version: z.int().positive(),
  status: z.enum(['Requested', 'Acknowledged', 'Blocked']),
}).refine(run => run.status === 'Requested' || run.version >= 2)
export const runList = z.strictObject({
  runs: z.array(runView).max(listSize).refine(rows =>
    new Set(rows.map(row => row.id)).size === rows.length &&
    new Set(rows.map(row => row.replayKey)).size === rows.length),
})
export const runEvent = z.strictObject({
  sequence: z.int().positive(),
  time: ledgerTime,
  step: z.string().min(1).max(64),
  kind: z.string().min(1).max(64),
  summary: z.string().max(512),
})
// Only these fields can cross the worker boundary. A null source was not
// verified; an explicit zero is evidence about that snapshot, not the roster.
const span = z.strictObject({
  kind: z.enum(['run', 'step', 'model', 'tool']),
  status: z.enum(['succeeded', 'failed', 'interrupted', 'waited', 'not-run']),
  startedAt: ledgerTime,
  endedAt: ledgerTime.nullable(),
}).refine(row => (row.kind !== 'run' || row.status === 'succeeded') &&
  (row.endedAt === null ? row.status === 'interrupted' : Date.parse(row.endedAt) >= Date.parse(row.startedAt)))
const trace = z.strictObject({
  events: z.int().nonnegative(), spans: z.array(span).max(eventLimit),
}).refine(({ events, spans }) => events === 0 ? spans.length === 0 :
  events >= spans.length && spans.filter(row => row.kind === 'run').length === 1)
const crew = z.strictObject({
  participants: z.int().nonnegative(), completedCalls: z.int().nonnegative().max(eventLimit),
}).refine(({ participants, completedCalls }) => completedCalls === 0 ? participants === 0 :
  participants > 0 && participants <= completedCalls)
export const omegaSnapshot = z.strictObject({
  runId: runView.shape.id, status: z.literal('succeeded'), startedAt: ledgerTime, endedAt: ledgerTime,
  steps: z.int().nonnegative().max(eventLimit), trace: trace.nullable(), crew: crew.nullable(),
}).refine(row => Date.parse(row.endedAt) >= Date.parse(row.startedAt))
export type OmegaSnapshot = z.infer<typeof omegaSnapshot>

export type StartRun = z.infer<typeof startRun>
export type Run = z.infer<typeof runView>
