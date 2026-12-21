import { useLayoutEffect, useRef, useState } from 'react'
import { allows, verbs, type Control } from '../../server/src/control'
import { Button } from './components/ui/button'
import type { useRunDetail } from './useRunDetail'

type Detail = ReturnType<typeof useRunDetail>
type Verb = Control['verb']
const label = { pause: 'Pause', resume: 'Resume', cancel: 'Cancel' }
const consequence = {
  pause: 'Wait for the worker to confirm the pause before stepping away.',
  resume: 'Continue this run from its saved state.',
  cancel: 'Stop this run permanently. Prior drafts remain. You cannot resume a cancelled run.',
}
const outcome = { pause: 'Run paused.', resume: 'Run resumed.', cancel: 'Run cancelled.' }

function Confirmation({ verb, runId, version, busy, back, submit }: {
  verb: Verb; runId: string; version: number; busy: boolean; back: () => void; submit: () => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = modal.current!
    const opener = document.activeElement
    const heading = document.getElementById('controls-title')
    dialog.showModal()
    dialog.querySelector('button')?.focus()
    return () => {
      dialog.close()
      // A poll may have retired the opener (or the entire route) during review.
      queueMicrotask(() => {
        if (dialog.isConnected || document.activeElement !== document.body) return
        if (opener instanceof HTMLButtonElement && opener.isConnected) opener.focus()
        else if (heading?.isConnected) heading.focus()
      })
    }
  }, [])
  return <dialog className="confirm" ref={modal} aria-labelledby="control-title" aria-describedby="control-effect control-run"
    onCancel={event => { event.preventDefault(); back() }}>
    <h2 id="control-title">{label[verb]} run?</h2>
    <p id="control-effect">{consequence[verb]}</p>
    <p className="run-id my-3" id="control-run">Run <code>{runId}</code> · Version {version}</p>
    <div className="confirm-actions">
      {verb === 'cancel' ? <>
        <Button onClick={back}>Keep run</Button>
        <button className="destructive" aria-disabled={busy} onClick={submit}>Cancel run</button>
      </> : <>
        <button onClick={back}>Back</button>
        <Button aria-disabled={busy} onClick={submit}>{label[verb]} run</Button>
      </>}
    </div>
  </dialog>
}

function Actions({ verified, run, busy, confirm }: Detail) {
  const [review, setReview] = useState<Verb | null>(null)
  const group = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const actions = group.current!
    return () => {
      if (actions.contains(document.activeElement)) document.getElementById('controls-title')?.focus()
    }
  }, [])
  if (!verified || !run) return null
  return <div className="control-actions" ref={group}>
    {verbs.filter(verb => allows(verified, verb)).map(verb =>
      <button key={verb} className={verb === 'cancel' ? 'destructive' : undefined} aria-haspopup="dialog"
        aria-disabled={busy} onClick={event => {
          if (busy) return
          event.currentTarget.focus()
          setReview(verb)
        }}>{label[verb]} run</button>)}
    {review && <Confirmation verb={review} runId={run.id} version={run.version} busy={busy}
      back={() => setReview(null)} submit={() => {
        if (busy) return
        setReview(null)
        confirm({ verb: review, version: run.version })
      }} />}
  </div>
}

function refreshFocus(button: HTMLButtonElement | null) {
  if (!button) return
  return () => {
    if (document.activeElement === button) document.getElementById('controls-title')?.focus()
  }
}

function UnavailableControls({ snapshot }: { snapshot: boolean }) {
  return <>
    <p>{snapshot ? 'A read-only snapshot cannot authorize a control.' : 'No current worker state has been verified for this run.'}</p>
    <p id="control-limit">Omega has no guarded control call in this build</p>
    <div className="mt-2 flex flex-wrap gap-2">
      {verbs.map(verb => <button key={verb} type="button" disabled aria-describedby="control-limit">
        {label[verb]} run
      </button>)}
    </div>
  </>
}

export function RunControls(view: Detail) {
  const { controls, controlsUnavailable, pendingControl, verified, storageFailed, problem, refused, busy, retry } = view
  if (!controls && !pendingControl && !controlsUnavailable) return null
  const last = controls?.latest
  const ended = last?.state === 'Cancelled'
  return <section className="run-controls" aria-labelledby="controls-title">
    <h2 tabIndex={-1} id="controls-title">Run controls</h2>
    {controlsUnavailable && <UnavailableControls snapshot={!!view.omega} />}
    {controls && <p>Test fixture only.</p>}
    {(controls || pendingControl) && <p role="status" aria-atomic="true" data-state={pendingControl ? 'unknown' : undefined}>
      {pendingControl ? `${label[pendingControl.verb]}: Requested. Waiting for confirmation from the worker. Do not repeat this request.`
        : <>{last?.status === 'Acknowledged' && `${outcome[last.verb]} `}
          {verified ? <>Worker state: <strong>{verified.state}</strong></> : !ended && 'Current worker state unknown.'}</>}
    </p>}
    {!controlsUnavailable && storageFailed && <p role="alert" data-state="blocked">Could not verify tab storage. Controls are on hold.</p>}
    {refused && <p role="alert">The run or available actions changed. Review the refreshed details before acting.</p>}
    {verified && <Actions key={`${controls?.version}:${verified.state}:${verified.canPause}`} {...view} />}
    {!controlsUnavailable && !verified && !ended && !problem && <button ref={refreshFocus} aria-disabled={busy} onClick={retry}>
      {storageFailed ? 'Retry' : 'Refresh status'}
    </button>}
  </section>
}
