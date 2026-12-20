import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'

const pendingSeconds = 15 * 60
const sessionSeconds = 8 * 60 * 60
const unlockBody = z.strictObject({ secret: z.string().min(1).max(128) })
const token = () => randomBytes(32).toString('base64url')
const digest = (value: string) => createHash('sha256').update(value).digest()

type Grant = { csrf: string; expiresAt: number }

// Cookies are host-scoped, not port-scoped. Keep local instances separate.
function cookieName(request: FastifyRequest) {
  return `__Host-og-${request.port}`
}

function cookieId(request: FastifyRequest) {
  const prefix = `${cookieName(request)}=`
  const matches = request.headers.cookie?.split(';').map(part => part.trim()).filter(part => part.startsWith(prefix))
  return matches?.length === 1 ? matches[0]?.slice(prefix.length) : undefined
}

function issue(request: FastifyRequest, reply: FastifyReply, seconds: number, now: number) {
  const id = token()
  reply.header('Set-Cookie', `${cookieName(request)}=${id}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`)
  return { id, csrf: token(), expiresAt: now + seconds * 1000 }
}

export function createOwner(secret: string, now = Date.now) {
  if (!secret) throw new Error('Missing startup secret')
  let expected: Buffer | undefined = digest(secret)
  const pending = new Map<string, Grant>()
  let session: (Grant & { id: string }) | undefined
  let failures = 0
  let retryAt = 0

  function current(request: FastifyRequest) {
    const serverNow = now()
    if (session && serverNow >= session.expiresAt) session = undefined
    if (!session || session.id !== cookieId(request)) return
    return { unlocked: true, expiresAt: session.expiresAt, serverNow, csrf: session.csrf }
  }

  function challenge(request: FastifyRequest) {
    const id = cookieId(request)
    const grant = id && pending.get(id)
    return grant && grant.expiresAt > now() ? grant : undefined
  }

  function read(request: FastifyRequest, reply: FastifyReply) {
    const active = current(request)
    if (active) return active
    if (!expected) return { unlocked: false, csrf: null }

    const existing = challenge(request)
    if (existing) return { unlocked: false, csrf: existing.csrf }
    // Bound anonymous state even when callers discard their cookies.
    if (pending.size >= 32) pending.delete(pending.keys().next().value!)
    const grant = issue(request, reply, pendingSeconds, now())
    pending.set(grant.id, grant)
    return { unlocked: false, csrf: grant.csrf }
  }

  function permitsPost(request: FastifyRequest) {
    const grant = request.routeOptions.url === '/api/unlock' ? challenge(request) : current(request)
    const csrf = request.headers['x-csrf-token']
    return !!grant && typeof csrf === 'string' && timingSafeEqual(digest(csrf), digest(grant.csrf))
  }

  function unlock(request: FastifyRequest, reply: FastifyReply) {
    const time = now()
    const wait = () => reply.header('Retry-After', Math.ceil((retryAt - time) / 1000))
      .code(429).send({ error: 'Wait before trying again' })
    if (time < retryAt) return wait()
    const body = unlockBody.safeParse(request.body)
    if (!body.success) return reply.code(400).send({ error: 'Invalid request' })
    if (!expected || !timingSafeEqual(digest(body.data.secret), expected)) {
      failures++
      if (failures >= 5) {
        failures = 0
        retryAt = time + 60_000
        return wait()
      }
      retryAt = time + 1000
      return reply.code(401).send({ error: 'Unlock failed' })
    }

    // Consume the one-use verifier and rotate both the cookie and CSRF token.
    expected = undefined
    pending.clear()
    session = issue(request, reply, sessionSeconds, time)
    return reply.code(204).send()
  }

  return { current, read, permitsPost, unlock }
}

export type Owner = ReturnType<typeof createOwner>
