import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { listSize, runList, runView, startRun, target, type Run, type StartRun } from '../../server/src/run-contract'

export type RunAccess = {
  csrf: string
  loseAccess: (status: number) => void
  sessionSignal: AbortSignal
  cleanupKey: RefObject<string | null>
}

export const options = { cache: 'no-store', credentials: 'same-origin', redirect: 'error' } as const
const feedback = {
  Acknowledged: 'Local echo acknowledged. No repository work was performed.',
  Blocked: 'Blocked. The local echo adapter is unavailable. Nothing was sent.',
}

type Hold = 'storage' | 'unsaved' | 'checking' | 'missing' | 'unverified' | 'requested'
type Pending = { replayKey: string; input?: StartRun; known?: Run; conflict?: boolean }
const marker = 'open-guard:pending-start'

// Only the UUID survives a reload. Never replace an outstanding marker,
// even if storage changed since the last read.
function restore(pending: Pending | null): Pending | null {
  const saved = sessionStorage.getItem(marker)
  const replayKey = saved === null ? null : startRun.shape.replayKey.parse(saved)
  if (pending && replayKey !== pending.replayKey) throw new Error('Start identity changed')
  return replayKey === null ? null : pending ?? { replayKey }
}

function remember(limits: StartRun['limits'], cleanupKey: RunAccess['cleanupKey']) {
  if (restore(null)) throw new Error('Outstanding start')
  const input = startRun.parse({ ...target, limits, replayKey: crypto.randomUUID() })
  // The write may succeed even if verification fails. This proof is only in
  // memory and must be dropped before fetch, not when its response arrives.
  cleanupKey.current = input.replayKey
  sessionStorage.setItem(marker, input.replayKey)
  if (sessionStorage.getItem(marker) !== input.replayKey) throw new Error('Start not saved')
  cleanupKey.current = null
  return input
}

// Only a never-sent candidate, a proven refusal or a reconciled receipt can
// authorize cleanup. Keep that proof across failed removal or readback, not reload.
function release(cleanupKey: RunAccess['cleanupKey']) {
  if (!cleanupKey.current) return true
  try {
    const saved = sessionStorage.getItem(marker)
    if (saved !== null) {
      if (saved !== cleanupKey.current) return false
      sessionStorage.removeItem(marker)
      if (sessionStorage.getItem(marker) !== null) return false
    }
    cleanupKey.current = null
    return true
  } catch {
    return false
  }
}

function matches(run: Run, input: StartRun) {
  return run.replayKey === input.replayKey && run.limits.minutes === input.limits.minutes &&
    run.limits.costCents === input.limits.costCents // fork, base and fix cap are literals in both schemas
}

// Both identities and the original snapshot are immutable. Only a newer
// version can advance Requested, and neither terminal state can be undone.
export function checkRow(run: Run, previous: Run[], pending?: Pending | null) {
  if (pending?.input && run.replayKey === pending.replayKey && !matches(run, pending.input)) {
    throw new Error('Different start')
  }
  for (const prior of pending?.known ? [...previous, pending.known] : previous) {
    if (run.id !== prior.id && run.replayKey !== prior.replayKey) continue
    if (run.id !== prior.id || !matches(run, prior) || run.createdAt !== prior.createdAt || run.version < prior.version ||
        (run.status !== prior.status && (prior.status !== 'Requested' || run.version === prior.version))) {
      throw new Error('Inconsistent run')
    }
  }
}

