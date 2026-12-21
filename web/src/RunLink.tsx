import { createContext, useContext, type ReactNode } from 'react'
import { runView } from '../../server/src/run-contract'

export function currentRoute() {
  const { pathname, search } = location
  const match = pathname === '/unlock'
    ? /^\?run=([^&]+)(?:&fix=([^&]+))?$/.exec(search)
    : /^\/runs\/([^/]+)(?:\/fixes\/([^/]+))?$/.exec(pathname)
  const runId = runView.shape.id.safeParse(match?.[1]).data
  const fixId = runView.shape.id.safeParse(match?.[2]).data
  if (!runId || (match?.[2] && !fixId)) return { runId: null, fixId: undefined }
  return { runId, fixId }
}

export const runsPath = (id: string | null, fix?: string) => id ? `/runs/${id}${fix ? `/fixes/${fix}` : ''}` : '/runs'
export const RunNavigation = createContext<((id: string | null, fix?: string) => void) | null>(null)

export function RunLink({ id, fix, children }: { id: string | null; fix?: string; children: ReactNode }) {
  const navigate = useContext(RunNavigation)
  return <a className="run-link" href={runsPath(id, fix)} onClick={event => {
    if (!navigate || event.button || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    navigate(id, fix)
  }}>{children}</a>
}
