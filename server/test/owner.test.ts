import { expect, it, onTestFinished } from 'vitest'
import { buildServer } from '../src/app.js'
import { createOwner } from '../src/owner.js'

const fixture = 's'.repeat(43)

function cookie(header: string | string[] | undefined) {
  if (typeof header !== 'string') throw new Error('Expected one cookie')
  return header.split(';')[0]!
}

async function setup(beforeBody?: () => void) {
  let time = Date.now()
  const app = buildServer(createOwner(fixture, () => time))
  app.addHook('preParsing', async request => {
    if (request.method === 'POST') beforeBody?.()
  })
  app.post('/test-only', async () => ({ allowed: true }))
  onTestFinished(async () => { await app.close() })
  const origin = await app.listen({ host: '127.0.0.1', port: 0 })
  const { host } = new URL(origin)
  const read = (cookie = '') => app.inject({ url: '/api/session', headers: { host, cookie } })
  const first = await read()
  const headers: Record<string, string> = {
    host, origin, cookie: cookie(first.headers['set-cookie']), 'x-csrf-token': first.json().csrf,
  }
  const post = (options = headers, url = '/api/unlock', secret = fixture) => app.inject({
    method: 'POST', url, headers: options, payload: { secret },
  })
  return { app, read, first, headers, post, advance: (ms: number) => { time += ms } }
}

it('rotates the challenge, consumes the startup secret and expires without sliding on reads', async () => {
  const { read, first, headers, post, advance } = await setup()
  expect(first.json().unlocked).toBe(false)
  expect(first.headers['cache-control']).toBe('no-store')
  expect((await read(headers.cookie)).json().csrf === headers['x-csrf-token']).toBe(true)
  const result = await post()
  expect(result.statusCode).toBe(204)
  expect(result.body).toBe('')
  expect(result.headers['cache-control']).toBe('no-store')
  for (const response of [first, result]) {
    const flags = String(response.headers['set-cookie']).split('; ').slice(1)
    expect(flags).toEqual(expect.arrayContaining(['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']))
    expect(flags.some(flag => flag.startsWith('Domain='))).toBe(false)
    expect(flags.some(flag => /^Max-Age=[1-9]\d*$/.test(flag))).toBe(true)
  }
  const id = cookie(result.headers['set-cookie'])
  expect(id === headers.cookie).toBe(false)
  const active = await read(id)
  expect(active.json().unlocked).toBe(true)
  expect(active.json().expiresAt - active.json().serverNow).toBe(8 * 3600_000)
  expect(active.body.includes(id.split('=')[1]!)).toBe(false)
  expect(active.json().csrf === first.json().csrf).toBe(false)
  expect(active.body.includes(fixture)).toBe(false)
  expect((await read()).json()).toEqual({ unlocked: false, csrf: null })
  expect((await read(headers.cookie)).json().unlocked).toBe(false)
  expect((await post()).statusCode).toBe(403)
  advance(8 * 3600_000 - 1)
  const last = (await read(id)).json()
  expect(last.expiresAt).toBe(active.json().expiresAt)
  expect(last.expiresAt - last.serverNow).toBe(1)
  advance(1)
  expect((await read(id)).json()).toEqual({ unlocked: false, csrf: null })
  expect((await post({ ...headers, cookie: id, 'x-csrf-token': active.json().csrf }, '/test-only')).statusCode).toBe(403)
})

it('checks locality, then CSRF, before starting body handling for unlock and session POSTs', async () => {
  let bodies = 0
  const { headers, post, read } = await setup(() => { bodies++ })
  const invalid = { ...headers, 'x-csrf-token': 'unrelated' }
  for (const url of ['/api/unlock', '/test-only']) {
    for (const [key, value] of [['host', 'example.invalid'], ['origin', 'null']] as const) {
      const result = await post({ ...invalid, [key]: value }, url)
      expect(result.statusCode).toBe(403)
      expect(result.json()).toEqual({ error: 'Local requests only' })
    }
    const denied = await post(invalid, url)
    expect(denied.statusCode).toBe(403)
    expect(denied.json()).toEqual({ error: 'Request denied' })
  }
  expect(bodies).toBe(0)

  const unlocked = await post()
  expect(unlocked.statusCode).toBe(204)
  expect(bodies).toBe(1)
  const id = cookie(unlocked.headers['set-cookie'])
  const authorized = { ...headers, cookie: id, 'x-csrf-token': (await read(id)).json().csrf }
  expect((await post(authorized, '/test-only')).statusCode).toBe(200)
  expect(bodies).toBe(2)
})

