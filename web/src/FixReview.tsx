import { useLayoutEffect, useRef, useState } from 'react'
import { decision } from '../../server/src/fix-review-contract'
import { Button } from './components/ui/button'
import { readFixes, type Fix, type FixRow, type Pending, type Receipt } from './fixRequest'
import { RunTime } from './RunFacts'
import { RunLink } from './RunLink'
import { fresh, useFixReview, type FixAccess } from './useFixReview'

const verdict = { passed: 'Passed', red: 'Failed', blocked: 'Unavailable' }
const choiceLabel = { approve: 'Approve', reject: 'Reject' }

function recover(button: HTMLButtonElement | null) {
  if (!button) return
  return () => {
    if (document.activeElement === button) document.getElementById('runs')?.focus()
  }
}

export function FixList({ runId, sessionSignal, loseAccess }: Omit<FixAccess, 'fixId' | 'csrf'>) {
  const [fix, setFix] = useState<FixRow>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useLayoutEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([sessionSignal, controller.signal])
    queueMicrotask(async () => {
      if (signal.aborted) return
      try {
        const result = await readFixes(runId, signal)
        if (!signal.aborted) {
          setFix(result)
          setFailed(false)
        }
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof Response && [401, 403].includes(error.status)) loseAccess(error.status)
        else setFailed(true)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    })
    return () => controller.abort()
  }, [runId, sessionSignal, loseAccess, attempt])
  return <section className="fix-list" aria-labelledby="fixes-title">
    <h2 id="fixes-title">Fixes</h2>
    {failed ? <div className="run-heading">
      <p role="alert">Could not load fixes.</p>
      <button ref={recover} aria-disabled={loading} onClick={() => {
        if (loading) return
        setLoading(true)
        setAttempt(attempt + 1)
      }}>Retry fixes</button>
    </div> : loading ? <p role="status">Loading fixes…</p> : !fix ? <p>No fixes yet.</p> :
      <ul><li className="run-heading">
        <div>
          <p>Version {fix.version} · <code>{fix.head}</code></p>
          <p className="event-meta">Synthetic candidate · Gate at last read: {verdict[fix.gate.kind]}
            {fix.historicalReceipt ? ` · Decision on version ${fix.historicalReceipt.version}` : fix.choice && ' · Decision on file'}</p>
        </div>
        <RunLink id={runId} fix={fix.fixId}>Open fix review</RunLink>
      </li></ul>}
  </section>
}

