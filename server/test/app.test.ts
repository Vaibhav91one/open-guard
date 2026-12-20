import { DatabaseSync } from 'node:sqlite'
import { expect, it, onTestFinished } from 'vitest'
import { buildServer } from '../src/app.js'
import { readConfig } from '../src/config.js'
import { createOwner } from '../src/owner.js'

function setup() {
  const db = new DatabaseSync(':memory:')
  const app = buildServer(createOwner('fixture'), db)
  onTestFinished(async () => { await app.close() })
  return { app, db }
}

it('does not listen during construction and queries SQLite on each request', async () => {
  const { app, db } = setup()
  expect(app.server.listening).toBe(false)
  const health = await app.inject({ method: 'GET', url: '/api/health' })
  expect(health.statusCode).toBe(200)
  expect(health.headers['cache-control']).toBe('no-store')
  expect(health.json()).toEqual({ ready: true })

  db.close()
  const unavailable = await app.inject({ method: 'GET', url: '/api/health' })
  expect(unavailable.statusCode).toBe(503)
  expect(unavailable.json()).toEqual({ ready: false })
})

it.each(['/api', '/api/', '/api/missing', '/api/missing.json?mode=html'])('returns a JSON miss for %s', async url => {
  const { app } = setup()
  const response = await app.inject({ method: 'GET', url, headers: { accept: 'text/html' } })
  expect(response.statusCode).toBe(404)
  expect(response.headers['content-type']).toMatch(/^application\/json/)
  expect(response.json()).toEqual({ error: 'Not found' })
})

it('accepts a matching Origin and refuses a different Origin on the same loopback listener', async () => {
  const { app } = setup()
  const address = await app.listen({ host: readConfig({}).host, port: 0 })
  const health = new URL('/api/health', address)
  const local = await fetch(health, { headers: { Origin: health.origin } })
  expect(local.status).toBe(200)
  expect(await local.json()).toEqual({ ready: true })
  const other = await fetch(health, { headers: { Origin: `https://${health.host}` } })
  expect(other.status).toBe(403)
  expect(await other.json()).toEqual({ error: 'Local requests only' })
})

it('listens only on loopback, rejects other hosts and origins, and releases its socket and database', async () => {
  const { app, db } = setup()
  const host = readConfig({}).host
  const address = await app.listen({ host, port: 0 })
  expect(app.server.address()).toMatchObject({ address: '127.0.0.1' })
  const url = '/api/health'
  const localHost = new URL(address).host
  expect((await fetch(address + url)).status).toBe(200)
  const badHost = await app.inject({ url, headers: { host: 'example.invalid' } })
  expect(badHost.statusCode).toBe(403)
  const badOrigin = await app.inject({ url, headers: { host: localHost, origin: 'null' } })
  expect(badOrigin.statusCode).toBe(403)
  await app.close()
  expect(app.server.listening).toBe(false)
  expect(db.isOpen).toBe(false)
})
