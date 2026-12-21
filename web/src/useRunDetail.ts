import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { z } from 'zod'
import { eventLimit, omegaSnapshot, runEvent, runView, type OmegaSnapshot, type Run } from '../../server/src/run-contract'
import { allows, controlLimit, controlSnapshot, type Control, type ControlSnapshot } from '../../server/src/control'
import { checkRow, readRunJson, readRunResponse, type RunAccess } from './useRuns'
import { reconcileControl, rememberControl, restoreControl, sendControl, type NeverSent, type PendingControl } from './controlRequest'

const ordered = z.array(runEvent).max(eventLimit).refine(rows =>
  rows.every((row, i) => !i || row.sequence > rows[i - 1]!.sequence))
const snapshot = z.strictObject({
  run: runView, events: ordered, log: z.string(), crew: z.array(z.never()).max(0), controls: controlSnapshot.optional(),
  omega: z.unknown().optional(),
}).refine(({ run, events, log, controls }) => log === events.map(event => event.summary).join('\n') &&
  (!controls || (run.status === 'Acknowledged' && controls.runId === run.id && controls.version === run.version)))
const page = z.strictObject({ runId: runView.shape.id, events: ordered, nextCursor: z.int().nonnegative() })

export type DetailAccess = Pick<RunAccess, 'sessionSignal' | 'loseAccess' | 'csrf'> & {
  id: string; neverSent: RefObject<NeverSent>
}
type Events = z.infer<typeof ordered>
type View = {
  run?: Run
  omega?: OmegaSnapshot
  controls?: ControlSnapshot
  controlsUnavailable?: boolean
  pendingControl?: PendingControl
  storageFailed?: boolean
  refused?: boolean
  detailCursor?: number
  events: Events
  ahead?: Events
  problem?: 'missing' | 'unavailable'
  eventsStale?: boolean
}
const initial: View = { events: [] }
const cursor = (events: Events) => events.at(-1)?.sequence ?? 0
const append = (events: Events, rows: Events) => [...events, ...rows].slice(-eventLimit)

function sameEvents(left: Events, right: Events) {
  return left.length === right.length && left.every((row, i) => {
    const other = right[i]!
    return row.sequence === other.sequence && row.time === other.time && row.kind === other.kind &&
      row.step === other.step && row.summary === other.summary
  })
}

function active(view: View) {
  return view.run?.status === 'Requested' || !!view.pendingControl ||
    (!!view.controls && view.controls.latest?.state !== 'Cancelled')
}

function actionable(view: View) {
  if (view.problem || view.eventsStale || view.ahead || view.storageFailed || view.pendingControl ||
      view.detailCursor !== cursor(view.events)) return
  return view.controls?.verified
}

async function acceptSnapshot(current: View, { run, events, controls }: z.infer<typeof snapshot>,
  signal: AbortSignal, neverSent: NeverSent): Promise<View> {
  if (current.run) checkRow(run, [current.run])
  if (current.controls && (!controls || (controls.version === current.controls.version &&
      (JSON.stringify(controls.latest) !== JSON.stringify(current.controls.latest) ||
       (controls.verified && current.controls.verified && controls.verified.state !== current.controls.verified.state))))) {
    throw new Error('Inconsistent worker snapshot')
  }
  // Only newly appended rows can evict history. Compare against the newest
  // verified window, even if the forward reader hasn't reached it yet.
  const previous = current.ahead ?? current.events
  const latest = cursor(previous)
  const expected = append(previous, events.filter(row => row.sequence > latest))
  if (!sameEvents(events, expected)) throw new Error('Inconsistent event window')

  const restored = current.storageFailed ? restoreControl(run.id, neverSent) : undefined
  const pendingControl = await reconcileControl(current.pendingControl ?? restored?.pendingControl, run, controls, signal)
  const next = { run, controls, pendingControl, storageFailed: restored?.storageFailed,
    refused: current.refused, events, detailCursor: cursor(events) }
  const after = cursor(current.events)
  const joined = events.length < eventLimit || events[0]!.sequence <= after + 1
  if (!current.run || (!active(next) && joined)) return next
  // A full window beyond our cursor may hide entire pages. Keep the published
  // cursor and require explicit forward reads once the run is terminal.
  return { ...next, events: current.events, eventsStale: current.eventsStale,
    ahead: cursor(events) > after ? events : undefined }
}

function acceptPage(current: View, { events, nextCursor }: z.infer<typeof page>): View {
  const after = cursor(current.events)
  if (events.some(row => row.sequence <= after) || nextCursor !== (events.at(-1)?.sequence ?? after)) {
    throw new Error('Invalid event page')
  }
  const { ahead } = current
  if (ahead) {
    // Sequences can be sparse. Check the exact portion known from detail,
    // without requiring unseen entries to have consecutive numbers.
    const first = ahead.length === eventLimit ? ahead[0]!.sequence : 0
    const latest = cursor(ahead)
    const known = ahead.filter(row => row.sequence > after && row.sequence <= nextCursor)
    const overlap = events.filter(row => row.sequence >= first && row.sequence <= latest)
    if (nextCursor === after || !sameEvents(known, overlap) ||
        (!active(current) && nextCursor > latest)) throw new Error('Inconsistent event page')
  }
  return { ...current, events: append(current.events, events), eventsStale: false,
    ahead: ahead && nextCursor < cursor(ahead) ? ahead : undefined }
}

