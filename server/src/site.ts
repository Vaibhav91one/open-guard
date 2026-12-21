import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import type { FastifyReply } from 'fastify'
import { buildServer } from './app.js'
import type { ReadEcho, StartEcho } from './omega.js'
import type { Owner } from './owner.js'
import { runView } from './run-contract.js'

export function buildSite(owner: Owner, db: DatabaseSync, startEcho?: StartEcho, readEcho?: ReadEcho) {
  const app = buildServer(owner, db, startEcho, undefined, readEcho)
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
  app.get<{ Params: { id: string } }>('/runs/:id', (request, reply) => {
    const id = runView.shape.id.safeParse(request.params.id)
    if (!id.success) return reply.redirect('/runs')
    // Carry only a canonical local ID through unlock, never a return URL.
    if (!owner.current(request)) return reply.redirect(`/unlock?run=${id.data}`)
    return sendShell(reply)
  })
  return app
}