type Choice = Pending['choice']
function Confirmation({ fix, choice, busy, cancel, confirm }: {
  fix: Fix; choice: Choice; busy: boolean; cancel: () => void; confirm: (reason: string) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [invalid, setInvalid] = useState(false)
  const reject = choice === 'reject'
  useLayoutEffect(() => {
    const dialog = modal.current!
    const opener = document.activeElement
    const heading = document.getElementById('runs')
    dialog.showModal()
    dialog.querySelector('button')?.focus()
    return () => {
      dialog.close()
      queueMicrotask(() => {
        if (dialog.isConnected || document.activeElement !== document.body) return
        if (opener instanceof HTMLButtonElement && opener.isConnected && !opener.disabled) opener.focus()
        else if (heading?.isConnected) heading.focus()
      })
    }
  }, [])
  function submit() {
    if (busy) return
    const reason = decision.shape.reason.safeParse(input.current?.value.trim()).data
    if (!reason) {
      setInvalid(true)
      input.current?.focus()
    } else confirm(reason)
  }
  return <dialog className="confirm decision" ref={modal} aria-labelledby="decision-title" aria-describedby="effect"
    onCancel={event => { event.preventDefault(); cancel() }} onKeyDown={event => {
      if (event.key !== 'Tab') return
      const last = modal.current?.querySelector<HTMLButtonElement>('button:last-child')
      if (event.shiftKey && event.target === input.current) { event.preventDefault(); last?.focus() }
      if (!event.shiftKey && event.target === last) { event.preventDefault(); input.current?.focus() }
    }}>
    <h2 id="decision-title">{choiceLabel[choice]} <code>{fix.head}</code>?</h2>
    <p id="effect">Version {fix.version} · Intent {fix.intentId}. This records one local decision. Nothing is merged, published or deleted.</p>
    <label htmlFor="decision-reason">Reason (required)</label>
    <input id="decision-reason" ref={input} autoComplete="off" spellCheck={false} required maxLength={160}
      aria-invalid={invalid} aria-describedby="reason-help" onChange={() => setInvalid(false)} />
    <p id="reason-help" className="event-meta" role={invalid ? 'alert' : undefined} data-state={invalid ? 'blocked' : undefined}>
      {invalid ? "Include a letter or number. Use only letters, numbers, spaces and . , ; : ' ( ) / -" : 'Up to 160 characters. Do not include secrets.'}
    </p>
    <div className="confirm-actions mt-4">
      {reject ? <Button onClick={cancel}>Keep fix</Button> : <button onClick={cancel}>Back</button>}
      {reject ? <button className="destructive" aria-disabled={busy} onClick={submit}>Reject {fix.head}</button> :
        <Button aria-disabled={busy} onClick={submit}>Approve {fix.head}</Button>}
    </div>
  </dialog>
}

function Diff({ fix }: { fix: Fix }) {
  const { packageName, fromVersion, toVersion, fork, baseRef, baseSha, patchDigest } = fix.patch
  const diff = useRef<HTMLPreElement>(null)
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    const box = diff.current!
    const measure = () => setOverflow(box.scrollHeight > box.clientHeight)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(box)
    observer.observe(box.firstElementChild!)
    return () => observer.disconnect()
  }, [packageName, fromVersion, toVersion])
  return <section aria-labelledby="change-title">
    <h2 id="change-title">Synthetic dependency change</h2>
    <dl className="fix-versions">
      <div><dt>Before</dt><dd><code>{fromVersion}</code></dd></div>
      <div><dt>After</dt><dd><code>{toVersion}</code></dd></div>
    </dl>
    <p>Version {fix.version} · Intent {fix.intentId}</p>
    <p className="run-id">Head <code>{fix.head}</code></p>
    <p className="event-meta">{fork} / {baseRef}</p>
    {overflow && <p id="diff-help" className="event-meta">Scroll the diff with arrow keys or swipe to see both lines.</p>}
    <pre ref={diff} aria-label="Dependency diff" aria-describedby={overflow ? 'diff-help' : undefined} role="region" tabIndex={0}><code><span data-state="blocked">{`- ${packageName}@${fromVersion}`}</span>{'\n'}<span data-state="ready">{`+ ${packageName}@${toVersion}`}</span></code></pre>
    <p className="run-id">Base <code>{baseSha}</code></p>
    <p className="run-id">Patch digest <code>{patchDigest}</code></p>
  </section>
}

function Recorded({ receipt, historical }: { receipt: Receipt; historical: boolean }) {
  return <>
    <strong>Decision recorded: {receipt.choice === 'reject' ? 'Rejected' : 'Approved'}.</strong>{' '}
    Version {receipt.version} · <code>{receipt.head}</code> · Intent {receipt.intentId} ·{' '}
    <RunTime value={new Date(receipt.decidedAtMs).toISOString()} />
    {historical && ' This earlier decision is final. No second decision is available.'}
  </>
}

type View = ReturnType<typeof useFixReview>
function Actions({ view, fix, passing }: { view: View; fix: Fix; passing: boolean }) {
  const [choice, setChoice] = useState<Choice>()
  const open = (choice: Choice) => (event: React.MouseEvent<HTMLButtonElement>) => {
    if (view.busy || (choice === 'approve' && !passing)) return
    event.currentTarget.focus()
    setChoice(choice)
  }
  return <>
    <div className="control-actions mt-4">
      {passing ? <Button ref={recover} aria-haspopup="dialog" aria-disabled={view.busy} onClick={open('approve')}>Approve</Button> :
        <Button ref={recover} aria-disabled={view.busy} onClick={view.refresh}>Recheck gate</Button>}
      <button ref={recover} className="destructive" aria-haspopup="dialog" aria-disabled={view.busy} onClick={open('reject')}>Reject</button>
      {passing ? <button ref={recover} aria-disabled={view.busy} onClick={view.refresh}>Recheck gate</button> :
        <button disabled aria-describedby="gate-reason">Approve</button>}
    </div>
    {choice && <Confirmation fix={fix} choice={choice} busy={view.busy} cancel={() => setChoice(undefined)}
      confirm={reason => { setChoice(undefined); view.submit({ fix, choice, reason }) }} />}
  </>
}