export async function readRunResponse(path: string, signal: AbortSignal) {
  const response = await fetch(path, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
  if (response.status !== 200) throw response
  return response
}

export async function readRunJson(path: string, signal: AbortSignal): Promise<unknown> {
  return (await readRunResponse(path, signal)).json()
}

async function read(signal: AbortSignal, replayKey?: string) {
  const path = replayKey ? `/api/runs?replayKey=${replayKey}` : '/api/runs'
  const { runs } = runList.parse(await readRunJson(path, signal))
  if (replayKey && (runs.length > 1 || runs.some(row => row.replayKey !== replayKey))) {
    throw new Error('Invalid receipt')
  }
  return runs
}

async function send(signal: AbortSignal, input: StartRun, csrf: string, previous: Run[]) {
  const response = await fetch('/api/runs', {
    ...options, method: 'POST', body: JSON.stringify(input), signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
  })
  if (response.status !== 201 && response.status !== 503) return response.status
  const run = runView.parse(await response.json())
  if (!matches(run, input) || (run.status === 'Acknowledged') !== (response.status === 201)) {
    throw new Error('Unconfirmed start')
  }
  checkRow(run, previous)
  return run
}

export function useRuns({ csrf, loseAccess, sessionSignal, cleanupKey }: RunAccess) {
  const [runs, setRuns] = useState<Run[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [message, setMessage] = useState('')
  const [issue, setIssue] = useState<Hold | null>(null)
  const pending = useRef<Pending | null>(null)
  const inFlight = useRef<AbortController | null>(null)

  // Only an explicit confirmation supplies limits. Reload, unlock and Retry
  // share the read path and can never dispatch a start.
  const sync = useCallback(async (previous: Run[], limits?: StartRun['limits']) => {
    if (sessionSignal.aborted || inFlight.current || (limits && (pending.current || cleanupKey.current))) return
    const operation = new AbortController()
    const signal = AbortSignal.any([sessionSignal, operation.signal])
    inFlight.current = operation
    setBusy(true)
    let listed = false
    let storageFailed = false
    try {
      if (limits) {
        let input: StartRun
        try {
          input = remember(limits, cleanupKey)
        } catch {
          setMessage('')
          return setIssue('unsaved')
        }
        pending.current = { replayKey: input.replayKey, input }
        setMessage('Requested. Waiting for the local echo worker…')
        const result = await send(signal, input, csrf, previous).catch(() => null)
        // An abort only ends our interest in the response, not the server's work.
        if (signal.aborted) return
        setMessage('')
        if (result === 403 || result === 422) {
          // Runs rejects locality/CSRF and invalid input before reservation.
          cleanupKey.current = input.replayKey
          pending.current = null
          storageFailed = !release(cleanupKey)
          if (result === 403) return loseAccess(result)
          setMessage('Check the time and cost limits and review again.')
        } else if (result === 409) {
          // A conflicting key may already name a different run. Read its actual
          // state, without treating it as confirmation of this submission.
          pending.current = { replayKey: input.replayKey, conflict: true }
          setMessage('A start conflicts with the ledger. Review the latest runs.')
        } else if (result && typeof result === 'object') pending.current.known = result
        if (result === 401) return loseAccess(result)
      } else {
        try {
          if (release(cleanupKey)) pending.current = restore(pending.current)
          else storageFailed = true
        } catch {
          storageFailed = true
        }
      }

      const request = pending.current
      if (request) setIssue('checking')
      const next = await read(signal)
      if (signal.aborted) return
      for (const run of next) checkRow(run, previous, request)
      if (next.length < listSize && previous.some(prior =>
        prior.replayKey !== request?.replayKey && !next.some(row => row.id === prior.id))) {
        throw new Error('Stale list')
      }
      // Commit a healthy list independently of the outcome of the exact read.
      setRuns(next)
      setStale(false)
      listed = true
      if (storageFailed) return setIssue('storage')
      if (!request) return setIssue(null)

      let receipt = next.find(row => row.replayKey === request.replayKey)
      if (!receipt) {
        const exact = await read(signal, request.replayKey)
        if (signal.aborted) return
        receipt = exact[0]
        if (receipt) checkRow(receipt, [...previous, ...next], request)
      }
      if (!receipt && (!request.conflict || request.known)) return setIssue('missing')
      request.known = receipt
      if (receipt?.status === 'Requested') return setIssue('requested')
      cleanupKey.current = request.replayKey
      pending.current = null
      setIssue(release(cleanupKey) ? null : 'storage')
      if (receipt && !request.conflict) setMessage(feedback[receipt.status])
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof Response && (error.status === 401 || error.status === 403)) return loseAccess(error.status)
      if (!listed) setStale(true)
      if (storageFailed) setIssue('storage')
      else if (pending.current) setIssue('unverified')
    } finally {
      if (inFlight.current === operation) {
        inFlight.current = null
        if (!signal.aborted) setBusy(false)
      }
    }
  }, [csrf, loseAccess, sessionSignal, cleanupKey])

  useEffect(() => {
    let active = true
    queueMicrotask(() => { if (active) void sync([]) })
    return () => { active = false }
  }, [sync])

  useLayoutEffect(() => () => {
    inFlight.current?.abort()
    inFlight.current = null
  }, [sync])

  useLayoutEffect(() => {
    if (busy) return
    const timer = window.setInterval(() => {
      if (!document.hidden && !document.querySelector('dialog[open]')) void sync(runs ?? [])
    }, 10_000)
    return () => clearInterval(timer)
  }, [busy, runs, sync])

  const hold = issue ?? (runs?.some(run => run.status === 'Requested') ? 'requested' : null)
  return {
    runs, busy, stale, hold, message,
    refresh: () => sync(runs ?? []),
    start: (limits: StartRun['limits']) => { if (runs && !busy && !stale && !hold) void sync(runs, limits) },
  }
}
