import { randomUUID } from 'node:crypto'
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { createLedger, openLedger } from '../src/ledger.js'
import { target } from '../src/run-contract.js'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'og-storage-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))
  const directory = join(root, 'private')
  return { directory, file: join(directory, 'runs.sqlite'), other: join(root, 'other') }
}

it('creates private storage and reopens the same uncompleted reservation without redispatch', () => {
  const { directory, file } = fixture()
  const input = { ...target, limits: { minutes: 1, costCents: 1, maxFixes: 1 as const }, replayKey: randomUUID() }
  const db = openLedger(directory)
  const claim = createLedger(db).reserve(input)
  db.close()
  expect(claim.kind).toBe('reserved')
  expect(lstatSync(directory).mode & 0o777).toBe(0o700)
  expect(lstatSync(file).mode & 0o777).toBe(0o600)
  const reopened = openLedger(directory)
  onTestFinished(() => reopened.close())
  const ledger = createLedger(reopened)
  expect(ledger.reserve(input)).toEqual({ ...claim, kind: 'replay' })
  expect(ledger.reserve({ ...input, replayKey: randomUUID() })).toEqual({ kind: 'conflict' })
})

it('rejects a linked or shared directory without creating a database or changing permissions', () => {
  const { directory, other } = fixture()
  mkdirSync(other, { mode: 0o700 })
  symlinkSync(other, directory)
  expect(() => openLedger(directory)).toThrow(/private/)
  chmodSync(other, 0o750)
  expect(() => openLedger(other)).toThrow(/private/)
  expect(lstatSync(other).mode & 0o777).toBe(0o750)
  expect(readdirSync(other)).toEqual([])
})

it.each(['symlink', 'hard link', 'shared', 'directory', 'journal link'])('refuses a %s at the ledger without modifying the fixture', kind => {
  const { directory, file, other } = fixture()
  mkdirSync(directory, { mode: 0o700 })
  writeFileSync(other, 'fixture', { mode: 0o600 })
  if (kind === 'symlink') symlinkSync(other, file)
  if (kind === 'hard link') linkSync(other, file)
  if (kind === 'shared') {
    writeFileSync(file, 'fixture')
    chmodSync(file, 0o604)
  }
  if (kind === 'directory') mkdirSync(file, { mode: 0o700 })
  if (kind === 'journal link') symlinkSync(other, file + '-journal')
  const entries = readdirSync(directory)
  expect(() => openLedger(directory)).toThrow(/private/)
  expect(readdirSync(directory)).toEqual(entries)
  expect(readFileSync(other, 'utf8')).toBe('fixture')
  if (kind === 'shared') {
    expect(lstatSync(file).mode & 0o777).toBe(0o604)
    expect(readFileSync(file, 'utf8')).toBe('fixture')
  }
})

it.each(['directory', 'database'])('refuses a foreign-owned %s without changing real ownership', kind => {
  const { directory, file } = fixture()
  mkdirSync(directory, { mode: 0o700 })
  const owner = lstatSync(directory).uid
  if (kind === 'database') writeFileSync(file, 'fixture', { mode: 0o600 })
  const uid = vi.spyOn(process, 'getuid')
  try {
    if (kind === 'database') uid.mockReturnValueOnce(owner)
    uid.mockReturnValueOnce(owner + 1)
    expect(() => openLedger(directory)).toThrow(/private/)
  } finally {
    uid.mockRestore()
  }
  if (kind === 'database') expect(readFileSync(file, 'utf8')).toBe('fixture')
  else expect(readdirSync(directory)).toEqual([])
})
