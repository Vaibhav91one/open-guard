import { z } from 'zod'
import { fixProposal } from '../../server/src/fix-policy'
import { decision, identity, reviewRevision, reviewWindowHeader } from '../../server/src/fix-review-contract'
import { options } from './useRuns'

const time = z.int().nonnegative().max(8_640_000_000_000_000)
const gate = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('blocked') }),
  z.strictObject({
    kind: z.enum(['passed', 'red']), observedAtMs: time,
    analysis: z.strictObject({
      projectId: z.string().regex(/^fixture-project-[1-9]\d{0,8}$/),
      policyId: z.string().regex(/^fixture-policy-[1-9]\d{0,8}$/),
      analysisId: z.string().regex(/^fixture-analysis-[1-9]\d{0,8}$/), analyzedAtMs: time,
    }),
  }).refine(row => row.analysis.analyzedAtMs <= row.observedAtMs),
])
const receipt = identity.extend({ status: z.literal('Recorded'), decidedAtMs: time })
const common = reviewRevision.extend({ gate, historicalReceipt: receipt.nullable() })
const row = common.extend({ choice: identity.shape.choice.nullable() })
const list = z.strictObject({ kind: z.literal('list'), runId: reviewRevision.shape.runId, fixes: z.array(row).max(1) })
const detail = common.extend({ kind: z.literal('detail'), patch: fixProposal.shape.patch, receipt: receipt.nullable() })
export type FixRow = z.infer<typeof row>
export type Fix = z.infer<typeof detail> & { deadline: number }
export type Pending = z.infer<typeof identity>
export type Receipt = z.infer<typeof receipt>
type Revision = z.infer<typeof reviewRevision>

export function sameRevision(a: Revision, b: Revision) {
  return sameCandidate(a, b) && a.version === b.version
}
export function sameCandidate(a: Revision, b: Revision) {
  return a.runId === b.runId && a.fixId === b.fixId && a.intentId === b.intentId && a.head === b.head
}
export function matches(a: Pending, b: Pending) {
  return sameRevision(a, b) && a.choice === b.choice && a.replayKey === b.replayKey
}
function validHistory(view: z.infer<typeof common>) {
  const prior = view.historicalReceipt
  return !prior || (sameCandidate(view, prior) && prior.version < view.version)
}

const path = (run: string, fix?: string) => `/api/runs/${run}/fixes${fix ? `/${fix}` : ''}`
async function request(url: string, scope: AbortSignal, write?: RequestInit) {
  const signal = AbortSignal.any([scope, AbortSignal.timeout(write ? 6500 : 5000)])
  signal.throwIfAborted()
  const response = await fetch(url, { ...options, ...write, signal })
  signal.throwIfAborted()
  if (response.status !== 200) throw response
  const data: unknown = await response.json()
  signal.throwIfAborted()
  return { data, headers: response.headers }
}

export async function readFixes(runId: string, signal: AbortSignal) {
  const result = list.parse((await request(path(runId), signal)).data)
  const fix = result.fixes[0]
  if (result.runId !== runId || (fix && (fix.runId !== runId || !validHistory(fix) ||
      (fix.choice && fix.historicalReceipt)))) throw new Error('Invalid list')
  return fix
}

export async function readFix(runId: string, fixId: string, signal: AbortSignal, previous?: Fix): Promise<Fix> {
  const started = performance.now()
  const { data, headers } = await request(path(runId, fixId), signal)
  const view = detail.parse(data)
  if (view.runId !== runId || view.fixId !== fixId || view.patch.runId !== runId || !validHistory(view) ||
      (view.receipt && (view.historicalReceipt || !sameRevision(view, view.receipt)))) throw new Error('Invalid fix')
  // The sole draft and its receipt are immutable, including across a gate refresh.
  if (previous) {
    const saved = previous.receipt ?? previous.historicalReceipt
    if (!sameCandidate(previous, view) || view.version < previous.version ||
        JSON.stringify(view.patch) !== JSON.stringify(previous.patch) ||
        (saved && JSON.stringify(saved) !== JSON.stringify(view.receipt ?? view.historicalReceipt))) {
      throw new Error('Inconsistent fix')
    }
  }
  const window = headers.get(reviewWindowHeader)
  const ms = window && /^[1-9]\d{0,4}$/.test(window) ? Number(window) : 0
  return { ...view, deadline: started + (ms <= 60_000 ? ms : 0) }
}

// Only the exact non-resubmittable identity survives reload. The reason, CSRF
// token, candidate diff and grant never go into storage or the receipt URL.
const held = identity.extend({ conflicted: z.literal(true).optional() })
const marker = (runId: string) => `open-guard:pending-fix:${runId}`
export function restore(runId: string, fixId: string) {
  const raw = sessionStorage.getItem(marker(runId))
  if (raw === null) return
  const pending = held.parse(JSON.parse(raw))
  if (pending.runId !== runId || pending.fixId !== fixId) throw new Error('Different fix')
  return pending
}

function store(binding: z.infer<typeof held>) {
  const key = marker(binding.runId)
  const raw = JSON.stringify(binding)
  sessionStorage.setItem(key, raw)
  if (sessionStorage.getItem(key) !== raw) throw new Error('Decision not saved')
}

// Replace, never drop, the outstanding marker on an explicit conflict. A
// reload must wait for a newer review, not treat the refused POST as uncertain.
export function markConflict(pending: Pending) {
  const saved = restore(pending.runId, pending.fixId)
  if (!saved || !matches(saved, pending)) throw new Error('Different decision')
  store({ ...pending, conflicted: true })
}

export function remember(fix: Fix, choice: Pending['choice']) {
  const { runId, fixId, head, intentId, version } = fix
  if (restore(runId, fixId)) throw new Error('Outstanding decision')
  const pending = identity.parse({ runId, fixId, head, intentId, version, choice, replayKey: crypto.randomUUID() })
  store(pending)
  return pending
}

export function release(pending: Pending) {
  const saved = restore(pending.runId, pending.fixId)
  if (!saved) return
  if (!matches(saved, pending)) throw new Error('Different decision')
  sessionStorage.removeItem(marker(pending.runId))
  if (restore(pending.runId, pending.fixId)) throw new Error('Pending decision')
}

export async function confirmReceipt(pending: Pending, signal: AbortSignal, submit?: { reason: string; csrf: string }) {
  const { runId, fixId, head, intentId, version, choice, replayKey } = pending
  const base = path(runId, fixId)
  const result = submit ? await request(`${base}/decision`, signal, {
    method: 'POST', body: JSON.stringify(decision.parse({ ...pending, reason: submit.reason })),
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': submit.csrf },
  }) : await request(`${base}/receipt?intentId=${intentId}&version=${version}&head=${head}&choice=${choice}&replayKey=${replayKey}`, signal)
  const saved = receipt.parse(result.data)
  if (!matches(pending, saved)) throw new Error('Different receipt')
  return saved
}