it('still rejects a challenge that expires during body handling', async () => {
  const { post, advance } = await setup(() => advance(15 * 60_000))
  expect((await post()).statusCode).toBe(403)
})

it('requires the current session and its own CSRF on other POSTs', async () => {
  const { read, headers, post } = await setup()
  expect((await post(headers, '/test-only')).statusCode).toBe(403)
  const id = cookie((await post()).headers['set-cookie'])
  const active = { ...headers, cookie: id }
  expect((await post(active, '/test-only')).statusCode).toBe(403)
  expect((await post({ ...active, 'x-csrf-token': (await read(id)).json().csrf }, '/test-only')).statusCode).toBe(200)
})

it.each([
  ['host', 'example.invalid'], ['origin', 'null'], ['origin', 'http://localhost'], ['origin', null],
  ['x-csrf-token', null], ['x-csrf-token', 'incorrect'], ['cookie', null], ['cookie', 'other=unknown'],
] as const)('denies a missing or incorrect %s before unlock', async (key, value) => {
  const { headers, post } = await setup()
  const altered = { ...headers }
  if (value === null) delete altered[key]
  else altered[key] = value
  const denied = await post(altered)
  expect(denied.statusCode).toBe(403)
  expect(denied.headers['set-cookie']).toBeUndefined()
  expect(denied.body.includes(fixture)).toBe(false)
  expect((await post()).statusCode).toBe(204)
})

it('binds the challenge to its browser, bounds pending state and expires it after 15 minutes', async () => {
  const { headers, read, post, advance } = await setup()
  const other = await read()
  expect((await post({ ...headers, 'x-csrf-token': other.json().csrf })).statusCode).toBe(403)
  for (let i = 0; i < 31; i++) await read()
  expect((await post()).statusCode).toBe(403)
  advance(15 * 60_000)
  const old = cookie(other.headers['set-cookie'])
  expect((await post({ ...headers, cookie: old, 'x-csrf-token': other.json().csrf })).statusCode).toBe(403)
  const fresh = await read(old)
  expect((await post({ ...headers, cookie: cookie(fresh.headers['set-cookie']), 'x-csrf-token': fresh.json().csrf })).statusCode).toBe(204)
})

it('paces incorrect secrets and locks all outstanding challenges for a minute after five failures', async () => {
  const { headers, post, advance, read } = await setup()
  for (let i = 0; i < 5; i++) {
    const wrong = i === 0 ? 'short' : 'w'.repeat(43)
    const result = await post(headers, '/api/unlock', wrong)
    expect(result.statusCode).toBe(i === 4 ? 429 : 401)
    expect(result.body.includes(wrong)).toBe(false)
    expect(result.headers['set-cookie']).toBeUndefined()
    const wait = await post()
    expect(wait.statusCode).toBe(429)
    expect(wait.headers['retry-after']).toBe(String(i === 4 ? 60 : 1))
    advance(1000)
  }
  const fresh = await read()
  const second = { ...headers, cookie: cookie(fresh.headers['set-cookie']), 'x-csrf-token': fresh.json().csrf }
  expect((await post(second)).statusCode).toBe(429)
  advance(59_000)
  expect((await post(second)).statusCode).toBe(204)
})

it('rejects malformed, oversized and unexpected input without reflecting it', async () => {
  const { app, headers } = await setup()
  for (const payload of ['', fixture, `{"secret":"${fixture}`, '{}', '{"secret":42}',
    '{"secret":""}', JSON.stringify({ secret: fixture, extra: true }), JSON.stringify({ secret: fixture.repeat(25) })]) {
    const result = await app.inject({
      method: 'POST', url: '/api/unlock', headers: { ...headers, 'content-type': 'application/json' }, payload,
    })
    expect(result.statusCode).toBe(payload.length > 1024 ? 413 : 400)
    expect(result.body.includes(fixture)).toBe(false)
    expect(result.headers['set-cookie']).toBeUndefined()
  }
})
