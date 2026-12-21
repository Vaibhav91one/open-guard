import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { controlInput, controlLimit, controlRefusal, dispatchControl, verbs, type LoopbackWorker } from './control.js'
import { createLedger } from './ledger.js'
import type { ReadEcho, StartEcho } from './omega.js'
import { readOmegaSnapshot } from './omega-snapshot.js'
import type { Owner } from './owner.js'
import { runView, startRun, type Run } from './run-contract.js'

const noOptions = z.strictObject({})
const readOptions = z.strictObject({ replayKey: startRun.shape.replayKey.optional() })
const receiptOptions = z.strictObject({
  verb: z.enum(verbs), replayKey: controlInput.shape.replayKey,
  version: z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).pipe(controlInput.shape.version.multipleOf(2)),
})
const eventOptions = z.strictObject({
  cursor: z.string().regex(/^(?:0|[1-9][0-9]{0,15})$/).transform(Number).pipe(z.int().nonnegative()).default(0),
})

function respond(reply: FastifyReply, run: Run) {
  return reply.code(run.status === 'Acknowledged' ? 201 : 503).send(run)
}

export function registerRuns(app: FastifyInstance, owner: Owner, db: DatabaseSync, startEcho: StartEcho,
  worker?: LoopbackWorker, readEcho?: ReadEcho) {
  const ledger = createLedger(db)
  app.get('/api/runs', async (request, reply) => {
    if (!owner.current(request)) return reply.code(401).send({ error: 'Unlock required' })
    const query = readOptions.safeParse(request.query)
    if (!query.success) return reply.code(422).send({ error: 'Invalid query' })
    try {
      return { runs: ledger.list(query.data.replayKey) }
    } catch {
      return reply.code(503).send({ error: 'Run list unavailable' })
    }
  })

  app.get<{ Params: { id: string } }>('/api/runs/:id', async (request, reply) => {
    if (!owner.current(request)) return reply.code(401).send({ error: 'Unlock required' })
    const id = runView.shape.id.safeParse(request.params.id)
    if (!id.success || !noOptions.safeParse(request.query).success) {
      return reply.code(422).send({ error: 'Invalid run request' })
    }
    try {
      const detail = ledger.detail(id.data, worker)
      if (!detail) return reply.code(404).send({ error: 'Run not found' })
      if (!worker) reply.header(controlLimit.header, controlLimit.value)
      if (!readEcho || worker || request.method !== 'GET') return detail
      const permitted = () => !!owner.current(request) && !reply.raw.destroyed
      let omega = null
      try {
        const workerId = ledger.echoReceipt(detail.run)
        if (workerId) omega = await readOmegaSnapshot(readEcho, detail.run.id, workerId, permitted)
      } catch { /* Invalid or missing local proof must not cost the owner the ledger. */ }
      if (!permitted()) return reply.code(401).send({ error: 'Unlock required' })
      return { ...detail, omega }
    } catch {
      return reply.code(503).send({ error: 'Run detail unavailable' })
    }
  })

  app.get<{ Params: { id: string } }>('/api/runs/:id/events', async (request, reply) => {
    if (!owner.current(request)) return reply.code(401).send({ error: 'Unlock required' })
    const id = runView.shape.id.safeParse(request.params.id)
    const query = eventOptions.safeParse(request.query)
    if (!id.success || !query.success) return reply.code(422).send({ error: 'Invalid events request' })
    try {
      const page = ledger.eventsAfter(id.data, query.data.cursor)
      if (!page) return reply.code(404).send({ error: 'Run not found' })
      return page
    } catch {
      return reply.code(503).send({ error: 'Run events unavailable' })
    }
  })

  // Both global POST guards run before this handler, including for replays.
  app.post('/api/runs', { bodyLimit: 1024 }, async (request, reply) => {
    const input = startRun.safeParse(request.body)
    if (!input.success || !noOptions.safeParse(request.query).success) {
      return reply.code(422).send({ error: 'Check the target, limits and replay key' })
    }
    try {
      const reservation = ledger.reserve(input.data)
      if (reservation.kind === 'conflict') return reply.code(409).send({ error: 'Conflicting or unresolved start' })
      const { run } = reservation
      if (reservation.kind === 'replay') return respond(reply, run)

      const deadline = Date.parse(run.createdAt) + run.limits.minutes * 60_000
      // The only job costs zero and cannot produce a fix. No remote work inside a transaction.
      const result = await startEcho(run.id, deadline)
      return respond(reply, ledger.finish(run, result))
    } catch {
      // Even a failed receipt commit can follow a successful dispatch. Read, never repeat.
      return reply.code(503).send({ error: 'Start unconfirmed. Check recent runs.' })
    }
  })

  // The terminal-only echo adapter cannot enable these routes.
  if (!worker) return
  app.get<{ Params: { id: string } }>('/api/runs/:id/control-receipt', async (request, reply) => {
    if (!owner.current(request)) return reply.code(401).send({ error: 'Unlock required' })
    const id = runView.shape.id.safeParse(request.params.id)
    const query = receiptOptions.safeParse(request.query)
    if (!id.success || !query.success) return reply.code(422).send({ error: 'Invalid control receipt request' })
    try {
      const ack = ledger.controlAck({ ...query.data, runId: id.data })
      if (!ack) return reply.code(404).send({ error: 'Control receipt not found' })
      return ack
    } catch {
      return reply.code(503).send({ error: 'Control receipt unavailable' })
    }
  })

  for (const verb of verbs) {
    app.post<{ Params: { id: string } }>(`/api/runs/:id/${verb}`, { bodyLimit: 1024 }, async (request, reply) => {
      const id = runView.shape.id.safeParse(request.params.id)
      const input = controlInput.safeParse(request.body)
      if (!id.success || !input.success || !noOptions.safeParse(request.query).success) {
        return reply.code(422).send({ error: 'Invalid control request' })
      }
      try {
        const claim = ledger.reserveControl({ ...input.data, runId: id.data, verb }, worker)
        if (claim.kind === 'missing') return reply.code(404).send({ error: 'Run not found' })
        if (claim.kind === 'conflict') return reply.code(409).send({ error: 'Conflicting or unavailable control' })
        if (claim.kind === 'refused') {
          return reply.code(409).send(controlRefusal.parse({ error: 'Control not reserved', control: claim.control }))
        }
        let view = claim.view
        if (claim.kind === 'reserved') {
          try {
            const receipt = await dispatchControl(worker, claim.command)
            view = ledger.finishControl(claim.command, claim.view, receipt)
          } catch { /* Lost reply or failed receipt commit: retain the durable Requested view. */ }
        }
        return reply.code(view.status === 'Acknowledged' ? 200 : 503).send(view)
      } catch {
        return reply.code(503).send({ error: 'Run control unavailable' })
      }
    })
  }
}
