import { z } from 'zod'
import { controlAck, controlIdentity, controlRefusal, type Control, type ControlSnapshot } from '../../server/src/control'
import type { Run } from '../../server/src/run-contract'
import { options, readRunJson } from './useRuns'

// Keep the identity of an uncertain command, never the session or a resubmittable queue.
const marker = (id: string) => `open-guard:pending-control:${id}`
export type PendingControl = z.infer<typeof controlIdentity>
// In memory only: never sent to the worker (no POST, or proven refusal before dispatch).
export type NeverSent = Map<string, PendingControl>
const sameControl = (a: PendingControl, b: PendingControl) => JSON.stringify(a) === JSON.stringify(b)

function stored(id: string) {
  const raw = sessionStorage.getItem(marker(id))
  if (raw === null) return
  const saved = controlIdentity.parse(JSON.parse(raw))
  if (saved.runId !== id) throw new Error('Different run')
  return saved
}

export function restoreControl(id: string, neverSent: NeverSent) {
  try {
    const candidate = neverSent.get(id)
    if (candidate) {
      releaseControl(candidate)
      neverSent.delete(id)
    }
    return { pendingControl: stored(id) }
  } catch {
    return { storageFailed: true }
  }
}

export function rememberControl(run: Run, verb: Control['verb'], neverSent: NeverSent) {
  if (neverSent.has(run.id) || stored(run.id)) throw new Error('Outstanding control')
  const pending = controlIdentity.parse({ runId: run.id, startKey: run.replayKey, version: run.version, verb, replayKey: crypto.randomUUID() })
  const value = JSON.stringify(pending)
  // As for starts, retain proof across failed writes, readback and cleanup, but
  // never persist it or let it survive up to the point where a POST can begin.
  neverSent.set(run.id, pending)
  sessionStorage.setItem(marker(run.id), value)
  if (sessionStorage.getItem(marker(run.id)) !== value) throw new Error('Control not saved')
  neverSent.delete(run.id)
  return pending
}

function releaseControl(pending: PendingControl) {
  const saved = stored(pending.runId)
  if (!saved) return
  if (!sameControl(saved, pending)) throw new Error('Different command')
  sessionStorage.removeItem(marker(pending.runId))
  if (stored(pending.runId)) throw new Error('Control still pending')
}

async function verifyPriorAck(pending: PendingControl, signal: AbortSignal) {
  const { runId, verb, version, replayKey, startKey } = pending
  const path = `/api/runs/${runId}/control-receipt?verb=${verb}&version=${version}&replayKey=${replayKey}`
  const data = await readRunJson(path, signal).catch(error => {
    // A missing receipt is not a missing run. Keep the hold and continue polling.
    if (error instanceof Response && error.status === 404) throw new Error('Unknown control')
    throw error
  })
  const ack = controlAck.parse(data)
  if (ack.runId !== runId || ack.startKey !== startKey || ack.verb !== verb ||
      ack.version !== version || ack.replayKey !== replayKey) throw new Error('Different receipt')
}

export async function reconcileControl(pending: PendingControl | undefined, run: Run,
  controls: ControlSnapshot | undefined, signal: AbortSignal) {
  const latest = controls?.latest
  if (pending) {
    if (run.id !== pending.runId || run.replayKey !== pending.startKey || run.status !== 'Acknowledged' ||
        run.version < pending.version) throw new Error('Different start')
    // A lost POST can precede reservation. The old start or previous command is not an answer.
    if (run.version === pending.version) return pending
    if (!latest) throw new Error('Missing control')
    if (run.version > pending.version + 2) {
      if (pending.verb === 'cancel' || latest.replayKey === pending.replayKey) throw new Error('Inconsistent control')
      await verifyPriorAck(pending, signal)
      if (signal.aborted) return pending
    } else {
      if (latest.verb !== pending.verb || latest.replayKey !== pending.replayKey ||
          run.version !== pending.version + (latest.status === 'Requested' ? 1 : 2)) throw new Error('Different control')
      if (latest.status === 'Requested') return pending
    }
    releaseControl(pending)
  }
  // A superseding request still needs its own proof, even in an observing tab.
  if (latest?.status === 'Requested') {
    return { runId: run.id, startKey: run.replayKey, version: run.version - 1, verb: latest.verb, replayKey: latest.replayKey }
  }
}

const guardRefusal = z.strictObject({ error: z.enum(['Local requests only', 'Request denied']) })
const invalidControl = z.strictObject({ error: z.literal('Invalid control request') })

// Guards and validation precede reservation on this one fresh POST. A generic
// conflict can be a replay; only an exact unused-key refusal rules that out.
async function refusedBeforeDispatch(response: Response, request: PendingControl) {
  const { status } = response
  if (status !== 403 && status !== 422 && status !== 409) return false
  if (response.redirected || response.headers.get('content-type')?.split(';')[0]?.trim() !== 'application/json') return false
  const body: unknown = await response.json().catch(() => null)
  if (status === 403) return guardRefusal.safeParse(body).success
  if (status === 422) return invalidControl.safeParse(body).success
  const refusal = controlRefusal.safeParse(body).data
  return !!refusal && sameControl(refusal.control, request)
}

// Never infer an ACK from a POST, even HTTP 200. No read or retry path calls this function.
export async function sendControl(request: PendingControl, csrf: string, signal: AbortSignal) {
  const { runId, verb, version, replayKey } = request
  const response = await fetch(`/api/runs/${runId}/${verb}`, {
    ...options, method: 'POST', body: JSON.stringify({ version, replayKey }),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
  })
  return { status: response.status, refused: await refusedBeforeDispatch(response, request) }
}
