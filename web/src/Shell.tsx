import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Wordmark } from './components/Wordmark'
import { LocalStatus } from './LocalStatus'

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

export function Shell({ expiresAt }: { expiresAt: number }) {
  const [panel, setPanel] = useState<Panel | null>(null)
  const [singleKeys, setSingleKeys] = useState(initialSingleKeys)
  const [notice, setNotice] = useState('')
  const heading = useRef<HTMLHeadingElement>(null)
  const expiry = new Date(expiresAt)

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
      if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"]'))) return
      if (event.metaKey || event.ctrlKey) {
        if (event.key.toLowerCase() !== 'k' || event.shiftKey) return
        if (!event.repeat) setPanel(panel === 'Commands' ? null : 'Commands')
      } else if (singleKeys && event.key === '?') {
        if (!event.repeat) setPanel(panel === 'Keyboard shortcuts' ? null : 'Keyboard shortcuts')
      } else if (!panel && target === heading.current) {
        // There are no selectable run rows in this version.
        if (!step(event.key, singleKeys) && event.key !== 'Enter') return
        setNotice(event.key === 'Enter' ? 'No run to open.' : 'No runs to select.')
      } else return
      event.preventDefault()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [panel, singleKeys])

  return (
    <div className="shell">
      <a className="skip" href="#runs">Skip to Runs</a>
      <aside className="sidebar">
        <Wordmark />
        <nav aria-label="Workspace"><a href="#runs" aria-current="page">Runs</a></nav>
        <p className="expiry">Session ends <time dateTime={expiry.toISOString()}>{expiry.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</time></p>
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
          <h1 id="runs" ref={heading} tabIndex={-1}>Runs</h1>
          <section className="empty" aria-labelledby="empty-title">
            <h2 id="empty-title">No runs yet.</h2>
            <p>Starting a run isn’t available in this version.</p>
            <p className="sr-only" aria-live="polite">{notice}</p>
          </section>
          <LocalStatus />
        </main>
      </div>
      {panel && <CommandDialog panel={panel} onChange={setPanel} singleKeys={singleKeys} onSingleKeysChange={changeSingleKeys} />}
    </div>
  )
}

function CommandDialog({ panel, onChange, singleKeys, onSingleKeysChange }: {
  panel: Panel
  onChange: (panel: Panel | null) => void
  singleKeys: boolean
  onSingleKeysChange: (enabled: boolean) => void
}) {
  const modal = useRef<HTMLDialogElement>(null)
  const destination = useRef<HTMLElement | null>(null)
  const commands = panel === 'Commands'
  useLayoutEffect(() => {
    const dialog = modal.current!
    const returnTo = document.activeElement
    dialog.showModal()
    return () => {
      dialog.close()
      if (destination.current) destination.current.focus()
      else if (returnTo instanceof HTMLElement && returnTo !== document.body) returnTo.focus()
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
          <li><button onClick={() => goTo('runs')}>Go to Runs</button></li>
          <li><button onClick={() => goTo('check-status')}>Go to local status</button></li>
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
