import { useContext, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Wordmark } from './components/Wordmark'
import { Runs, type RunAccess } from './Runs'
import { RunDetail } from './RunDetail'
import { FixReview } from './FixReview'
import type { DetailAccess } from './useRunDetail'
import { RunLink, RunNavigation } from './RunLink'

type Panel = 'Commands' | 'Keyboard shortcuts'

const singleKeyOptOut = 'open-guard:single-keys-off'

function initialSingleKeys() {
  try {
    return sessionStorage.getItem(singleKeyOptOut) !== '1'
  } catch {
    return true
  }
}

function step(key: string, singleKeys: boolean) {
  if (key === 'ArrowDown' || (singleKeys && key === 'j')) return 1
  if (key === 'ArrowUp' || (singleKeys && key === 'k')) return -1
  return 0
}

function SessionExpiry({ expiresAt, deadline }: { expiresAt: number; deadline: number }) {
  const [now, setNow] = useState(() => performance.now())
  useEffect(() => {
    const tick = () => setNow(performance.now())
    const timer = window.setInterval(tick, 30_000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  const minutes = Math.max(1, Math.ceil((deadline - now) / 60_000))
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const remaining = [hours && `${hours} h`, rest && `${rest} min`].filter(Boolean).join(' ')
  return <p className="expiry">Session ends in <time dateTime={new Date(expiresAt).toISOString()}>{remaining}</time></p>
}

export function Shell({ expiresAt, deadline, runId, fixId, synthetic, neverSent, ...access }: RunAccess & {
  expiresAt: number; deadline: number; runId: string | null; fixId?: string; synthetic?: boolean; neverSent: DetailAccess['neverSent']
}) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [singleKeys, setSingleKeys] = useState(initialSingleKeys)
  const [notice, setNotice] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)

  function changeSingleKeys(enabled: boolean) {
    setSingleKeys(enabled)
    try {
      if (enabled) sessionStorage.removeItem(singleKeyOptOut)
      else sessionStorage.setItem(singleKeyOptOut, '1')
    } catch { /* Storage can be blocked or full. Keep the choice in memory. */ }
  }

  useLayoutEffect(() => { heading.current?.focus() }, [])
  useEffect(() => {
    function shortcut(event: globalThis.KeyboardEvent) {
      const target = event.target
      if (event.defaultPrevented || event.isComposing || event.altKey) return
      if (!panel && document.querySelector('dialog[open]')) return
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() !== 'k' || event.shiftKey) return
        if (!event.repeat) setPanel(panel === 'Commands' ? null : 'Commands')
      } else if (singleKeys && event.key === '?') {
        if (!event.repeat) setPanel(panel === 'Keyboard shortcuts' ? null : 'Keyboard shortcuts')
      } else if (!panel && target instanceof HTMLElement && (target === heading.current || target.matches('.recent summary'))) {
        const delta = step(event.key, singleKeys)
        const open = event.key === 'Enter' && target === heading.current
        if (!delta && !open) return
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.recent summary'))
        if (rows.length) {
          const index = target === heading.current ? (delta < 0 ? rows.length - 1 : 0) : rows.indexOf(target) + delta
          const row = rows[(index + rows.length) % rows.length]!
          row.focus()
          if (open && !event.repeat) row.click()
        } else if (document.getElementById('empty-title')) {
          setNotice(open ? 'No run to open.' : 'No runs to select.')
        } else return
      } else return
      event.preventDefault()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [panel, singleKeys])

  return (
    <div className="shell">
      <a className="skip" href="#runs">Skip to {fixId ? 'fix review' : runId ? 'run detail' : 'Runs'}</a>
      <aside className="sidebar">
        <Wordmark />
        <nav aria-label="Workspace">
          {runId ? <RunLink id={null}>Runs</RunLink> : <a href="#runs" aria-current="page">Runs</a>}
        </nav>
        <SessionExpiry expiresAt={expiresAt} deadline={deadline} />
      </aside>
      <div className="min-w-0">
        <header className="topbar">
          <span>Local workspace</span>
          <button aria-haspopup="dialog" aria-keyshortcuts="Meta+k Control+k" onClick={() => setPanel('Commands')}>
            Commands <kbd aria-hidden="true">⌘ K</kbd>
          </button>
          <button aria-haspopup="dialog" aria-keyshortcuts={singleKeys ? '?' : undefined} onClick={() => setPanel('Keyboard shortcuts')}>
            Shortcuts {singleKeys && <kbd aria-hidden="true">?</kbd>}
          </button>
        </header>
        <main className="workspace">
          <h1 id="runs" ref={heading} tabIndex={-1}>{fixId ? 'Fix review' : runId ? 'Run detail' : 'Runs'}</h1>
          {runId && fixId ? <FixReview runId={runId} fixId={fixId} {...access} /> :
            runId ? <RunDetail id={runId} synthetic={synthetic} neverSent={neverSent} {...access} /> : <>
            <p className="sr-only" aria-live="polite">{notice}</p>
            <Runs {...access} />
          </>}
        </main>
      </div>
      {panel && <CommandDialog detail={!!runId} panel={panel} onChange={setPanel} singleKeys={singleKeys} onSingleKeysChange={changeSingleKeys} />}
    </div>
  )
}

function CommandDialog({ detail, panel, onChange, singleKeys, onSingleKeysChange }: {
  detail: boolean
  panel: Panel
  onChange: (panel: Panel | null) => void
  singleKeys: boolean
  onSingleKeysChange: (enabled: boolean) => void
}) {
  const navigate = useContext(RunNavigation)
  const modal = useRef<HTMLDialogElement>(null)
  const destination = useRef<HTMLElement | null>(null)
  const commands = panel === 'Commands'
  useLayoutEffect(() => {
    const dialog = modal.current!
    const returnTo = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (destination.current?.isConnected) destination.current.focus()
      else if (returnTo instanceof HTMLElement && returnTo !== document.body && returnTo.isConnected) returnTo.focus()
      else document.getElementById('runs')?.focus()
    }
  }, [])
  useLayoutEffect(() => {
    const dialog = modal.current!
    const target = commands ? dialog.querySelector('button') : dialog.querySelector('h2')
    dialog.scrollTop = 0
    target?.focus({ preventScroll: true })
  }, [commands])

  function move(event: KeyboardEvent<HTMLUListElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const delta = step(event.key, singleKeys)
    if (!delta) return
    event.preventDefault()
    const actions = Array.from(event.currentTarget.querySelectorAll('button'))
    const index = actions.findIndex(action => action === document.activeElement)
    actions[(index + delta + actions.length) % actions.length]?.focus()
  }

  function goTo(id: string) {
    destination.current = document.getElementById(id)
    onChange(null)
  }

  return (
    <dialog ref={modal} aria-labelledby="dialog-title" onCancel={event => { event.preventDefault(); onChange(null) }}>
      <h2 id="dialog-title" tabIndex={commands ? undefined : -1}>{panel}</h2>
      {commands ? (
        <ul onKeyDown={move}>
          <li><button onClick={() => detail ? navigate?.(null) : goTo('runs')}>Go to Runs</button></li>
          {!detail && <li><button onClick={() => goTo('check-status')}>Go to local status</button></li>}
          <li><button onClick={() => onChange('Keyboard shortcuts')}>Keyboard shortcuts {singleKeys && <kbd aria-hidden="true">?</kbd>}</button></li>
        </ul>
      ) : <>
        <dl>
          <div><dt>Commands</dt><dd><kbd>⌘ K</kbd> or <kbd>Ctrl K</kbd></dd></div>
          <div><dt>Keyboard shortcuts</dt><dd>{singleKeys ? <kbd>?</kbd> : 'Off'}</dd></div>
          <div><dt>Next item</dt><dd>{singleKeys && <><kbd>J</kbd> or </>}<kbd>↓</kbd></dd></div>
          <div><dt>Previous item</dt><dd>{singleKeys && <><kbd>K</kbd> or </>}<kbd>↑</kbd></dd></div>
          <div><dt>Open selection</dt><dd><kbd>Enter</kbd></dd></div>
          <div><dt>Close dialog</dt><dd><kbd>Esc</kbd></dd></div>
        </dl>
        <label className="shortcut-option">
          <input type="checkbox" checked={singleKeys} onChange={event => onSingleKeysChange(event.target.checked)} />
          Enable single-key shortcuts (?, J, K)
        </label>
      </>}
      <button className="close" onClick={() => onChange(null)}>Close</button>
    </dialog>
  )
}
