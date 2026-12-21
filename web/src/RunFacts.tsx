import type { Run } from '../../server/src/run-contract'

export const cost = (cents: number) => `$${(cents / 100).toFixed(2)}`
const tone = { Acknowledged: 'ready', Requested: 'unknown', Blocked: 'blocked' }
const explanation = {
  Acknowledged: 'The local echo worker confirmed this request.',
  Requested: 'No confirmed receipt. Do not repeat this request.',
  Blocked: 'The local echo adapter was unavailable. Nothing was sent.',
}

export function RunTime({ value }: { value: string }) {
  const utc = new Date(value).toISOString().slice(0, 19).replace('T', ' ')
  return <time dateTime={value}>{utc} UTC</time>
}

export function RunStatus({ run }: { run: Run }) {
  return <strong data-state={tone[run.status]}>{run.status}</strong>
}

export function RunFacts({ run, echo = true }: { run: Run; echo?: boolean }) {
  return <>
    {echo && <p>{explanation[run.status]}</p>}
    <p>{run.fork} · {run.base}</p>
    <p>{run.limits.minutes} min · {cost(run.limits.costCents)} · {run.limits.maxFixes} fix maximum</p>
    <p className="run-id">Run <code>{run.id}</code></p>
  </>
}
