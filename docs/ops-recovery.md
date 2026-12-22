# Operator runbook: local fictional recovery evidence

**Inspection only.** Read the files and review records already on hand. Do not infer readiness or authorization, retry a request, or dispatch work from any result here. Root handles actual gates and approvals separately.

## Identify the evidence

Match the round, file list and receipt digest to the review before relying on a verdict. A checksum identifies bytes; a review covers only the candidate it names. For example, [R02](rounds/pr7/r02.md) records a rejected attempt and a separately reviewed correction. The independent passes in [R08](rounds/pr7/r08.md) cover that drill candidate, not later changes. If records are missing, contradictory or for different versions, mark the comparison incomplete. Do not fill gaps from another attempt.

## Read one recovery example

Compare the [drill](../scripts/ops/recovery-drill.ts) with its [test examples](../scripts/ops/recovery-drill.test.ts). These are alternative snapshots, not a sequence of events. Check the **whole** ordered ledger and checkpoint together. Every row must have `runId: synthetic-run-01` and `checkpointId: synthetic-checkpoint-01`.

- **[Ledger](rounds/pr7/r04.md):** The first row is a `request` for `synthetic-request-01`. The only confirming second row is a `receipt` for the same run, checkpoint and request, with `receiptId: synthetic-receipt-01` and `status: confirmed`. A passing review or a file checksum is not this receipt.
- **[Checkpoint](rounds/pr7/r05.md):** Exactly two version `1` observations, in order: `synthetic-observation-01` has stage `review`; `synthetic-observation-02` has cursor `7` (a number, not the string `"7"`). Neither snapshot allows extra rows or fields.

| Evidence in that example | Interpretation |
| --- | --- |
| **Blocked / incomplete:** missing or malformed data, duplicates, conflicts, wrong order or mismatched identities. | “Uncertain evidence. No action; no retry.” Neither receipt nor checkpoint is shown. Even an exact receipt cannot compensate for a missing cursor. |
| **Requested but unconfirmed:** exact checkpoint and one exact request with **no second slot**. | “Requested but unconfirmed. Stop here; no retry.” Still blocked. A second slot that exists but is empty belongs in the uncertain case above. |
| **Exact fictional confirmation:** exact request followed by its exact affirmative receipt, plus the exact checkpoint. | “Fictional receipt synthetic-receipt-01 confirmed. No action.” Only this case shows the checkpoint JSON. Reading it again does not advance the cursor or prove recovery. |

## Keep other clues separate

- [Usage flags](rounds/pr7/r01.md), [reading validity](rounds/pr7/r02.md) and [budget arithmetic](rounds/pr7/r03.md) describe synthetic inputs. Missing, stale or unverified usage evidence sets both refusal flags. Clear flags are not permission. These examples establish no real limit, current meter reading or operational cutoff.
- The [fictional log](rounds/pr7/r06.md) keeps at most the last three allowed rows in arrival order. A `checkpoint` label is not the observation pair. An absent event is not proof it never happened.
- In the [paper snapshot](rounds/pr7/r07.md) the screen is dark, the computer awake and the service stopped. The request does not establish whether the computer wake lock is held. None of these entries measures the actual machine.

**Stop at the description.** Live launch, actual power or wake-lock state, recovery or restart, a six-hour unattended run and any external effects remain unknown. The local evidence proves neither that they happened nor that they did not.
