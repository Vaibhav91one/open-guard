import { createHash, randomUUID } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, type Stats } from 'node:fs'
import { join, resolve } from 'node:path'
import { DatabaseSync, type SQLOutputValue } from 'node:sqlite'
import { eventLimit, listSize, maxCostCents, maxMinutes, runEvent, runView, target, type Run, type StartRun } from './run-contract.js'
import { commandFor, controlView, matchingReceipt, projectControlAck, projectControls, type Command, type Control, type ControlView, type LoopbackWorker } from './control.js'
import { echoWorkerId, type EchoResult } from './omega.js'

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
export function transaction<T>(db: DatabaseSync, write: () => T): T {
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

  const runColumns = `runs.id, start_key AS replayKey, created_at AS createdAt, fork, base,
    minutes, cost_cents AS costCents, max_fixes AS maxFixes, runs.state AS status, version`
  const withIntent = `SELECT ${runColumns}, omega_run_id, omega_checkpoint_id,
    intent.action, intent.identity, intent.state AS intentState, omega_ack FROM runs
    LEFT JOIN effect_intents intent ON intent.id = (SELECT id FROM effect_intents
      WHERE run_id = runs.id AND action IN ('start', 'pause', 'resume', 'cancel') ORDER BY id DESC LIMIT 1)
    LEFT JOIN receipts ON intent_id = intent.id`

  function readRun(row: Record<string, SQLOutputValue>) {
    const { id, replayKey, createdAt, fork, base, minutes, costCents, maxFixes, status, version } = row
    return runView.parse({ id, replayKey, createdAt, fork, base, limits: { minutes, costCents, maxFixes }, status, version })
  }

  function list(replayKey?: string) {
    const select = `SELECT ${runColumns} FROM runs`
    const rows = replayKey === undefined
      ? db.prepare(`${select} ORDER BY rowid DESC LIMIT ?`).all(listSize)
      : db.prepare(`${select} WHERE start_key = ?`).all(replayKey)
    return rows.map(readRun)
  }

  function detail(id: string, worker?: LoopbackWorker) {
    // Only the injected fixture needs an intent. Keep it in the same read snapshot as the event window.
    const source = worker ? withIntent : `SELECT ${runColumns} FROM runs`
    const rows = db.prepare(`SELECT run.*, sequence, time, step, kind, summary
      FROM (${source} WHERE runs.id = ?) run LEFT JOIN events ON events.run_id = run.id
      ORDER BY sequence DESC LIMIT ?`).all(id, eventLimit)
    const first = rows[0]
    if (!first) return
    const events = first.sequence === null ? [] : rows.reverse().map(({ sequence, time, step, kind, summary }) =>
      runEvent.parse({ sequence, time, step, kind, summary }))
    const run = readRun(first)
    const controls = projectControls(run, worker, first)
    return { run, events, log: events.map(event => event.summary).join('\n'), crew: [], ...(controls && { controls }) }
  }

  function startFingerprint({ fork, base, limits: { minutes, costCents, maxFixes } }: StartRun) {
    return createHash('sha256').update(JSON.stringify([fork, base, minutes, costCents, maxFixes])).digest('hex')
  }

  // The fixed echo only commits a terminal version-2 start. A run column,
  // uncommitted row or injected checkpoint receipt is not proof on its own.
  function echoReceipt(run: Run) {
    if (db.isTransaction || run.status !== 'Acknowledged' || run.version !== 2) return
    const row = db.prepare(`SELECT ${runColumns}, omega_ack, audit.fingerprint, audit.response FROM runs
      JOIN effect_intents intent ON intent.run_id = runs.id AND intent.action = 'start'
        AND intent.identity = runs.start_key AND intent.state = 'Acknowledged'
      JOIN receipts ON intent_id = intent.id AND omega_ack = runs.omega_run_id
      JOIN audits audit ON audit.owner = 'owner' AND audit.action = 'start' AND audit.key = runs.start_key
      WHERE runs.id = ? AND runs.start_key = ? AND runs.omega_checkpoint_id IS NULL`).get(run.id, run.replayKey)
    if (!row || row.fingerprint !== startFingerprint(run) || JSON.stringify(readRun(row)) !== JSON.stringify(run)) return
    const saved = runView.parse(JSON.parse(String(row.response)))
    if (JSON.stringify(saved) !== JSON.stringify(run)) return
    return echoWorkerId.safeParse(row.omega_ack).data
  }

  function eventsAfter(id: string, cursor: number) {
    // Keep the cursor predicate on the join: a known run with no newer rows
    // still has a result, in the same read snapshot as the bounded page.
    const rows = db.prepare(`SELECT sequence, time, step, kind, summary
      FROM runs LEFT JOIN events ON events.run_id = runs.id AND sequence > ?
      WHERE runs.id = ? ORDER BY sequence ASC LIMIT ?`).all(cursor, id, eventLimit)
    if (!rows.length) return
    const events = rows[0]!.sequence === null ? [] : rows.map(row => runEvent.parse(row))
    return { runId: id, events, nextCursor: events.at(-1)?.sequence ?? cursor }
  }

  function event(run: Run, summary: string) {
    db.prepare(`INSERT INTO events VALUES (?, ?, ?, 'start', ?, ?)`)
      .run(run.id, run.version, new Date().toISOString(), run.status, summary)
  }

  function reserve(input: StartRun) {
    const { fork, base, limits, replayKey } = input
    const { minutes, costCents, maxFixes } = limits
    const fingerprint = startFingerprint(input)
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

  // The runs.state column describes the start, not the worker's current state.
  // Advance the local version and append a redacted event at each control boundary.
  function advance(command: Command, view: ControlView) {
    const changed = db.prepare(`UPDATE runs SET version = ? WHERE id = ? AND version = ?
      AND state = 'Acknowledged' AND omega_run_id = ? AND omega_checkpoint_id = ?`)
      .run(view.version, command.runId, view.version - 1, command.workerId, command.checkpointId)
    if (changed.changes !== 1) throw new Error('Stale control')
    db.prepare(`INSERT INTO events SELECT ?, COALESCE(MAX(sequence), 0) + 1, ?, ?, ?, ? FROM events WHERE run_id = ?`)
      .run(command.runId, new Date().toISOString(), command.verb, view.status,
        `${command.verb}: ${view.control.state ?? 'Requested'}.`, command.runId)
  }

  function controlFingerprint({ runId, verb, version }: Control) {
    return createHash('sha256').update(JSON.stringify([runId, verb, version])).digest('hex')
  }

  function controlAck(input: Control) {
    // One indexed candidate per verb at most. A second use of the same control
    // key, even on another run, is ambiguous. Never consult or dispatch a worker.
    const rows = db.prepare(`SELECT ${runColumns}, omega_run_id, omega_checkpoint_id,
      intent.action, intent.identity, intent.state AS intentState, omega_ack, audit.fingerprint, audit.response
      FROM effect_intents intent JOIN runs ON runs.id = intent.run_id
      JOIN audits audit ON audit.owner = 'owner' AND audit.action = 'control' AND audit.key = intent.identity
      LEFT JOIN receipts ON intent_id = intent.id
      WHERE intent.action IN ('pause', 'resume', 'cancel') AND intent.identity = ? LIMIT 2`).all(input.replayKey)
    const row = rows[0]
    if (rows.length !== 1 || !row || row.fingerprint !== controlFingerprint(input)) return
    return projectControlAck(input, readRun(row), row)
  }

  function reserveControl(input: Control, worker: LoopbackWorker) {
    const { runId, verb, version, replayKey } = input
    // One key space across all three verbs and all runs. Replays precede freshness checks.
    const fingerprint = controlFingerprint(input)
    const conflict = { kind: 'conflict' } as const
    return transaction(db, () => {
      const audit = db.prepare(`SELECT fingerprint, response FROM audits
        WHERE owner = 'owner' AND action = 'control' AND key = ?`).get(replayKey)
      if (audit) {
        if (audit.fingerprint !== fingerprint) return conflict
        const view = controlView.parse(JSON.parse(String(audit.response)))
        if (view.id !== runId || view.control.verb !== verb || view.control.replayKey !== replayKey ||
            view.version !== version + (view.status === 'Requested' ? 1 : 2)) return conflict
        return { kind: 'replay', view } as const
      }
      const row = db.prepare(`${withIntent} WHERE runs.id = ?`).get(runId)
      if (!row) return { kind: 'missing' } as const
      // A successful fixed echo has no checkpoint or active worker receipt.
      if (row.status !== 'Acknowledged' || !row.omega_checkpoint_id) return conflict
      const run = readRun(row)
      const command = run.version === version && commandFor(input, worker, run, row)
      if (!command) {
        // Certify only an unused key before reservation. A replay or an intent
        // missing its audit cannot rule out an earlier dispatch.
        if (db.prepare(`SELECT 1 FROM effect_intents WHERE action IN ('pause', 'resume', 'cancel') AND identity = ?`)
          .get(replayKey)) return conflict
        return { kind: 'refused', control: { ...input, startKey: run.replayKey } } as const
      }

      const view: ControlView = { ...run, version: version + 1, status: 'Requested', control: { verb, replayKey } }
      advance(command, view)
      db.prepare(`INSERT INTO effect_intents (run_id, action, identity, state) VALUES (?, ?, ?, 'Requested')`)
        .run(runId, verb, replayKey)
      db.prepare(`INSERT INTO audits VALUES ('owner', 'control', ?, ?, ?)`).run(replayKey, fingerprint, JSON.stringify(view))
      return { kind: 'reserved', command, view } as const
    })
  }

  function finishControl(command: Command, requested: ControlView, reply: unknown) {
    const receipt = matchingReceipt(command, reply)
    if (!receipt) return requested
    return transaction(db, () => {
      const view: ControlView = { ...requested, status: 'Acknowledged', version: command.version + 2,
        control: { ...requested.control, state: receipt.state } }
      advance(command, view)
      const intent = db.prepare(`UPDATE effect_intents SET state = 'Acknowledged'
        WHERE run_id = ? AND action = ? AND identity = ? AND state = 'Requested' RETURNING id`)
        .get(command.runId, command.verb, command.replayKey)
      if (!intent) throw new Error('Missing control intent')
      db.prepare('INSERT INTO receipts (intent_id, omega_ack) VALUES (?, ?)').run(intent.id!, JSON.stringify(receipt))
      const audit = db.prepare(`UPDATE audits SET response = ?
        WHERE owner = 'owner' AND action = 'control' AND key = ? AND response = ?`)
        .run(JSON.stringify(view), command.replayKey, JSON.stringify(requested))
      if (audit.changes !== 1) throw new Error('Missing control audit')
      return view
    })
  }

  return { list, detail, echoReceipt, eventsAfter, reserve, finish, controlAck, reserveControl, finishControl }
}
