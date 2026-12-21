import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import type { FastifyReply } from 'fastify'
import { buildFixReviewServer, buildServer } from './app.js'
import type { FixReviewFixture } from './fix-review-api.js'
import { fixtureRunHeader, reviewRevision } from './fix-review-contract.js'
import type { ReadEcho, StartEcho } from './omega.js'
import type { Owner } from './owner.js'
import { runView } from './run-contract.js'

export function buildSite(owner: Owner, db: DatabaseSync, startEcho?: StartEcho, readEcho?: ReadEcho) {
  return serveShell(buildServer(owner, db, startEcho, undefined, readEcho), owner)
}

// Test host only: no echo or control adapter, no inference from ledger contents.
export function buildFixReviewSite(owner: Owner, fixture: FixReviewFixture) {
  const app = buildFixReviewServer(owner, fixture)
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.routeOptions.url === '/api/session' && reply.statusCode === 200 && owner.current(request)) {
      const run = reviewRevision.shape.runId.safeParse(fixture.approvedRunId()).data
      if (run) reply.header(fixtureRunHeader, run)
    }
    return payload
  })
  return serveShell(app, owner, true)
}

function serveShell(app: ReturnType<typeof buildServer>, owner: Owner, synthetic = false) {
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
  if (synthetic) app.get<{ Params: { id: string; fix: string } }>('/runs/:id/fixes/:fix', (request, reply) => {
    const id = runView.shape.id.safeParse(request.params.id).data
    const fix = runView.shape.id.safeParse(request.params.fix).data
    if (!id || !fix) return reply.redirect('/runs')
    if (!owner.current(request)) return reply.redirect(`/unlock?run=${id}&fix=${fix}`)
    return sendShell(reply)
  })
  return app
}
