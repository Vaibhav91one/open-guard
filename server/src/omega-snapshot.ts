import { z } from 'zod'
import { acknowledgment, type ReadEcho } from './omega.js'
import { eventLimit, omegaSnapshot, type OmegaSnapshot } from './run-contract.js'

// Parse only the fields needed from Studio 1.5.0. Bound collections before
// traversing any members; in particular never walk step outputs or ask results.
const rows = z.array(z.unknown()).max(eventLimit)
const traceId = z.string().min(1).max(128)
const runView = acknowledgment.extend({
  model: acknowledgment.shape.model.extend({ requested: z.literal('echo'), source: z.literal('run') }),
  threadId: z.null(), preset: z.undefined(), askedBy: z.undefined(),
  traceId, startedAt: omegaSnapshot.shape.startedAt, endedAt: omegaSnapshot.shape.endedAt,
  steps: rows.pipe(z.array(z.object({}))), askCalls: z.unknown(),
})
const technicalId = z.string().regex(/^[a-zA-Z0-9_-][a-zA-Z0-9_.:-]{0,127}$/)
const calls = rows.pipe(z.array(z.object({
  callId: technicalId, toolName: z.enum(['ask_agent', 'ask_agent_result']),
  ask: z.object({
    status: z.enum(['done', 'refused', 'not_sent', 'timed_out', 'failed', 'open']),
    open: z.boolean(), agentId: technicalId.nullable(), runId: technicalId.nullable(),
  }),
})))

function observedCrew(value: unknown, workerId: string): OmegaSnapshot['crew'] {
  const parsed = calls.safeParse(value)
  if (!parsed.success) return null
  const agents = new Set<string>()
  const children = new Set<string>()
  const seen = new Set<string>()
  for (const { callId, toolName, ask } of parsed.data) {
    if (seen.has(callId)) return null
    seen.add(callId)
    // A request, a refusal or a result lookup isn't a completed delegation.
    if (toolName !== 'ask_agent' || ask.status !== 'done') continue
    if (ask.open || !ask.agentId || !ask.runId || ask.runId === workerId || children.has(ask.runId)) return null
    agents.add(ask.agentId)
    children.add(ask.runId)
  }
  return { participants: agents.size, completedCalls: children.size }
}

const traceView = z.object({ runId: acknowledgment.shape.id, traceId, events: z.int().nonnegative(), spans: rows })
function projectTrace(value: unknown, run: z.infer<typeof runView>): OmegaSnapshot['trace'] {
  const source = traceView.safeParse(value).data
  if (!source || source.runId !== run.id || source.traceId !== run.traceId) return null
  const spans = source.spans.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return null
    const { kind, status, startedAt, endedAt } = row as Record<string, unknown>
    return { kind, status, startedAt, endedAt }
  })
  return omegaSnapshot.shape.trace.safeParse({ events: source.events, spans }).data ?? null
}

// One elapsed-time budget across both GETs. Even an injected read that ignores
// abort cannot hold up the ledger response or cause a later follow-up request.
export async function readOmegaSnapshot(read: ReadEcho, runId: string, workerId: string,
  permitted: () => boolean): Promise<OmegaSnapshot | null> {
  const controller = new AbortController()
  const deadline = performance.now() + 2000
  const expired = new Promise<undefined>(resolve => {
    controller.signal.addEventListener('abort', () => resolve(undefined), { once: true })
  })
  const timer = setTimeout(() => controller.abort(), 2000)
  const allowed = () => !controller.signal.aborted && performance.now() < deadline && permitted()
  const get = (part: 'run' | 'trace') => Promise.race([read(workerId, part, controller.signal), expired])
  let snapshot: OmegaSnapshot | null = null
  try {
    if (!allowed()) return null
    const run = runView.parse(await get('run'))
    if (run.id !== workerId || run.metadata.openGuardRunId !== runId) return null
    const verified = omegaSnapshot.parse({
      runId, status: run.status, startedAt: run.startedAt, endedAt: run.endedAt, steps: run.steps.length,
      crew: observedCrew(run.askCalls, workerId), trace: null,
    })
    if (!allowed()) return null
    snapshot = verified
    const trace = projectTrace(await get('trace'), run)
    if (allowed()) snapshot.trace = trace
  } catch { /* An unverified run supplies nothing; a failed trace cannot erase the run. */ }
  finally { clearTimeout(timer) }
  return snapshot
}
