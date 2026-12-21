import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { Button } from './components/ui/button'
import { Wordmark } from './components/Wordmark'
import { Shell } from './Shell'
import type { NeverSent } from './controlRequest'
import { currentRoute, RunNavigation, runsPath } from './RunLink'
import { fixtureRunHeader, reviewRevision } from '../../server/src/fix-review-contract'

const csrf = z.string().min(1)
const timestamp = z.int().positive().refine(ms => Number.isFinite(new Date(ms).getTime()))
const locked = z.object({ unlocked: z.literal(false), csrf: csrf.nullable() })
const unlocked = z.object({ unlocked: z.literal(true), csrf, expiresAt: timestamp, serverNow: timestamp })
const sessionSchema = z.discriminatedUnion('unlocked', [locked, unlocked])
type Grant = z.infer<typeof unlocked> & { deadline: number; view: number; controller: AbortController; fixtureRun?: string }
type Session = z.infer<typeof locked> | Grant
const request = { cache: 'no-store', credentials: 'same-origin', redirect: 'error' } as const
const unavailable = 'Could not verify your session. Check the local server and try again.'
const denied = 'Access denied. Check the local address and refresh your session.'
const spent = 'This startup secret has been used. Restart Open Guard in your terminal for a new one.'

async function readSession() {
  try {
    const started = performance.now()
    const response = await fetch('/api/session', { ...request, signal: AbortSignal.timeout(5000) })
    if (response.status === 403) return { session: null, error: denied }
    if (response.status === 200) {
      const session = sessionSchema.parse(await response.json())
      if (!session.unlocked) return { session, error: '' }
      // Compare only server timestamps. Charge the full round trip against the local timer.
      const remaining = session.expiresAt - session.serverNow
      const deadline = started + remaining
      if (remaining > 0 && remaining <= 8 * 3600_000 && deadline > performance.now()) {
        const fixtureRun = reviewRevision.shape.runId.safeParse(response.headers.get(fixtureRunHeader)).data
        return { session: { ...session, deadline, fixtureRun }, error: '' }
      }
    }
  } catch { /* Never display response bodies or network exception text. */ }
  return { session: null, error: unavailable }
}

export function App() {
  const [{ runId, fixId }, setRoute] = useState<{ runId: string | null; fixId?: string }>(currentRoute)
  const [session, setSession] = useState<Session | null>(null)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const generation = useRef(0)
  const activeGrant = useRef<Grant | null>(null)
  const cleanupKey = useRef<string | null>(null)
  const neverSent = useRef<NeverSent>(new Map())
  const inFlight = useRef<Promise<void> | null>(null)

  const refresh = useCallback(() => {
    // A read can set a challenge cookie. Share the request, not just its last result.
    if (inFlight.current) return inFlight.current
    const id = ++generation.current
    setChecking(true)
    inFlight.current = readSession().then(({ session, error }) => {
      if (id !== generation.current) return
      // Invalidate the old view before React commits its replacement. An ordinary
      // focus recheck of the same grant must not cancel a start or reset a draft.
      const previous = activeGrant.current
      if (session?.unlocked && previous && previous.csrf === session.csrf && previous.expiresAt === session.expiresAt &&
          previous.fixtureRun === session.fixtureRun) {
        activeGrant.current = { ...previous, deadline: Math.min(previous.deadline, session.deadline) }
      } else {
        previous?.controller.abort()
        activeGrant.current = session?.unlocked ? { ...session, view: id, controller: new AbortController() } : null
      }
      setSession(session?.unlocked ? activeGrant.current : session)
      setError(error)
    }).finally(() => {
      inFlight.current = null
      setChecking(false)
    })
    return inFlight.current
  }, [])

  useEffect(() => {
    // Defer the first read until mount is confirmed, including in Strict Mode.
    let active = true
    queueMicrotask(() => { if (active) void refresh() })
    return () => { active = false; generation.current++ }
  }, [refresh])

  useLayoutEffect(() => {
    const restore = () => setRoute(currentRoute())
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])

  const synthetic = session?.unlocked && session.fixtureRun === runId
  const reviewId = synthetic ? fixId : undefined
  useLayoutEffect(() => {
    if (!session && !error) return
    const unlock = runId ? `/unlock?run=${runId}${fixId ? `&fix=${fixId}` : ''}` : '/unlock'
    const path = session?.unlocked ? runsPath(runId, reviewId) : unlock
    const title = session?.unlocked ? (reviewId ? 'Fix review' : runId ? 'Run detail' : 'Runs') : 'Unlock'
    document.title = `${title} · Open Guard`
    if (location.pathname + location.search !== path) history.replaceState(null, '', path)
    if (session?.unlocked && fixId && !reviewId) setRoute({ runId })
  }, [session, error, runId, fixId, reviewId])

  function navigate(id: string | null, fix?: string) {
    history.pushState(null, '', runsPath(id, fix))
    setRoute({ runId: id, fixId: fix })
  }

  const controller = session?.unlocked ? session.controller : null
  const endSession = useCallback((message: string) => {
    if (!controller || controller.signal.aborted) return
    controller.abort()
    activeGrant.current = null
    generation.current++
    setSession(null)
    setError(message)
  }, [controller])

  const deadline = session?.unlocked ? session.deadline : null
  useEffect(() => {
    if (deadline === null) return
    function expire() {
      endSession('Your session expired. Restart Open Guard in your terminal for a new startup secret.')
    }
    const recheck = () => {
      if (performance.now() >= deadline) expire()
      else if (!document.hidden) void refresh()
    }
    const delay = deadline - performance.now()
    if (delay <= 0) return expire()
    const timer = window.setTimeout(expire, delay)
    window.addEventListener('focus', recheck)
    window.addEventListener('pageshow', recheck)
    document.addEventListener('visibilitychange', recheck)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('focus', recheck)
      window.removeEventListener('pageshow', recheck)
      document.removeEventListener('visibilitychange', recheck)
    }
  }, [deadline, refresh, endSession])

  const loseAccess = useCallback((status: number) => {
    endSession(status === 403 ? denied : 'Unlock Open Guard to continue.')
  }, [endSession])

  if (session?.unlocked) return <RunNavigation.Provider value={navigate}>
    <Shell key={`${session.view}:${runId}:${reviewId}`} runId={runId} fixId={reviewId} synthetic={synthetic} expiresAt={session.expiresAt}
      deadline={session.deadline} csrf={session.csrf} loseAccess={loseAccess}
      sessionSignal={session.controller.signal} cleanupKey={cleanupKey} neverSent={neverSent} />
  </RunNavigation.Provider>
  return (
    <main className="unlock">
      <div className="border-b border-(--brand-line) pb-4"><Wordmark /></div>
      <h1 className="mt-6">Unlock Open Guard</h1>
      {session?.csrf ? <UnlockForm token={session.csrf} refresh={refresh} /> : <>
        <p className="my-4" role="status">{checking || (!error && !session) ? 'Checking your session…' : error || spent}</p>
        {(error || session) && <Button autoFocus aria-disabled={checking} onClick={() => { if (!checking) void refresh() }}>Check again</Button>}
      </>}
    </main>
  )
}