type Review = Pick<Control, 'verb' | 'version'>
type Read = (source: 'detail' | 'events' | Review) => Promise<void>

export function useRunDetail({ id, csrf, sessionSignal, loseAccess, neverSent }: DetailAccess) {
  const [view, setView] = useState(initial)
  const [busy, setBusy] = useState(false)
  const reader = useRef<Read>(null)

  useLayoutEffect(() => {
    const path = `/api/runs/${id}`
    const controller = new AbortController()
    const signal = AbortSignal.any([sessionSignal, controller.signal])
    const cleanup = neverSent.current
    let current: View = { ...initial, ...restoreControl(id, cleanup) }
    let pending = false
    let timer: number | undefined
    function publish(next: View) {
      current = next
      setView(next)
    }

    async function submit(review: Review) {
      const verified = actionable(current)
      if (!verified || !allows(verified, review.verb) || current.run?.version !== review.version) return
      let command: PendingControl
      try {
        command = rememberControl(current.run, review.verb, cleanup)
      } catch {
        publish({ ...current, storageFailed: true })
        return
      }
      publish({ ...current, pendingControl: command, refused: false })
      const result = await sendControl(command, csrf, signal).catch(() => undefined)
      if (signal.aborted || !result) return
      if (result.refused) {
        // Keep exact proof across failed removal/readback and re-unlock. A
        // refused command cannot be reconciled by waiting for a worker ACK.
        cleanup.set(id, command)
        const { pendingControl, storageFailed } = restoreControl(id, cleanup)
        if (result.status !== 403) publish({ ...current, pendingControl, storageFailed, refused: true })
      }
      if (result.status === 401 || result.status === 403) {
        controller.abort()
        loseAccess(result.status)
      }
    }

    // Reads and confirmations share one slot. Only an explicit review can submit;
    // all paths back from submission reconcile via the ordinary detail reader.
    // The reader owns errors, slot release and rescheduling; synchronous UI and
    // timer callbacks only start the work.
    const read: Read = async source => {
      if (signal.aborted || pending) return
      clearTimeout(timer)
      pending = true
      setBusy(true)
      let readingEvents = source === 'events'
      try {
        if (typeof source === 'object') {
          await submit(source)
          if (signal.aborted || current.storageFailed) return
        }
        if (!readingEvents) {
          const response = await readRunResponse(path, signal)
          const data = snapshot.parse(await response.json())
          if (signal.aborted) return
          if (data.run.id !== id) throw new Error('Different run')
          // A poll cannot upgrade a read-only detail into a control fixture.
          const limit = response.headers.get(controlLimit.header)
          const controlsUnavailable = current.controlsUnavailable || limit === controlLimit.value
          if ((limit !== null && limit !== controlLimit.value) || (controlsUnavailable && data.controls)) {
            throw new Error('Inconsistent control capability')
          }
          const next = await acceptSnapshot(current, data, signal, cleanup)
          if (signal.aborted) return
          // Evidence is optional and never a capability. Reject it independently
          // so a malformed or wrong-run worker projection can't hide local history.
          const omega = omegaSnapshot.safeParse(data.omega).data
          if (limit === controlLimit.value && data.run.status === 'Acknowledged' && data.run.version === 2 &&
              omega?.runId === id) next.omega = omega
          publish({ ...next, controlsUnavailable })
          if (!active(current)) return
          readingEvents = true
        }
        const after = cursor(current.events)
        const data = page.parse(await readRunJson(`${path}/events?cursor=${after}`, signal))
        if (signal.aborted) return
        if (data.runId !== id) throw new Error('Different run')
        publish(acceptPage(current, data))
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof Response && (error.status === 401 || error.status === 403)) {
          controller.abort()
          loseAccess(error.status)
        } else if (error instanceof Response && error.status === 404) {
          publish({ ...current, problem: 'missing' })
        } else {
          publish(readingEvents ? { ...current, eventsStale: true } : { ...current, problem: 'unavailable' })
        }
      } finally {
        pending = false
        if (!signal.aborted) {
          setBusy(false)
          if (active(current) && current.problem !== 'missing') {
            timer = window.setTimeout(() => { void read('detail') }, 2000)
          }
        }
      }
    }
    reader.current = read
    if (current.pendingControl) publish(current)
    return () => {
      reader.current = null
      clearTimeout(timer)
      controller.abort()
    }
  }, [id, csrf, loseAccess, sessionSignal, neverSent])

  // Wait for passive mount (including Strict Mode's replay), but tear down
  // synchronously in the layout cleanup before a new route can publish.
  useEffect(() => {
    const read = reader.current
    queueMicrotask(() => { if (reader.current === read) void read?.('detail') })
  }, [id, csrf, loseAccess, sessionSignal, neverSent])

  return { ...view, busy, behind: !!view.ahead, active: active(view), verified: actionable(view),
    confirm: (review: Review) => { void reader.current?.(review) },
    retry: () => { void reader.current?.('detail') },
    more: () => { void reader.current?.('events') } }
}
