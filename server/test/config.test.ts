import { expect, it } from 'vitest'
import { readConfig } from '../src/config.js'

it('defaults to IPv4 loopback and accepts decimal port boundaries', () => {
  expect(readConfig({})).toEqual({ host: '127.0.0.1', port: 3000 })
  for (const port of [1, 65535]) {
    expect(readConfig({ HOST: '127.0.0.1', PORT: String(port) })).toEqual({ host: '127.0.0.1', port })
  }
})

it.each(['', 'localhost', '0.0.0.0', '::', '192.0.2.1', '127.0.0.1 '])('rejects host %j', HOST => {
  expect(() => readConfig({ HOST })).toThrow(/HOST/)
})

it.each(['', '0', '65536', ' 80', '12px', '1.1', '1e2', '0x50', '-1', '80\n'])('rejects port %j', PORT => {
  expect(() => readConfig({ PORT })).toThrow(/PORT/)
})