function UnlockForm({ token, refresh }: { token: string; refresh: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [needsCheck, setNeedsCheck] = useState(false)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || !input.current) return
    setBusy(true)
    const body = JSON.stringify({ secret: input.current.value })
    input.current.value = ''
    try {
      const response = await fetch('/api/unlock', {
        ...request, method: 'POST', body, signal: AbortSignal.timeout(5000),
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
      })
      if (response.status === 204) {
        // Only mount the shell after the server recognizes the rotated cookie.
        await refresh()
        return
      }
      if (response.status === 401 || response.status === 400) {
        setMessage('That startup secret did not unlock Open Guard. Check your local terminal and try again.')
      } else if (response.status === 429) {
        const seconds = Number(response.headers.get('Retry-After'))
        setMessage(`Too many attempts. Wait ${seconds > 0 ? `${seconds} seconds ` : ''}before trying again.`)
      } else {
        if (response.status === 403) {
          const localOnly = z.object({ error: z.literal('Local requests only') })
          const addressDenied = localOnly.safeParse(await response.json().catch(() => null)).success
          setMessage(addressDenied ? denied : 'Your unlock check may have expired. Select Check session to refresh it and try again.')
        } else setMessage(unavailable)
        setNeedsCheck(true)
      }
    } catch {
      setMessage(unavailable)
      setNeedsCheck(true)
    } finally {
      setBusy(false)
      input.current?.focus()
    }
  }

  if (needsCheck) return <>
    <p className="my-4" role="alert">{message}</p>
    <Button autoFocus aria-disabled={busy} onClick={async () => {
      if (busy) return
      setBusy(true)
      await refresh()
      setBusy(false)
      setNeedsCheck(false)
      setMessage('')
    }}>Check session</Button>
  </>
  return (
    <form onSubmit={submit} autoComplete="off" method="post">
      <p id="hint" className="mt-2 text-pretty text-(--brand-muted)">Enter the startup secret shown once in your local terminal. Do not share it.</p>
      <label htmlFor="secret">Startup secret</label>
      <input id="secret" type="password" ref={input} autoComplete="off" autoFocus required
        readOnly={busy} aria-describedby="hint feedback" spellCheck={false} />
      <Button className="mt-6 w-full" type="submit" aria-disabled={busy}>Unlock</Button>
      <p id="feedback" className="mt-4 min-h-12" role="status" data-state={busy ? 'checking' : 'blocked'}>
        {busy ? 'Checking your startup secret…' : message}
      </p>
    </form>
  )
}
