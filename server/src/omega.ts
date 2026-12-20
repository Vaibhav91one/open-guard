import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { request } from 'node:http'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { echoPort, loopback } from './config.js'

// Reserve a dedicated echo-only entry. Never fall back to a project's default
// workflow, assistant, model or tools. No caller input goes into the job.
const entry = 'open-guard-echo'
const acknowledgment = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/),
  entryId: z.literal(entry),
  model: z.object({ effective: z.literal('echo') }),
  metadata: z.object({ openGuardRunId: z.uuidv4() }),
  status: z.literal('succeeded'),
})

export type EchoResult = { status: 'Blocked' | 'Requested' } | { status: 'Acknowledged'; id: string }
export type StartEcho = (runId: string, deadline: number) => Promise<EchoResult>

function readToken(path: string) {
  if (!isAbsolute(path)) return
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const file = fstatSync(fd)
    if (!file.isFile() || (file.mode & 0o077) !== 0 || file.size > 4096) return
    if (process.getuid && file.uid !== process.getuid()) return
    const buffer = Buffer.alloc(file.size)
    if (readSync(fd, buffer) !== buffer.length) return
    const value = buffer.toString('utf8').replace(/\r?\n$/, '')
    if (/^[A-Za-z0-9._~+/-]+=*$/.test(value)) return value
  } finally {
    closeSync(fd)
  }
}

// The application pins the port; ephemeral ports are for isolated loopback fixtures.
export function echoClient(tokenFile: string | undefined, port = echoPort): StartEcho {
  z.int().min(1).max(65535).parse(port)
  return async (runId, deadline) => {
    let token: string | undefined
    try {
      token = tokenFile && readToken(tokenFile)
    } catch { /* A missing or unreadable token is not permission to send. */ }
    const timeout = Math.min(4000, deadline - Date.now())
    if (!token || timeout <= 0) return { status: 'Blocked' }

    // One direct connection. No proxy, redirect, health probe, retry or response logging.
    const bearer = token
    return new Promise<EchoResult>(resolve => {
      const unknown = () => resolve({ status: 'Requested' })
      const req = request({
        hostname: loopback, port, agent: false, method: 'POST', path: '/studio/v1/runs',
        signal: AbortSignal.timeout(timeout),
        headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json', 'Idempotency-Key': runId },
      }, response => {
        response.on('error', unknown)
        if (![200, 201].includes(response.statusCode ?? 0) || !/^application\/json(?:;|$)/i.test(response.headers['content-type'] ?? '')) {
          response.destroy()
          return unknown()
        }
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 64 * 1024) {
            response.destroy()
            return unknown()
          }
          chunks.push(chunk)
        })
        response.on('end', () => {
          try {
            const ack = acknowledgment.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            if (ack.metadata.openGuardRunId === runId && !ack.id.includes(bearer)) {
              return resolve({ status: 'Acknowledged', id: ack.id })
            }
          } catch { /* Never forward provider text or parse errors. */ }
          unknown()
        })
      })
      req.on('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'ECONNREFUSED') resolve({ status: 'Blocked' })
        else unknown()
      })
      req.end(JSON.stringify({
        entry, preset: null, model: 'echo', input: { message: 'ping' }, durability: 'sync',
        metadata: { openGuardRunId: runId },
      }))
    }).catch(() => ({ status: 'Requested' as const }))
  }
}
