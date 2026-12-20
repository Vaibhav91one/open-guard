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

export function LocalStatus() {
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
    <section aria-labelledby="local-status" className="status-panel">
      <div>
        <h2 id="local-status">Local status</h2>
        <p className="mt-1 text-pretty text-(--brand-muted)">
          Check the local database, not the echo worker.
        </p>
      </div>
      <Button
        id="check-status"
        className="bg-transparent text-(--brand-accent) inset-ring inset-ring-(--brand-edge)"
        type="button"
        aria-disabled={status === 'checking'}
        onClick={checkStatus}
      >
        Check status
      </Button>
      <p role="status" aria-atomic="true" className="mt-4 min-h-12 text-pretty" data-state={status}>
        {messages[status]}
      </p>
    </section>
  )
}
