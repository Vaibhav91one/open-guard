import { randomBytes } from 'node:crypto'
import { createOwner } from './owner.js'
import { buildSite } from './site.js'
import { readConfig } from './config.js'

async function start() {
  const listen = readConfig({ HOST: process.env.HOST, PORT: process.env.PORT })
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Open Guard requires an interactive terminal without redirection.')
    process.exitCode = 1
    return
  }
  const secret = randomBytes(32).toString('base64url')
  const app = buildSite(createOwner(secret))

  try {
    const address = await app.listen(listen)
    process.stdout.write(`Open Guard: ${address}\nOne-use startup secret: ${secret}\n`)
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
