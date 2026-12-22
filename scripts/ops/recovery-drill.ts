import { syntheticCheckpointFixture } from './checkpoint-fixture'
import { syntheticRecoveryFixture } from './recovery-fixture'

const uncertain = 'Uncertain evidence. No action; no retry.'

// Both readers pin the same fictional run and checkpoint. Report text only.
export function syntheticRecoveryDrill(ledger: readonly unknown[], observations: readonly unknown[]) {
  if (arguments.length !== 2) return uncertain

  const receipt = syntheticRecoveryFixture(ledger)
  const checkpoint = syntheticCheckpointFixture(observations)
  if (checkpoint.blocked) return uncertain
  if (receipt.receiptState === 'requested') return 'Requested but unconfirmed. Stop here; no retry.'
  if (receipt.receiptState !== 'confirmed') return uncertain

  // R04 accepts only this receipt ID. Never copy or serialize a caller's row.
  return `Fictional receipt synthetic-receipt-01 confirmed. No action.\nCheckpoint: ${checkpoint.formatted}`
}
