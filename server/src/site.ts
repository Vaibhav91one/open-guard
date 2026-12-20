import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import type { FastifyReply } from 'fastify'
import { buildServer } from './app.js'
import type { StartEcho } from './omega.js'
import type { Owner } from './owner.js'

export function buildSite(owner: Owner, db: DatabaseSync, startEcho?: StartEcho) {
  const app = buildServer(owner, db, startEcho)
  const web = fileURLToPath(new URL('../../web/dist/', import.meta.url))
  app.register(fastifyStatic, { root: join(web, 'assets'), prefix: '/assets/' })

  // Keep the server's no-store header on HTML; let static set its own policy for assets.
  const sendShell = (reply: FastifyReply) => reply.sendFile('index.html', web, { cacheControl: false })
  app.get('/unlock', (_request, reply) => sendShell(reply))
  for (const path of ['/', '/runs']) {
    app.get(path, (request, reply) => {
      if (!owner.current(request)) return reply.redirect('/unlock')
      return sendShell(reply)
    })
  }
  return app
}
