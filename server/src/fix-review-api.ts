import type { DatabaseSync } from 'node:sqlite'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { createFixReview, decision, fixScope, runScope } from './fix-review.js'
import { reviewWindowHeader } from './fix-review-contract.js'
import type { Owner } from './owner.js'

const list = '/api/runs/:runId/fixes'
const detail = `${list}/:fixId`
const noOptions = z.strictObject({})
const decimal = z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number)
const receiptOptions = decision.omit({ runId: true, fixId: true, reason: true }).extend({
  intentId: decimal.pipe(decision.shape.intentId), version: decimal.pipe(decision.shape.version),
})

type Review = ReturnType<typeof createFixReview>
function respond(reply: FastifyReply, result: ReturnType<Review[keyof Review]>) {
  switch (result.kind) {
    case 'list': return reply.send(result)
    case 'detail': {
      const { remainingMs, ...detail } = result
      if (remainingMs !== null) reply.header(reviewWindowHeader, remainingMs)
      return reply.send(detail)
    }
    case 'recorded':
    case 'replay':
    case 'receipt': return reply.send(result.receipt)
    case 'missing': return reply.code(404).send({ error: 'Not found' })
    case 'refused': return reply.code(403).send({ error: 'Request denied' })
    case 'conflict': return reply.code(409).send({ error: 'Conflicting fix review' })
    case 'unavailable': return reply.code(503).send({ error: 'Fix review unavailable' })
  }
}

function invalid(reply: FastifyReply) {
  return reply.code(422).send({ error: 'Invalid fix review request' })
}

export type FixReviewFixture = { db: DatabaseSync; approvedRunId: () => string | undefined }

// The host supplies the ledger and run grant. No schema or gate writer here.
export function registerFixReview(app: FastifyInstance, owner: Owner, fixture: FixReviewFixture) {
  const review = createFixReview(fixture.db, owner, fixture.approvedRunId)
  async function requireOwner(request: FastifyRequest, reply: FastifyReply) {
    if (!owner.current(request)) return reply.code(401).send({ error: 'Unlock required' })
  }
  const read = { onRequest: requireOwner }

  app.get(list, read, (request, reply) => {
    const scope = runScope.safeParse(request.params)
    if (!scope.success || !noOptions.safeParse(request.query).success) return invalid(reply)
    return respond(reply, review.list(request, scope.data))
  })
  app.get(detail, read, (request, reply) => {
    const scope = fixScope.safeParse(request.params)
    if (!scope.success || !noOptions.safeParse(request.query).success) return invalid(reply)
    return respond(reply, review.detail(request, scope.data))
  })
  app.get(`${detail}/receipt`, read, (request, reply) => {
    const scope = fixScope.safeParse(request.params)
    const query = receiptOptions.safeParse(request.query)
    if (!scope.success || !query.success) return invalid(reply)
    return respond(reply, review.receipt(request, { ...scope.data, ...query.data }))
  })
  app.post(`${detail}/decision`, { bodyLimit: 1024 }, (request, reply) => {
    const scope = fixScope.safeParse(request.params)
    const input = decision.safeParse(request.body)
    if (!scope.success || !input.success || !noOptions.safeParse(request.query).success) return invalid(reply)
    if (input.data.runId !== scope.data.runId || input.data.fixId !== scope.data.fixId) {
      return respond(reply, { kind: 'conflict' })
    }
    return respond(reply, review.decide(request))
  })
}
