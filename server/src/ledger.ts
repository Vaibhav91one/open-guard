import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { listSize, maxCostCents, maxMinutes, runView, target, type Run, type StartRun } from './run-contract.js'
import type { EchoResult } from './omega.js'

function requirePrivate(entry: Stats, directory = false) {
  const valid = directory ? entry.isDirectory() : entry.isFile() && entry.nlink === 1
  if (!valid || entry.uid !== process.getuid?.() || (entry.mode & 0o077) !== 0) {
    throw new Error('Expected private owner-only ledger storage')
  }
}

export function openLedger(directory: string) {
  const root = resolve(directory)
  if (!lstatSync(root, { throwIfNoEntry: false })) mkdirSync(root, { mode: 0o700 })
  requirePrivate(lstatSync(root), true)

  // Check links themselves, including any recovery files, before SQLite can
  // open or modify them. Never repair an existing path's permissions.
  const file = join(root, 'runs.sqlite')
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const sidecar = lstatSync(file + suffix, { throwIfNoEntry: false })
    if (sidecar) requirePrivate(sidecar)
  }
  if (!lstatSync(file, { throwIfNoEntry: false })) closeSync(openSync(file, 'wx', 0o600))
  requirePrivate(lstatSync(file))
  return new DatabaseSync(file)
}

