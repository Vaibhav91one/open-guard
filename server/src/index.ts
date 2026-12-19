import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import fastifyStatic from '@fastify/static'
import { buildServer } from './app.js'
import { readConfig } from './config.js'

async function start() {
  const listen = readConfig({ HOST: process.env.HOST, PORT: process.env.PORT })
  const app = buildServer()
  const web = fileURLToPath(new URL('../../web/dist/', import.meta.url))

  try {
    // Only the entry point and Vite assets are public. No catch-all HTML route.
    app.register(fastifyStatic, { root: join(web, 'assets'), prefix: '/assets/' })
    app.get('/', (_request, reply) => reply.sendFile('index.html', web))
    const address = await app.listen(listen)
    console.log(`Open Guard: ${address}`)
  } catch (error) {
    await app.close()
    throw error
  }

  const shutdown = async () => {
    process.off('SIGINT', shutdown)
    process.off('SIGTERM', shutdown)
    await app.close()
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
}

start().catch(() => {
  console.error('Could not start Open Guard. Check HOST, PORT and the local build.')
  process.exitCode = 1
})
