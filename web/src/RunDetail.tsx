import { eventLimit } from '../../server/src/run-contract'
import { RunFacts, RunStatus, RunTime } from './RunFacts'
import { RunLink } from './RunLink'
import { RunControls } from './RunControls'
import { FixList } from './FixReview'
import { useRunDetail, type DetailAccess } from './useRunDetail'

type Detail = ReturnType<typeof useRunDetail>

// Stable ref cleanups run before removal, not on busy or label changes.
function focusOnRemoval(heading: string) {
  return (button: HTMLButtonElement | null) => {
    if (!button) return
    return () => {
      if (document.activeElement === button) document.getElementById(heading)?.focus()
    }
  }
}
const detailRetryRef = focusOnRemoval('runs')
const eventsActionRef = focusOnRemoval('events-title')

function RecentEvents({ events, behind, problem, eventsStale, active, more, busy }: Detail) {
  const paused = problem === 'missing'
  const manual = behind && !active
  return <section className="events" aria-labelledby="events-title">
    <div className="run-heading">
      <h2 id="events-title" tabIndex={-1}>Recent events</h2>
      {!paused && (eventsStale || manual) && <button ref={eventsActionRef} aria-disabled={busy} onClick={more}>
        {eventsStale ? 'Retry events' : 'Load next events'}
      </button>}
    </div>
    <p className="event-meta">Open Guard ledger · local log</p>
    {eventsStale && <p role="alert" data-state="blocked">Could not refresh events. The log may be out of date.</p>}
    {!paused && behind && <p role="status">Newer events are available. {manual ? 'Load the next page to continue.' : 'Catching up…'}</p>}
    {events.length === 0 ? <p>{problem || eventsStale || behind ? 'No events in the last verified snapshot.' : 'No events yet.'}</p> : <>
      {events.length === eventLimit && <p>Showing up to {eventLimit} events in sequence order.</p>}
      <ol>
        {events.map(event => <li key={event.sequence}>
          <p className="event-meta">#{event.sequence} · <RunTime value={event.time} /></p>
          <p><strong>{event.kind}</strong> · {event.step}</p>
          <p className="whitespace-pre-wrap">{event.summary}</p>
        </li>)}
      </ol>
    </>}
  </section>
}

function WorkerEvidence({ omega }: Pick<Detail, 'omega'>) {
  const crew = omega?.crew
  const trace = omega?.trace
  return <div>
    <section aria-labelledby="crew-title">
      <h2 id="crew-title">Crew</h2>
      {!crew ? <p>No verified crew records. Participant data unavailable.</p> : <>
        <p>{crew.participants === 0 ? 'No completed delegations observed.' :
          `Distinct agents observed: ${crew.participants} · Completed delegations: ${crew.completedCalls}`}</p>
        <p className="event-meta">Linked, completed asks only. Not a full roster.</p>
      </>}
    </section>
    {!omega ? <p className="mt-4">Omega snapshot unavailable.</p> :
      <section className="events mt-4" aria-labelledby="omega-title">
        <h2 id="omega-title">Omega snapshot</h2>
        <p className="event-meta">{(!trace || !crew) && 'Partial snapshot. '}Activity summaries, not a live event stream.</p>
        <p>Run {omega.status} · Steps: {omega.steps}</p>
        <p>Started <RunTime value={omega.startedAt} /><br />Ended <RunTime value={omega.endedAt} /></p>
        {!trace ? <p>Trace log unavailable.</p> : trace.events === 0 ? <p>No events recorded in this trace.</p> : <>
          <p>Recorded events: {trace.events} · Trace spans: {trace.spans.length}</p>
          <ol aria-label="Trace log summaries">
            {trace.spans.map((row, i) => <li key={i}>
              <p><strong>{row.kind}</strong> · {row.status}</p>
              <p className="event-meta"><RunTime value={row.startedAt} />{row.endedAt && <> – <RunTime value={row.endedAt} /></>}</p>
            </li>)}
          </ol>
        </>}
      </section>}
  </div>
}

export function RunDetail({ synthetic, ...access }: DetailAccess & { synthetic?: boolean }) {
  const view = useRunDetail(access)
  const { run, problem, retry } = view
  return <div className="run-detail">
    <RunLink id={null}>Back to Runs</RunLink>
    {problem && <div className="run-heading">
      <p role="alert" data-state="blocked">
        {problem === 'missing' ? 'Run not found.' : 'Could not load run detail.'}{' '}
        {run ? 'Last verified details may be out of date.' : 'Run status unknown.'}
      </p>
      <button ref={detailRetryRef} aria-disabled={view.busy} onClick={retry}>Retry</button>
    </div>}
    {!run && !problem && <p role="status" className="skeleton">Loading run detail…</p>}
    {run && <div className="run-summary">
      <p>{!view.controls && !view.pendingControl && <><RunStatus run={run} /> · </>}Version {run.version}</p>
      <p>Created <RunTime value={run.createdAt} /></p>
      <RunFacts run={run} echo={!view.controls && !view.pendingControl} />
    </div>}
    {synthetic && run && !problem && <FixList runId={run.id} {...access} />}
    <RunControls {...view} />
    {run && <div className="dashboard">
      <RecentEvents {...view} />
      <WorkerEvidence omega={view.omega} />
    </div>}
  </div>
}