// Only synchronous local changes belong inside this boundary. A crash after
// reservation leaves a durable Requested record, never permission to redispatch.
function transaction<T>(db: DatabaseSync, write: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = write()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function initialize(db: DatabaseSync) {
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 1000; PRAGMA synchronous = FULL')
  transaction(db, () => {
    const version = db.prepare('PRAGMA user_version').get()?.user_version
    if (version === 1) return
    if (version !== 0) throw new Error('Unsupported ledger version')
    db.exec(`
      CREATE TABLE runs (
        id TEXT PRIMARY KEY, start_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
        fork TEXT NOT NULL CHECK(fork = '${target.fork}'), base TEXT NOT NULL CHECK(base = '${target.base}'),
        minutes INTEGER NOT NULL CHECK(minutes BETWEEN 1 AND ${maxMinutes}),
        cost_cents INTEGER NOT NULL CHECK(cost_cents BETWEEN 1 AND ${maxCostCents}),
        max_fixes INTEGER NOT NULL CHECK(max_fixes = 1),
        state TEXT NOT NULL CHECK(state IN ('Requested', 'Acknowledged', 'Blocked')),
        version INTEGER NOT NULL CHECK(version > 0), omega_run_id TEXT UNIQUE, omega_checkpoint_id TEXT,
        CHECK((state = 'Acknowledged') = (omega_run_id IS NOT NULL))
      ) STRICT;
      CREATE TABLE events (
        run_id TEXT NOT NULL REFERENCES runs(id), sequence INTEGER NOT NULL CHECK(sequence > 0),
        time TEXT NOT NULL, step TEXT NOT NULL, kind TEXT NOT NULL, summary TEXT NOT NULL,
        PRIMARY KEY(run_id, sequence)
      ) STRICT;
      CREATE TABLE fixes (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), base TEXT NOT NULL,
        digest TEXT NOT NULL, head TEXT NOT NULL, gate TEXT NOT NULL, version INTEGER NOT NULL CHECK(version > 0),
        UNIQUE(run_id, digest)
      ) STRICT;
      CREATE TABLE decisions (
        fix_id TEXT NOT NULL REFERENCES fixes(id), head TEXT NOT NULL, analysis_id TEXT, analysis_time TEXT,
        choice TEXT NOT NULL, reason TEXT NOT NULL, actor TEXT NOT NULL, time TEXT NOT NULL,
        PRIMARY KEY(fix_id, head)
      ) STRICT;
      CREATE TABLE effect_intents (
        id INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id), action TEXT NOT NULL,
        identity TEXT NOT NULL, state TEXT NOT NULL, UNIQUE(action, identity)
      ) STRICT;
      CREATE TABLE receipts (
        intent_id INTEGER PRIMARY KEY REFERENCES effect_intents(id), remote_ref TEXT, head TEXT, omega_ack TEXT,
        CHECK(omega_ack IS NOT NULL OR (remote_ref IS NOT NULL AND head IS NOT NULL))
      ) STRICT;
      CREATE TABLE audits (
        owner TEXT NOT NULL, action TEXT NOT NULL, key TEXT NOT NULL,
        fingerprint TEXT NOT NULL, response TEXT NOT NULL,
        PRIMARY KEY(owner, action, key)
      ) STRICT;
      PRAGMA user_version = 1;
    `)
  })
}

export function createLedger(db: DatabaseSync) {
  initialize(db)

  function list(replayKey?: string) {
    const select = `SELECT id, start_key AS replayKey, created_at AS createdAt, fork, base,
      minutes, cost_cents AS costCents, max_fixes AS maxFixes, state AS status, version FROM runs`
    const rows = replayKey === undefined
      ? db.prepare(`${select} ORDER BY rowid DESC LIMIT ?`).all(listSize)
      : db.prepare(`${select} WHERE start_key = ?`).all(replayKey)
    return rows.map(({ minutes, costCents, maxFixes, ...row }) =>
      runView.parse({ ...row, limits: { minutes, costCents, maxFixes } }))
  }

  function event(run: Run, summary: string) {
    db.prepare(`INSERT INTO events VALUES (?, ?, ?, 'start', ?, ?)`)
      .run(run.id, run.version, new Date().toISOString(), run.status, summary)
  }

  function reserve(input: StartRun) {
    const { fork, base, limits, replayKey } = input
    const { minutes, costCents, maxFixes } = limits
    const fingerprint = createHash('sha256').update(JSON.stringify([fork, base, minutes, costCents, maxFixes])).digest('hex')
    return transaction(db, () => {
      const audit = db.prepare(`SELECT fingerprint, response FROM audits
        WHERE owner = 'owner' AND action = 'start' AND key = ?`).get(replayKey)
      if (audit) {
        if (audit.fingerprint !== fingerprint) return { kind: 'conflict' } as const
        return { kind: 'replay', run: runView.parse(JSON.parse(String(audit.response))) } as const
      }
      // A new key cannot get around an in-flight or stranded start.
      if (db.prepare(`SELECT 1 FROM runs WHERE state = 'Requested' LIMIT 1`).get()) {
        return { kind: 'conflict' } as const
      }
      const run: Run = { ...input, id: randomUUID(), createdAt: new Date().toISOString(), status: 'Requested', version: 1 }
      db.prepare(`INSERT INTO runs (id, start_key, created_at, fork, base, minutes, cost_cents, max_fixes, state, version)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(run.id, replayKey, run.createdAt, fork, base, minutes, costCents, maxFixes, run.status, run.version)
      db.prepare(`INSERT INTO effect_intents (run_id, action, identity, state) VALUES (?, 'start', ?, ?)`).run(run.id, replayKey, run.status)
      db.prepare(`INSERT INTO audits VALUES ('owner', 'start', ?, ?, ?)`).run(replayKey, fingerprint, JSON.stringify(run))
      event(run, 'Local echo requested. Acknowledgment not confirmed.')
      return { kind: 'reserved', run } as const
    })
  }

  function finish(request: Run, result: EchoResult) {
    const { status } = result
    const run = { ...request, version: request.version + 1, status }
    const ack = result.status === 'Acknowledged' ? result.id : null
    return transaction(db, () => {
      const changed = db.prepare(`UPDATE runs SET state = ?, version = ?, omega_run_id = ?
        WHERE id = ? AND start_key = ? AND version = ? AND state = 'Requested'`)
        .run(status, run.version, ack, run.id, run.replayKey, request.version)
      if (changed.changes !== 1) throw new Error('Stale run')
      const intent = db.prepare(`UPDATE effect_intents SET state = ?
        WHERE run_id = ? AND action = 'start' AND identity = ? AND state = 'Requested' RETURNING id`)
        .get(status, run.id, run.replayKey)
      if (!intent) throw new Error('Missing intent')
      if (ack) db.prepare('INSERT INTO receipts (intent_id, omega_ack) VALUES (?, ?)').run(intent.id!, ack)
      const audit = db.prepare(`UPDATE audits SET response = ?
        WHERE owner = 'owner' AND action = 'start' AND key = ?`).run(JSON.stringify(run), run.replayKey)
      if (audit.changes !== 1) throw new Error('Missing audit')
      const summary = {
        Requested: 'Acknowledgment unknown. Do not repeat this start.',
        Blocked: 'Echo unavailable. Nothing dispatched.',
        Acknowledged: 'Local echo acknowledged.',
      }
      event(run, summary[status])
      return run
    })
  }

  return { list, reserve, finish }
}
