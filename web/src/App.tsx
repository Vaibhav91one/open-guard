import { useState } from 'react'
import { z } from 'zod'
import { Button } from './components/ui/button'

const readiness = z.object({ ready: z.boolean() })
const messages = {
  idle: '',
  checking: 'Checking the server and database…',
  ready: 'The server and database are ready.',
  blocked: 'The server responded, but the database check failed.',
  unknown: 'Could not verify readiness. Check the local server and try again.',
}

function Wordmark() {
  return (
    <svg viewBox="0 0 202 40" width="162" height="32" role="img" aria-label="Open Guard">
      <path
        d="M23 6H7v20h16M25 6v6m0 8v6"
        transform="translate(0 4)"
        fill="none"
        stroke="var(--brand-accent)"
        strokeWidth="2.75"
        strokeLinecap="square"
      />
      <text x="39" y="28" fill="currentColor" fontSize="24" fontWeight="var(--brand-weight-title)" letterSpacing="-.7">
        Open Guard
      </text>
    </svg>
  )
}

export function App() {
  const [status, setStatus] = useState<keyof typeof messages>('idle')

  async function checkStatus() {
    if (status === 'checking') return
    setStatus('checking')
    try {
      const response = await fetch('/api/health', {
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      })
      const { ready } = readiness.parse(await response.json())
      if (response.status === 200 && ready) setStatus('ready')
      else if (response.status === 503 && !ready) setStatus('blocked')
      else setStatus('unknown')
    } catch {
      setStatus('unknown')
    }
  }

  return (
    <main className="mx-auto grid min-h-dvh max-w-lg content-center px-6 py-8">
      <div className="border-b border-(--brand-line) pb-4">
        <Wordmark />
      </div>
      <h1 className="mt-6 leading-tight">Local status</h1>
      <p className="mt-2 text-pretty text-(--brand-muted)">
        Check that the local server can query its in-memory database.
      </p>
      <Button
        type="button"
        className="mt-6 justify-self-start"
        aria-disabled={status === 'checking'}
        onClick={checkStatus}
      >
        Check status
      </Button>
      <p role="status" aria-atomic="true" className="mt-4 min-h-12 text-pretty" data-state={status}>
        {messages[status]}
      </p>
    </main>
  )
}
