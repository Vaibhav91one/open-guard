import { createContext, useContext, type ReactNode } from 'react'
import { runView } from '../../server/src/run-contract'

export function currentRunId() {
  const { pathname, search } = location
  const candidate = pathname === '/unlock'
    ? /^\?run=([^&]+)$/.exec(search)?.[1]
    : /^\/runs\/([^/]+)$/.exec(pathname)?.[1]
  return runView.shape.id.safeParse(candidate).data ?? null
}

export const runsPath = (id: string | null) => id ? `/runs/${id}` : '/runs'
export const RunNavigation = createContext<((id: string | null) => void) | null>(null)

export function RunLink({ id, children }: { id: string | null; children: ReactNode }) {
  const navigate = useContext(RunNavigation)
  return <a className="run-link" href={runsPath(id)} onClick={event => {
    if (!navigate || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    navigate(id)
  }}>{children}</a>
}
