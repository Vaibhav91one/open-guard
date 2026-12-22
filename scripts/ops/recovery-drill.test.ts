import assert from 'node:assert/strict'
import { it } from 'vitest'
import { syntheticRecoveryDrill } from './recovery-drill'

const identity = { runId: 'synthetic-run-01', checkpointId: 'synthetic-checkpoint-01' }
const request = Object.freeze({ ...identity, requestId: 'synthetic-request-01', kind: 'request' })
const receipt = Object.freeze({ ...request, kind: 'receipt', receiptId: 'synthetic-receipt-01', status: 'confirmed' })
const pending = Object.freeze([request])
const confirmed = Object.freeze([request, receipt])
const stage = Object.freeze({ version: 1, ...identity, observationId: 'synthetic-observation-01', kind: 'stage', value: 'review' })
const cursor = Object.freeze({ version: 1, ...identity, observationId: 'synthetic-observation-02', kind: 'cursor', value: 7 })
const checkpoint = Object.freeze([stage, cursor])

const stopped = 'Requested but unconfirmed. Stop here; no retry.'
const exact = `Fictional receipt synthetic-receipt-01 confirmed. No action.\nCheckpoint: ${JSON.stringify(checkpoint)}`
const uncertain = 'Uncertain evidence. No action; no retry.'

it('stops at a request on both reads, even with a confirmed snapshot in between', () => {
  assert.equal(syntheticRecoveryDrill(pending, checkpoint), stopped)
  assert.equal(syntheticRecoveryDrill(confirmed, checkpoint), exact)
  assert.equal(syntheticRecoveryDrill(pending, checkpoint), stopped)
})

it('reports both observations twice in canonical order without advancing or freezing the input', () => {
  const ledger = confirmed.map(row => ({ ...row }))
  const observations = checkpoint.map(({ value, ...row }) => ({ value, ...row }))
  const before = JSON.stringify([ledger, observations])
  for (let read = 0; read < 2; read++) {
    assert.equal(syntheticRecoveryDrill(ledger, observations), exact)
    assert.equal(JSON.stringify([ledger, observations]), before)
    assert.ok([ledger, observations, ...ledger, ...observations].every(item => !Object.isFrozen(item)))
  }
})

it.each([
  ['missing request', [], checkpoint],
  ['orphan receipt', [receipt], checkpoint],
  ['empty receipt slot', [request, undefined], checkpoint],
  ['duplicate receipt', [request, receipt, receipt], checkpoint],
  ['conflicting receipts', [request, receipt, { ...receipt, status: 'failed' }], checkpoint],
  ['mismatched receipt', [request, { ...receipt, requestId: 'synthetic-request-02' }], checkpoint],
  ['missing checkpoint', confirmed, []],
  ['missing cursor', confirmed, [stage]],
  ['ambiguous checkpoint', confirmed, [stage, cursor, cursor]],
  ['corrupt cursor', confirmed, [stage, { ...cursor, value: '7' }]],
  ['mismatched checkpoint', confirmed, [stage, { ...cursor, checkpointId: 'synthetic-checkpoint-02' }]],
  ['incomplete checkpoint with a request alone', pending, [stage]],
] as const)('reports uncertainty without partial output on both reads: %s', (_, ledger, observations) => {
  const before = JSON.stringify([ledger, observations])
  assert.equal(syntheticRecoveryDrill(ledger, observations), uncertain)
  assert.equal(syntheticRecoveryDrill(confirmed, checkpoint), exact)
  assert.equal(syntheticRecoveryDrill(ledger, observations), uncertain)
  assert.equal(JSON.stringify([ledger, observations]), before)
})

it('requires exactly the two snapshots', () => {
  for (const args of [[], [confirmed], [confirmed, checkpoint, receipt]]) {
    assert.equal(Reflect.apply(syntheticRecoveryDrill, undefined, args), uncertain)
  }
})
