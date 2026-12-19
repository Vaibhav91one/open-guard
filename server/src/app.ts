import { DatabaseSync } from 'node:sqlite'
import Fastify from 'fastify'
import { loopback } from './config.js'

// The app owns the connection, including a connection supplied by a test.
export function buildServer(db = new DatabaseSync(':memory:')) {
  const app = Fastify()

  app.addHook('onClose', async () => {
    if (db.isOpen) db.close()
  })

  app.addHook('onRequest', async (request, reply) => {
    const address = app.server.address()
    if (!address || typeof address === 'string') return // In-process injection has no listener.
    const host = address.port === 80 ? loopback : `${loopback}:${address.port}`
    const { origin } = request.headers
    if (request.headers.host !== host || (origin !== undefined && origin !== `http://${host}`)) {
      return reply.code(403).send({ error: 'Local requests only' })
    }
  })

  app.get('/api/health', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store')
    try {
      const ready = db.prepare('SELECT 1 AS ok').get()?.ok === 1
      return reply.code(ready ? 200 : 503).send({ ready })
    } catch {
      return reply.code(503).send({ ready: false })
    }
  })

  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'Not found' }))
  return app
}