function Gate({ view, fix }: { view: View; fix: Fix }) {
  const { gate } = fix
  const current = !view.stale && !view.conflict && fresh(fix)
  const passing = current && gate.kind === 'passed'
  const reason = view.conflict ? `Decision conflict on version ${view.conflict.version}.` :
    view.stale ? 'Details may be out of date. Refresh before deciding.' :
    gate.kind === 'blocked' ? 'No verified gate for this exact revision. Approval is blocked.' :
    !current ? 'Freshness cannot be confirmed. Approval is blocked.' :
    passing ? 'The analysis passed for this exact revision.' : 'The analysis failed for this revision. Approval is blocked.'
  const receipt = fix.receipt ?? fix.historicalReceipt
  const closed = receipt || view.pending || view.conflict || view.storageFailed
  return <section className="run-controls" aria-labelledby="gate-title">
    <h2 id="gate-title">Candidate quality gate</h2>
    <p><strong data-state={passing ? 'ready' : 'blocked'}>{current ? verdict[gate.kind] : 'Unavailable'}</strong> · Version {fix.version}</p>
    <p id="gate-reason">{reason}</p>
    {gate.kind !== 'blocked' && <p className="event-meta">{gate.analysis.analysisId} · Observed{' '}
      <RunTime value={new Date(gate.observedAtMs).toISOString()} /></p>}
    <p role="status" aria-atomic="true" data-state={view.pending ? 'unknown' : undefined}>
      {view.pending ? `${choiceLabel[view.pending.choice]} version ${view.pending.version}: Requested. Waiting for an exact receipt. Do not repeat this request.` :
        receipt ? <Recorded receipt={receipt} historical={!!fix.historicalReceipt} /> :
          view.conflict ? 'Decisions are on hold. Recheck for an exact receipt or a newer review version with fresh, verified gate evidence. A newer version alone is not enough when the gate is unavailable.' :
            view.busy && 'Refreshing review…'}
    </p>
    {!closed && !view.stale && <Actions key={`${fix.version}:${passing}`} view={view} fix={fix} passing={passing} />}
    {closed && !view.stale && <Button ref={recover} aria-disabled={view.busy} onClick={view.refresh}>
      {view.pending ? 'Check receipt' : view.storageFailed && !view.conflict ? 'Retry' : 'Recheck gate'}
    </Button>}
    <p className="event-meta">Recheck only reads the saved review. Decisions stay local. Nothing is merged or published.</p>
  </section>
}

export function FixReview(access: FixAccess) {
  const view = useFixReview(access)
  const { fix, stale, busy, message, storageFailed } = view
  return <div className="run-detail fix-review">
    <RunLink id={access.runId}>Back to run</RunLink>
    <p className="run-id mb-4">Run <code>{access.runId}</code></p>
    {message && <p className="mb-4" role="alert">{message}</p>}
    {storageFailed && <p role="alert" data-state="blocked">Could not verify tab storage. Decisions are on hold.</p>}
    {stale && <div className="flex flex-wrap items-center justify-between gap-2">
      <p role="alert" data-state="blocked">Could not verify the fix review. {view.pending && 'Decision requested, not confirmed.'}</p>
      <Button ref={recover} aria-disabled={busy} onClick={view.refresh}>{view.conflict ? 'Recheck gate' : 'Retry'}</Button>
    </div>}
    {!fix && !stale && <p className="skeleton" role="status">Loading the diff and gate…</p>}
    {fix && <div className="dashboard"><Diff fix={fix} /><Gate view={view} fix={fix} /></div>}
  </div>
}
