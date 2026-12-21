import { useLayoutEffect, useRef, useState } from 'react'
import type { RunAccess } from './useRuns'
import { confirmReceipt, markConflict, matches, readFix, release, remember, restore, sameCandidate, sameRevision,
  type Fix, type Pending, type Receipt } from './fixRequest'

export type FixAccess = Pick<RunAccess, 'csrf' | 'sessionSignal' | 'loseAccess'> & { runId: string; fixId: string }
type Review = { fix: Fix; choice: Pending['choice']; reason: string }
type View = {
  fix?: Fix; pending?: Pending; conflict?: Pending; busy: boolean; stale?: boolean; storageFailed?: boolean; message?: string
}
const changed = 'The revision or decision changed. Review the refreshed diff and gate before deciding.'
const status = (error: unknown) => error instanceof Response ? error.status : 0
export const fresh = (fix: Fix) => fix.gate.kind !== 'blocked' && performance.now() < fix.deadline

function recorded(fix: Fix, receipt: Receipt): Fix {
  if (sameRevision(fix, receipt)) return { ...fix, receipt }
  return { ...fix, historicalReceipt: receipt }
}

export function useFixReview({ runId, fixId, sessionSignal, csrf, loseAccess }: FixAccess) {
  const [view, setView] = useState<View>({ busy: true })
  const action = useRef<(review?: Review) => void>(null)
  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, sessionSignal])
    let current: View = { busy: false }
    let timer: number | undefined
    function publish(update: Partial<View>) {
      current = { ...current, ...update }
      setView(current)
    }
    function denied(error: unknown) {
      if (signal.aborted) return true
      const code = status(error)
      if (code !== 401 && code !== 403) return false
      controller.abort()
      loseAccess(code)
      return true
    }
    function clear(pending: Pending) {
      try {
        release(pending)
        publish({ pending: undefined, conflict: undefined, storageFailed: false })
      } catch { publish({ storageFailed: true }) }
    }
    async function submit({ fix, choice, reason }: Review) {
      let pending: Pending
      try { pending = remember(fix, choice) } catch {
        publish({ storageFailed: true })
        return
      }
      publish({ pending })
      try {
        const receipt = await confirmReceipt(pending, signal, { reason, csrf })
        if (signal.aborted) return
        clear(pending)
        publish({ fix: recorded(fix, receipt) })
      } catch (error) {
        if (signal.aborted) return
        if (status(error) === 409) {
          publish({ pending: undefined, conflict: pending })
          try { markConflict(pending) } catch { publish({ storageFailed: true }) }
        } else if ([401, 403, 422].includes(status(error))) {
          clear(pending)
          if (!denied(error)) publish({ message: 'Check your reason and review again.' })
        } else if (status(error) === 429) publish({ message: 'Too many requests. Wait before checking again.' })
      }
    }

    async function refresh() {
      const prior = current.fix
      const next = await readFix(runId, fixId, signal, prior)
      if (signal.aborted) return
      const { pending, conflict } = current
      const saved = next.receipt ?? next.historicalReceipt
      if (conflict) {
        // Even after a remount, a replayed pass cannot reopen this binding.
        if (!sameCandidate(conflict, next) || next.version < conflict.version) throw new Error('Inconsistent review')
        if (saved || (next.version > conflict.version && fresh(next))) clear(conflict)
      } else if (pending) {
        if (saved && !matches(pending, saved)) throw new Error('Competing decision')
        if (saved) clear(pending)
      }
      publish({ fix: next, stale: false, message: !current.conflict && (conflict || (prior && prior.version !== next.version)) ? changed : current.message })
      clearTimeout(timer)
      if (fresh(next)) timer = window.setTimeout(() => {
        if (!signal.aborted) publish({}) // Re-render at the server's evidence boundary.
      }, Math.ceil(next.deadline - performance.now()))
    }

    async function reconcile(pending: Pending) {
      const receipt = await confirmReceipt(pending, signal)
      if (signal.aborted) return
      const fix = current.fix
      if (!fix || fix.head !== receipt.head || fix.intentId !== receipt.intentId || fix.version < receipt.version) return
      clear(pending)
      publish({ fix: recorded(fix, receipt) })
    }

    // One synchronous slot for reads and writes. Focus, reload and recovery
    // can only enter the read branch; a confirmation pins the rendered object.
    async function run(review?: Review) {
      if (signal.aborted || current.busy) return
      if (review && (review.fix !== current.fix || current.pending || current.conflict || current.stale || current.storageFailed ||
          review.fix.receipt || review.fix.historicalReceipt ||
          (review.choice === 'approve' && (review.fix.gate.kind !== 'passed' || !fresh(review.fix))))) return
      publish({ busy: true, message: undefined })
      try {
        if (review) await submit(review)
        else if (!current.pending && !current.conflict) {
          try {
            const held = restore(runId, fixId)
            publish(held?.conflicted ? { conflict: held } : { pending: held, storageFailed: false })
          } catch { publish({ storageFailed: true }) }
        }
        if (signal.aborted) return
        if (!current.fix || !current.pending) await refresh()
        if (signal.aborted || !current.pending || current.storageFailed) return
        try { await reconcile(current.pending) } catch (error) {
          if (denied(error)) return
          if (status(error) === 409) await refresh()
        }
      } catch (error) {
        if (!denied(error)) publish({ stale: true })
      } finally {
        if (!signal.aborted) publish({ busy: false })
      }
    }
    const focus = () => { if (!document.hidden) void run() }
    action.current = run
    queueMicrotask(() => { void run() })
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', focus)
    return () => {
      action.current = null
      controller.abort()
      clearTimeout(timer)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [runId, fixId, sessionSignal, csrf, loseAccess])
  return { ...view, refresh: () => action.current?.(), submit: (review: Review) => action.current?.(review) }
}
