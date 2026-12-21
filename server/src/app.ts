import { DatabaseSync } from 'node:sqlite'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { loopback } from './config.js'
import type { LoopbackWorker } from './control.js'
import { registerFixReview, type FixReviewFixture } from './fix-review-api.js'
import type { Owner } from './owner.js'
import type { ReadEcho, StartEcho } from './omega.js'
import { registerRuns } from './runs.js'

// The app owns the connection, including a connection supplied by a test.
export function buildServer(owner: Owner, db = new DatabaseSync(':memory:'),
  startEcho: StartEcho = async () => ({ status: 'Blocked' }), worker?: LoopbackWorker, readEcho?: ReadEcho) {
  const app = Fastify({ logger: false })

  app.addHook('onClose', async () => {
    if (db.isOpen) db.close()
  })

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    reply.header('X-Frame-Options', 'DENY')
    reply.header('Referrer-Policy', 'no-referrer')
    const address = app.server.address()
    if (!address || typeof address === 'string') {
      if (request.method === 'POST') return reply.code(403).send({ error: 'Local requests only' })
      return // In-process read-only injection has no listener.
    }
    const host = address.port === 80 ? loopback : `${loopback}:${address.port}`
    const { origin } = request.headers
    const checkOrigin = request.method === 'POST' || origin !== undefined
    // Node's normalized headers can discard repeated Host fields. Require one authority.
    const hosts = request.raw.headersDistinct?.host
    if ((hosts && hosts.length !== 1) || request.headers.host !== host || (checkOrigin && origin !== `http://${host}`)) {
      return reply.code(403).send({ error: 'Local requests only' })
    }
  })

  async function guardPost(request: FastifyRequest, reply: FastifyReply) {
    if (request.method === 'POST' && !owner.permitsPost(request)) {
      return reply.code(403).send({ error: 'Request denied' })
    }
  }
  // Check after Host/Origin but before parsing. The grant can expire or rotate while reading the body.
  app.addHook('onRequest', guardPost)
  app.addHook('preHandler', guardPost)

  // Parser errors can contain input fragments. Never return the original message.
  app.setErrorHandler((error, _request, reply) => {
    const code = error instanceof Error && 'statusCode' in error ? error.statusCode : undefined
    const status = typeof code === 'number' && code >= 400 && code < 500 ? code : 500
    return reply.code(status).send({ error: status < 500 ? 'Invalid request' : 'Server error' })
  })
  app.get('/api/session', owner.read)
  app.post('/api/unlock', { bodyLimit: 1024 }, owner.unlock)
  registerRuns(app, owner, db, startEcho, worker, readEcho)

  app.get('/api/health', async (_request, reply) => {
    try {
      const ready = db.prepare('SELECT EXISTS(SELECT 1 FROM runs) AS populated').get() !== undefined
      return reply.code(ready ? 200 : 503).send({ ready })
    } catch {
      return reply.code(503).send({ ready: false })
    }
  })

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Not found' }))
  return app
}

// Explicit synthetic entry point only. Neither the ordinary server nor buildSite
// infers access from ledger contents, and this builder accepts no effect adapter.
export function buildFixReviewServer(owner: Owner, fixture: FixReviewFixture) {
  const app = buildServer(owner, fixture.db)
  registerFixReview(app, owner, fixture)
  return app
}
