import { z } from 'zod'
import { runView, type Run } from './run-contract.js'

// Negative capability only. Missing worker proof alone doesn't identify the build.
export const controlLimit = { header: 'Open-Guard-Control-Limit', value: 'no-guarded-call' } as const
export const verbs = ['pause', 'resume', 'cancel'] as const
export const controlInput = z.strictObject({
  version: runView.shape.version.max(Number.MAX_SAFE_INTEGER - 2),
  replayKey: runView.shape.replayKey,
})
export type Control = z.infer<typeof controlInput> & { runId: string; verb: typeof verbs[number] }

// Version here is the pre-reservation version, not the current run version.
export const controlIdentity = controlInput.extend({
  runId: runView.shape.id, startKey: runView.shape.replayKey, verb: z.enum(verbs),
})
export const controlAck = controlIdentity.extend({ status: z.literal('Acknowledged') })
export const controlRefusal = z.strictObject({ error: z.literal('Control not reserved'), control: controlIdentity })

const result = { pause: 'Paused', resume: 'Running', cancel: 'Cancelled' } as const
const workerId = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/)
export const workerReceipt = z.strictObject({
  runId: z.uuidv4(), workerId, checkpointId: workerId,
  verb: z.enum(['start', ...verbs]), replayKey: z.uuidv4(),
  // The local version before reservation (zero for the fictional initial start).
  version: z.int().nonnegative(), status: z.literal('Acknowledged'),
  state: z.enum(['Running', 'Paused', 'Cancelled']),
})
type Receipt = z.infer<typeof workerReceipt>
export type Command = Readonly<Control & Pick<Receipt, 'workerId' | 'checkpointId'> & { from: 'Running' | 'Paused' }>

// Injection only. A local snapshot, not an I/O callback: absent when no longer verified.
// Dispatch must conditionally apply to that same worker, checkpoint and source state.
export type LoopbackWorker = {
  verified: ReadonlyMap<string, Receipt>
  canPause: boolean
  dispatch: (command: Command, signal: AbortSignal) => Promise<Receipt | undefined>
}

// The same committed proof gates both the read projection and a fresh reservation.
function committed(run: Run, row: Record<string, unknown>, receipt: Receipt) {
  return receipt.runId === run.id && receipt.version + 2 === run.version &&
    receipt.workerId === row.omega_run_id && receipt.checkpointId === row.omega_checkpoint_id &&
    receipt.verb === row.action && receipt.replayKey === row.identity && row.intentState === 'Acknowledged' &&
    JSON.stringify(receipt) === row.omega_ack && (receipt.verb === 'start'
      ? receipt.version === 0 && receipt.replayKey === run.replayKey
      : receipt.state === result[receipt.verb])
}

// Historical proof can release a hold, never supply a current capability. Require
// the canonical owner audit and committed intent/receipt to agree on the same run.
export function projectControlAck(input: Control, run: Run, row: Record<string, unknown>) {
  const { runId, verb, version, replayKey } = input
  if (run.id !== runId || run.status !== 'Acknowledged' || run.version < version + 2 ||
      row.action !== verb || row.identity !== replayKey || row.intentState !== 'Acknowledged' || !row.omega_ack) return
  const atCommit = { ...run, version: version + 2 }
  const receipt = workerReceipt.parse(JSON.parse(String(row.omega_ack)))
  if (!committed(atCommit, row, receipt) ||
      row.response !== JSON.stringify({ ...atCommit, control: { verb, replayKey, state: receipt.state } })) return
  return controlAck.parse({ ...input, startKey: run.replayKey, status: receipt.status })
}

function verified(run: Run, worker: LoopbackWorker, row: Record<string, unknown>) {
  // A reservation and its ACK must both fit. Still project the committed outcome.
  if (run.version > Number.MAX_SAFE_INTEGER - 2) return
  const receipt = workerReceipt.safeParse(worker.verified.get(run.id)).data
  if (!receipt || receipt.state === 'Cancelled' || !committed(run, row, receipt)) return
  return { state: receipt.state, canPause: receipt.state === 'Running' && worker.canPause === true }
}

