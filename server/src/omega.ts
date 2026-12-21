import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs'
import { request } from 'node:http'
import { isAbsolute } from 'node:path'
import { z } from 'zod'
import { echoPort, loopback } from './config.js'

// Reserve a dedicated echo-only entry. Never fall back to a project's default
// workflow, assistant, model or tools. No caller input goes into the job.
const entry = 'open-guard-echo'
export const echoWorkerId = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/)
export const acknowledgment = z.object({
  id: echoWorkerId,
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

// No verb, URL, query or caller-supplied headers in the read capability. The
// two reads share one deadline, including connection setup and body delivery.
export type ReadEcho = (workerId: string, part: 'run' | 'trace', signal: AbortSignal) => Promise<unknown>
const readLimit = 64 * 1024

export function echoReader(tokenFile: string | undefined, port = echoPort): ReadEcho {
  z.int().min(1).max(65535).parse(port)
  return async (workerId, part, signal) => {
    if (signal.aborted || !echoWorkerId.safeParse(workerId).success) return
    try {
      const token = tokenFile && readToken(tokenFile)
      if (!token || workerId.includes(token)) return
      const path = `/studio/v1/runs/${workerId}${part === 'trace' ? '/trace' : ''}`
      const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
        const req = request({
          hostname: loopback, port, agent: false, method: 'GET', path, signal, maxHeaderSize: 8192,
          headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        }, resolve)
        req.on('error', reject)
        req.end()
      })
      try {
        const types = response.headersDistinct['content-type']
        if (response.statusCode !== 200 || response.headers['content-encoding'] !== undefined ||
            types?.length !== 1 || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(types[0]!) ||
            Number(response.headers['content-length']) > readLimit) return
        const chunks: Buffer[] = []
        let bytes = 0
        for await (const chunk of response) {
          bytes += chunk.length
          if (bytes > readLimit || signal.aborted) return
          chunks.push(chunk)
        }
        if (!response.complete || signal.aborted) return
        return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
      } finally {
        response.destroy()
      }
    } catch { /* Never expose transport, token file or JSON errors. */ }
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
