import { expect, it } from 'vitest'
import { readConfig } from '../src/config.js'

it('defaults to IPv4 loopback and accepts decimal port boundaries', () => {
  expect(readConfig({})).toEqual({ host: '127.0.0.1', port: 3000 })
  for (const port of [1, 65535]) {
    expect(readConfig({ HOST: '127.0.0.1', PORT: String(port) })).toEqual({ host: '127.0.0.1', port })
  }
})

it('reserves the fixed echo port before listening only when echo is configured', () => {
  const echo = { OPEN_GUARD_ECHO_TOKEN_FILE: '/synthetic/fixture' }
  expect(() => readConfig({ ...echo, PORT: '4177' })).toThrow(/PORT.*echo/)
  expect(readConfig({ PORT: '4177' }).port).toBe(4177)
  expect(readConfig({ ...echo, PORT: '4178' })).toEqual({ host: '127.0.0.1', port: 4178 })
})

it.each(['', 'localhost', '0.0.0.0', '::', '192.0.2.1', '127.0.0.1 '])('rejects host %j', HOST => {
  expect(() => readConfig({ HOST })).toThrow(/HOST/)
})

it.each(['', '0', '65536', ' 80', '12px', '1.1', '1e2', '0x50', '-1', '80\n'])('rejects port %j', PORT => {
  expect(() => readConfig({ PORT })).toThrow(/PORT/)
})