export function commandFor(input: Control, worker: LoopbackWorker, run: Run, row: Record<string, unknown>): Command | undefined {
  const current = verified(run, worker, row)
  if (!current || !allows(current, input.verb)) return
  return Object.freeze({ ...input, workerId: String(row.omega_run_id), checkpointId: String(row.omega_checkpoint_id), from: current.state })
}

export async function dispatchControl(worker: LoopbackWorker, command: Command) {
  const controller = new AbortController()
  const { signal } = controller
  // Use a cancellable deadline, including for workers that ignore the abort.
  const timer = setTimeout(() => controller.abort(new DOMException('Control timed out', 'TimeoutError')), 4000)
  try {
    const timeout = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }))
    const reply = await Promise.race([worker.dispatch(command, signal), timeout])
    if (!signal.aborted) return reply
  } finally {
    clearTimeout(timer)
  }
}

export function matchingReceipt(command: Command, reply: unknown) {
  const receipt = workerReceipt.safeParse(reply)
  if (!receipt.success) return
  const ack = receipt.data
  if (ack.runId === command.runId && ack.workerId === command.workerId && ack.checkpointId === command.checkpointId &&
      ack.version === command.version && ack.verb === command.verb && ack.replayKey === command.replayKey &&
      ack.state === result[command.verb]) return ack
}

// Keep the start key and control key distinct. No worker identifiers or raw replies on the wire.
export const controlView = z.strictObject({
  ...runView.shape,
  status: z.enum(['Requested', 'Acknowledged']),
  control: z.strictObject({ verb: z.enum(verbs), replayKey: controlInput.shape.replayKey, state: workerReceipt.shape.state.optional() }),
}).refine(({ status, control }) => control.state === (status === 'Requested' ? undefined : result[control.verb]))
export type ControlView = z.infer<typeof controlView>

// A durable outcome is not a live capability. In particular, a late change to
// the injected map can neither confirm a request nor authorize another one.
const latest = z.strictObject({ ...controlView.shape.control.shape, status: controlView.shape.status })
export const controlSnapshot = z.strictObject({
  runId: runView.shape.id, version: runView.shape.version.min(2), latest: latest.optional(),
  verified: z.strictObject({ state: z.enum(['Running', 'Paused']), canPause: z.boolean() }).optional(),
}).refine(({ version, latest, verified }) => {
  if (verified && (version > Number.MAX_SAFE_INTEGER - 2 || (verified.state === 'Paused' && verified.canPause))) return false
  if (!latest) return version === 2
  if (latest.status === 'Requested') return version % 2 === 1 && !latest.state && !verified
  return version >= 4 && version % 2 === 0 && latest.state === result[latest.verb] &&
    (!verified || verified.state === latest.state)
})
export type ControlSnapshot = z.infer<typeof controlSnapshot>

export function allows(current: NonNullable<ControlSnapshot['verified']>, verb: Control['verb']) {
  if (verb === 'pause') return current.state === 'Running' && current.canPause
  return verb === 'cancel' || (verb === 'resume' && current.state === 'Paused')
}

export function projectControls(run: Run, worker: LoopbackWorker | undefined, row: Record<string, unknown>) {
  if (!worker || run.status !== 'Acknowledged' || !row.omega_checkpoint_id) return
  const identity = { runId: run.id, version: run.version }
  if (row.intentState === 'Requested' && row.omega_ack === null) {
    return controlSnapshot.parse({ ...identity, latest: { verb: row.action, replayKey: row.identity, status: 'Requested' } })
  }
  const receipt = workerReceipt.parse(JSON.parse(String(row.omega_ack)))
  if (!committed(run, row, receipt)) throw new Error('Inconsistent worker receipt')
  const { verb, replayKey, status, state } = receipt
  return controlSnapshot.parse({ ...identity, verified: verified(run, worker, row),
    latest: verb === 'start' ? undefined : { verb, replayKey, status, state } })
}
