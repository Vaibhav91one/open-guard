import { useCallback, useLayoutEffect, useRef, useState, type FormEvent, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { listSize, maxCostCents, maxMinutes, target, type Run, type StartRun } from '../../server/src/run-contract'
import { Button } from './components/ui/button'
import { useRuns, type RunAccess } from './useRuns'
import { cost, RunFacts, RunStatus, RunTime } from './RunFacts'
import { RunLink } from './RunLink'
import { LocalStatus } from './LocalStatus'

export type { RunAccess }
type Limits = StartRun['limits']
const holdMessage = {
  checking: 'Checking the ledger for your last start…',
  missing: 'No receipt yet for your last start. It may still arrive. New starts are on hold. Retry only checks the ledger.',
  unverified: 'Could not verify the last start. New starts are on hold. Retry only checks the ledger.',
  requested: 'Acknowledgment unknown. New starts are on hold. Refresh to check the ledger.',
  storage: 'Could not verify tab storage. New starts are on hold. Retry checks storage and the ledger.',
  unsaved: 'Could not save the start in this tab. Nothing was sent. Retry checks tab storage and the ledger.',
}

function RunRow({ run, ref }: { run: Run; ref: Ref<HTMLLIElement> }) {
  return <li ref={ref}>
    <details>
      <summary>
        <RunStatus run={run} />
        <RunTime value={run.createdAt} />
      </summary>
      <RunFacts run={run} />
    </details>
    <RunLink id={run.id}>View run<span className="sr-only"> with ID {run.id}</span></RunLink>
  </li>
}

export function Runs(access: RunAccess) {
  const { runs, stale, busy, hold, message, refresh, start } = useRuns(access)
  const retry = stale || (hold && hold !== 'requested')
  const recentTitle = useRef<HTMLHeadingElement>(null)
  // Check focus just before a keyed row is removed, not when the poll starts.
  // The heading ref is already detached if the whole view is leaving.
  const rowRef = useCallback((row: HTMLLIElement | null) => {
    if (!row) return
    return () => {
      if (row.contains(document.activeElement) && !document.hidden && document.hasFocus() && !document.querySelector('dialog[open]')) {
        recentTitle.current?.focus()
      }
    }
  }, [])
  const [stacked, setStacked] = useState(false)
  useLayoutEffect(() => {
    // Match the dashboard's container query, including root CSS zoom. Move
    // one keyed form in the DOM so reading and Tab order agree at both sizes.
    const root = document.getElementById('root')
    if (!root) return
    const update = () => setStacked(root.clientWidth <= 999)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(root)
    return () => observer.disconnect()
  }, [])

  const form = <section key="start" className="start" aria-labelledby="start-title">
    <h2 id="start-title">Start a run</h2>
    <p className="target"><code>{target.fork}</code> · <code>{target.base}</code></p>
    <p>Local echo only. No repository access, model charges or changes. One fix maximum.</p>
    <LimitsForm disabled={busy || stale || !runs || !!hold} start={start} />
    <p className="outcome" aria-live="polite" aria-atomic="true">{message}</p>
  </section>
  return <div className="dashboard runs">
    {stacked && form}
    <LocalStatus />
    <section className="recent" aria-labelledby="recent-title">
      <div className="run-heading">
        <h2 id="recent-title" ref={recentTitle} tabIndex={-1}>Recent runs</h2>
        <button aria-disabled={busy} onClick={() => { if (!busy) void refresh() }}>{retry ? 'Retry' : 'Refresh list'}</button>
      </div>
      {stale && <p role="alert" data-state="blocked">{runs ? 'This list may be out of date. Retry before starting.' : 'Could not load recent runs. Try again.'}</p>}
      {!runs && !stale && <div className="skeleton" aria-live="polite">Loading recent runs…</div>}
      {hold && <p aria-live="polite" data-state="unknown">{holdMessage[hold]}</p>}
      {runs?.length === 0 && !stale && !hold && <div className="empty">
        <h3 id="empty-title">No runs yet.</h3>
        <p>Review your limits to start a local echo.</p>
      </div>}
      {runs && runs.length > 0 && <>
        <ol>{runs.map(run => <RunRow key={run.id} run={run} ref={rowRef} />)}</ol>
        {runs.length === listSize && <p>Showing the latest {listSize} runs.</p>}
      </>}
    </section>
    {!stacked && form}
  </div>
}

function LimitsForm({ disabled, start }: { disabled: boolean; start: (limits: Limits) => void }) {
  const [time, setTime] = useState('')
  const [amount, setAmount] = useState('')
  const [reviewed, setReviewed] = useState(false)
  const [draft, setDraft] = useState<Limits | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const minutes = /^\d+$/.test(time) ? Number(time) : 0
  const [whole, fraction = ''] = amount.split('.')
  const costCents = /^(?:\d+|\d*\.\d{1,2})$/.test(amount) ? Number(whole) * 100 + Number(fraction.padEnd(2, '0')) : 0
  const validTime = minutes >= 1 && minutes <= maxMinutes
  const validCost = costCents >= 1 && costCents <= maxCostCents

  function review(event: FormEvent) {
    event.preventDefault()
    if (disabled) return
    setReviewed(true)
    if (!validTime || !validCost) {
      document.getElementById(!validTime ? 'minutes' : 'cost')?.focus()
      return
    }
    setDraft({ minutes, costCents, maxFixes: 1 })
  }

  function close() {
    setDraft(null)
    queueMicrotask(() => trigger.current?.focus())
  }

  return <>
    <form onSubmit={review} noValidate autoComplete="off">
      <div className="limits">
        <div>
          <label htmlFor="minutes">Time limit (minutes)</label>
          <input id="minutes" inputMode="numeric" required maxLength={4} value={time} onChange={e => setTime(e.target.value)}
            aria-invalid={reviewed && !validTime} aria-describedby="time-help" />
          <p id="time-help">{reviewed && !validTime ? 'Enter ' : ''}1–{maxMinutes} whole minutes</p>
        </div>
        <div>
          <label htmlFor="cost">Cost limit (USD)</label>
          <input id="cost" inputMode="decimal" required maxLength={6} value={amount} onChange={e => setAmount(e.target.value)}
            aria-invalid={reviewed && !validCost} aria-describedby="cost-help" />
          <p id="cost-help">{reviewed && !validCost ? 'Enter ' : ''}$0.01–{cost(maxCostCents)} with up to two decimal places</p>
        </div>
      </div>
      <Button type="submit" ref={trigger} aria-disabled={disabled} aria-haspopup="dialog">Review limits</Button>
    </form>
    {draft && <Confirm limits={draft} back={close} confirm={() => {
      close()
      if (!disabled) start(draft)
    }} />}
  </>
}

function Confirm({ limits, back, confirm }: { limits: Limits; back: () => void; confirm: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  // Moving the form across the breakpoint would take a nested dialog out of the modal top layer.
  return createPortal(<dialog className="confirm" ref={ref} aria-labelledby="confirm-title" aria-describedby="consequence"
    onCancel={event => { event.preventDefault(); back() }}>
    <h2 id="confirm-title">Start this run?</h2>
    <p id="consequence">Send one local echo. No repository will be read or changed.</p>
    <dl className="snapshot">
      <div><dt>Target</dt><dd><code>{target.fork} · {target.base}</code></dd></div>
      <div><dt>Time limit</dt><dd>{limits.minutes} min</dd></div>
      <div><dt>Cost limit</dt><dd>{cost(limits.costCents)}</dd></div>
      <div><dt>Max fixes</dt><dd>{limits.maxFixes}</dd></div>
    </dl>
    <div className="confirm-actions"><button onClick={back}>Back</button><Button onClick={confirm}>Start run</Button></div>
  </dialog>, document.querySelector('main') ?? document.body)
}
