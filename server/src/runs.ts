import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply } from 'fastify'
import { z } from 'zod'
import { createLedger } from './ledger.js'
import type { StartEcho } from './omega.js'
import type { Owner } from './owner.js'
import { startRun, type Run } from './run-contract.js'

const noOptions = z.strictObject({})
const readOptions = z.strictObject({ replayKey: startRun.shape.replayKey.optional() })

function respond(reply: FastifyReply, run: Run) {
  return reply.code(run.status === 'Acknowledged' ? 201 : 503).send(run)
}

export function registerRuns(app: FastifyInstance, owner: Owner, db: DatabaseSync, startEcho: StartEcho) {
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
}
