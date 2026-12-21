import type { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { fixtureGateBinding, fixtureGateObservation } from './candidate-gate.js'
import { verifiedFixtureDraft } from './fix-broker.js'
import { reviewRevision } from './fix-review-contract.js'
import { transaction } from './ledger.js'

const snapshot = reviewRevision.extend({ recordedAtMs: z.int().nonnegative() })

// Opt-in on a synthetic ledger only. The trusted fixture supplies complete
// snapshots, not an agent verdict or an owner-editable gate. A recheck or a
// changed analysis (even on the same SHA) is a new review version. No feed
// writer, migration of the live ledger or automatic initialization on reopen.
export function installReviewFixture(db: DatabaseSync) {
  transaction(db, () => db.exec(`
    CREATE TABLE fixture_reviews (
      run_id TEXT NOT NULL REFERENCES runs(id), fix_id TEXT NOT NULL,
      intent_id INTEGER NOT NULL REFERENCES effect_intents(id), head TEXT NOT NULL,
      version INTEGER NOT NULL CHECK(version > 0), recorded_at INTEGER NOT NULL,
      binding TEXT, observations TEXT, PRIMARY KEY(run_id, version)
    ) STRICT;
    CREATE TRIGGER review_sequence BEFORE INSERT ON fixture_reviews WHEN
      NEW.version <> (SELECT COALESCE(MAX(version), 0) + 1 FROM fixture_reviews WHERE run_id = NEW.run_id)
      OR EXISTS (SELECT 1 FROM fixture_reviews WHERE
        (run_id = NEW.run_id AND (fix_id <> NEW.fix_id OR intent_id <> NEW.intent_id OR recorded_at > NEW.recorded_at))
        OR (run_id <> NEW.run_id AND (fix_id = NEW.fix_id OR intent_id = NEW.intent_id)))
      BEGIN SELECT RAISE(ABORT, 'Invalid review sequence'); END;
    CREATE TRIGGER review_update BEFORE UPDATE ON fixture_reviews
      BEGIN SELECT RAISE(ABORT, 'Immutable review'); END;
    CREATE TRIGGER review_delete BEFORE DELETE ON fixture_reviews
      BEGIN SELECT RAISE(ABORT, 'Immutable review'); END;
    CREATE TABLE fixture_decisions (
      run_id TEXT PRIMARY KEY, version INTEGER NOT NULL,
      local_intent INTEGER NOT NULL UNIQUE REFERENCES effect_intents(id),
      choice TEXT NOT NULL CHECK(choice IN ('approve', 'reject')),
      reason_digest TEXT NOT NULL, decided_at INTEGER NOT NULL,
      FOREIGN KEY(run_id, version) REFERENCES fixture_reviews(run_id, version)
    ) STRICT;
  `))
}

// The fix is reviewable only while it still matches the sole acknowledged
// broker candidate. In particular, a local patch or a pending draft won't do.
export function currentReview(db: DatabaseSync, runId: string) {
  const row = db.prepare(`SELECT run_id AS runId, fix_id AS fixId, intent_id AS intentId,
    head, version, recorded_at AS recordedAtMs FROM fixture_reviews
    WHERE run_id = ? ORDER BY version DESC LIMIT 1`).get(runId)
  if (!row) return
  const { recordedAtMs, ...revision } = snapshot.parse(row)
  const candidate = verifiedFixtureDraft(db, runId)
  if (!candidate || revision.intentId !== candidate.draft.intentId || revision.head !== candidate.draft.head ||
      recordedAtMs < candidate.reservedAtMs) throw new Error('Unverified fixture revision')
  return { revision, recordedAtMs, ...candidate }
}
export type Review = NonNullable<ReturnType<typeof currentReview>>

// Only the version can differ from the currently verified broker candidate.
// Use the immutable row's own recording time, never that of a later recheck.
export function decisionReview(db: DatabaseSync, current: Review, version: number): Review {
  const { runId, fixId, intentId, head } = current.revision
  if (version === current.revision.version) return current
  const row = db.prepare(`SELECT recorded_at FROM fixture_reviews
    WHERE run_id = ? AND version = ? AND fix_id = ? AND intent_id = ? AND head = ?`)
    .get(runId, version, fixId, intentId, head)
  const recordedAtMs = snapshot.shape.recordedAtMs.parse(row?.recorded_at)
  if (recordedAtMs < current.reservedAtMs) throw new Error('Unverified decision revision')
  return { ...current, revision: { ...current.revision, version }, recordedAtMs }
}

function decode(value: unknown) {
  if (typeof value !== 'string' || value.length > 4096) return
  try { return JSON.parse(value) as unknown } catch { return }
}

// Display lifetime only, read in the same snapshot as the verified detail.
// No browser clock, new freshness policy or change to the recorded proof.
export function remainingReviewMs(db: DatabaseSync, { revision }: Review, now: number) {
  const row = db.prepare('SELECT binding FROM fixture_reviews WHERE run_id = ? AND version = ?')
    .get(revision.runId, revision.version)
  const { maxEvidenceAgeMs, headObservedAtMs } = fixtureGateBinding.parse(decode(row?.binding))
  return maxEvidenceAgeMs - (now - headObservedAtMs)
}

const blocked = { kind: 'blocked' } as const

// Evaluate raw, independently pinned fixture observations in the same SQLite
// snapshot as the decision. Never read the in-memory gate's latest map or use
// an earlier pass if the newest snapshot is missing, malformed or ambiguous.
export function reviewGate(db: DatabaseSync, review: Review, now: number) {
  const { revision: { runId, head, version }, draft: { fork }, recordedAtMs, reservedAtMs } = review
  // Version, not wall time, closes the prefix. Later rows can have equal or
  // earlier observation times but cannot change an already committed proof.
  const rows = db.prepare(`SELECT binding, observations, recorded_at AS recordedAtMs FROM fixture_reviews
    WHERE run_id = ? AND version <= ? ORDER BY version DESC LIMIT 65`).all(runId, version)
  const latest = rows[0]
  // Bound the synthetic history scan. Never authorize from a truncated prefix.
  if (!latest || rows.length !== version || rows.length > 64) return blocked
  const binding = fixtureGateBinding.safeParse(decode(latest.binding)).data
  if (!binding || !isDeepStrictEqual(binding.revision, { fork, head, version })) return blocked
  const { expected, headObservedAtMs, maxEvidenceAgeMs } = binding
  const observations = decode(latest.observations)
  if (!Array.isArray(observations) || observations.length !== 1) return blocked
  const current = fixtureGateObservation.safeParse(observations[0]).data
  if (!current || current.fork !== fork || current.head !== head || !isDeepStrictEqual(current.analysis, expected) ||
      headObservedAtMs < reservedAtMs || headObservedAtMs > expected.analyzedAtMs ||
      expected.analyzedAtMs > current.observedAtMs || current.observedAtMs > recordedAtMs ||
      recordedAtMs > now || now - headObservedAtMs >= maxEvidenceAgeMs) return blocked

  // Equal-time disagreement for this exact pin survives a reopen, a version
  // change and intervening observations of a different analysis. Only a strictly
  // newer observation can resolve it. Wrong or future rows cannot clear it.
  for (const prior of rows.slice(1)) {
    const history = decode(prior.observations)
    if (!Array.isArray(history)) continue
    for (const item of history) {
      const old = fixtureGateObservation.safeParse(item).data
      if (!old || old.fork !== fork || old.head !== head || !isDeepStrictEqual(old.analysis, expected) ||
          old.observedAtMs > Number(prior.recordedAtMs)) continue
      if (old.observedAtMs > current.observedAtMs || (old.observedAtMs === current.observedAtMs &&
          (old.verdict !== current.verdict || history.length !== 1))) return blocked
    }
  }
  return { kind: current.verdict, analysis: expected, observedAtMs: current.observedAtMs } as const
}
