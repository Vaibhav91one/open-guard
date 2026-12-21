import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openLedger } from './ledger.js'
import { echoClient, echoReader } from './omega.js'
import { createOwner } from './owner.js'
import { buildSite } from './site.js'
import { readConfig } from './config.js'

async function start() {
  const tokenFile = process.env.OPEN_GUARD_ECHO_TOKEN_FILE
  const listen = readConfig({ HOST: process.env.HOST, PORT: process.env.PORT, OPEN_GUARD_ECHO_TOKEN_FILE: tokenFile })
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Open Guard requires an interactive terminal without redirection.')
    process.exitCode = 1
    return
  }
  const secret = randomBytes(32).toString('base64url')
  const db = openLedger(join(homedir(), '.open-guard'))
  const app = buildSite(createOwner(secret), db, echoClient(tokenFile), echoReader(tokenFile))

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
  console.error('Could not start Open Guard. Check HOST, PORT, the local build and ledger directory.')
  process.exitCode = 1
})
