# Transaction Processing: requirements

A fictional transaction flow used as the reference example for Orchestration Studio. Every service is simulated, and no real money moves.

## Goal

Accept a transaction only when it is valid, the account is open, the account has enough funds, its fraud risk is below the review threshold, compliance screening passes, and the ledger successfully reserves the funds. Hold the transaction for manual review instead of processing it further if its fraud risk is high, the fraud service cannot answer, or compliance screening times out.

## Components

| Component | Responsibility |
|---|---|
| Transaction Service | Orchestrates the flow and owns the transaction record. |
| Account Service | Holds account lifecycle status. Operation: **Get account status**. Response: `status`, one of `OPEN`, `CLOSED`, `IN_CLOSURE` or `SEIZED`. |
| Ledger | Holds balances. Operations: **Get available balance**, **Reserve funds**. |
| Fraud Scoring | Scores fraud risk. Operation: **Score fraud risk**. Response: `status` (`ok`, `unavailable` or `timeout`) and, when `ok`, `riskScore` (a number from 0 to 100; higher is riskier). |
| Compliance Screening | Screens transactions. Operation: **Screen transaction** (`passed`, `failed` or `timeout`). |

## Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `amount` | integer | 2500 | Integer minor currency units (2500 = 25.00). |
| `currency` | string | GBP | ISO 4217 code. |
| `accountId` | string | acc-001 | Account to debit. |

Input that is malformed (missing fields, wrong types, fractional amounts) is refused before the flow starts. It does not count as a rejected transaction.

## Flow

1. Receive the transaction.
2. Validate the amount: it must be greater than zero.
3. Validate the currency: it must be one of GBP, EUR or USD.
4. Check the account status with the Account Service:
   1. If the status is `OPEN`, continue.
   2. If it is `CLOSED`, `IN_CLOSURE` or `SEIZED`, **reject** (`account_invalid_status`) and stop.
   3. If the service is unavailable or timed out, **reject** (`account_status_unknown`) and stop.
5. Retrieve the available balance from the Ledger.
6. Check for sufficient funds: the available balance must be at least the amount.
7. Obtain a fraud risk score from Fraud Scoring. In this order:
   1. If the service is unavailable or timed out, mark the transaction **pending review** (`fraud_service_unavailable`) and stop.
   2. If the score is 80 or higher, mark it **pending review** (`high_fraud_risk`) and stop.
   3. Otherwise continue. In every pending review case, no funds are reserved.
8. Call Compliance Screening. If it fails, **reject** (`compliance_failed`); if it times out, mark the transaction **pending review** (`compliance_timeout`). In both cases stop; no funds are reserved.
9. Reserve the funds on the Ledger. If the ledger fails, **reject** (`ledger_failure`).
10. Return **accepted**, recording the reserved amount and the balance left.

## Business rules

- **BR-1:** The amount must be a positive integer in minor units.
- **BR-2:** Supported currencies are GBP, EUR and USD.
- **BR-3:** A transaction whose amount equals the available balance is accepted.
- **BR-4:** A compliance timeout puts the transaction into **pending review**. It is not a rejection and not a retry. No funds are reserved and no later step runs.
- **BR-5:** Funds are reserved only after compliance passes **and** the ledger confirms the reservation.
- **BR-6:** On acceptance, the available balance is reduced by the amount and the reserved amount equals the amount.
- **BR-7:** The outcome (`accepted`, `rejected` or `pending_review`, with its reason) is the transaction's terminal record. The simulated state holds business data only (the balance observed and the amount reserved), never a copy of the outcome.
- **BR-8:** On any rejection, no funds are reserved and no later step runs.
- **BR-9:** Fraud scoring runs only after sufficient funds are confirmed, and before compliance screening.
- **BR-10:** A valid fraud risk score of 80 or higher puts the transaction into **pending review** with reason `high_fraud_risk`. No funds are reserved, and compliance screening and later steps do not run.
- **BR-11:** A valid fraud risk score below 80 continues through the existing flow unchanged.
- **BR-13:** A fraud risk score is any number from 0 to 100 inclusive. Fractional scores are valid (for example 79.99 continues and 80.5 is high risk).
- **BR-14:** *(Changed in format 2.)* A malformed fraud response (a missing, non-numeric or out-of-range score, or an unknown status) breaks the Fraud Scoring contract. It is no longer a business outcome: a scenario that mocks one is rejected as a configuration error (`INVALID_SCENARIO`) before it runs. The former reason `invalid_fraud_response` no longer exists. See "Service contracts".
- **BR-15:** If the fraud service is unavailable (status `unavailable` or `timeout`), the transaction goes into **pending review** with reason `fraud_service_unavailable`.
- **BR-16:** A fraud service failure is a business outcome (pending review), not a simulation error. A simulation error means the definition or scenario could not be executed (see "Service failures vs simulation errors").
- **BR-12:** On pending review, no funds are reserved and no later step runs, whatever the reason.
- **BR-17:** The account status is checked after the currency is validated and before the balance is retrieved.
- **BR-18:** Only an `OPEN` account continues. Status values are case-sensitive, so `open` is not `OPEN`.
- **BR-19:** An account that is `CLOSED`, `IN_CLOSURE` or `SEIZED` is **rejected** with reason `account_invalid_status`. The balance is not retrieved, no funds are reserved and no later step runs.
- **BR-20:** An account service that cannot answer (`unavailable` or `timeout`) **rejects** the transaction with reason `account_status_unknown`. No later step runs. Like fraud failures (BR-16), this is a business outcome, not a simulation error. *(Changed in format 2:)* a missing, null, non-text or unrecognised status breaks the Account Service contract and is a configuration error (`INVALID_SCENARIO`), not a rejection.

## Outcomes

| Outcome | Reason | Trigger |
|---|---|---|
| accepted | (none) | All checks passed and funds were reserved. |
| rejected | `invalid_amount` | Amount ≤ 0. |
| rejected | `unsupported_currency` | Currency is not GBP, EUR or USD. |
| rejected | `account_invalid_status` | Account status is `CLOSED`, `IN_CLOSURE` or `SEIZED`. |
| rejected | `account_status_unknown` | The account service is unavailable or timed out. |
| rejected | `insufficient_funds` | Available balance < amount. |
| rejected | `compliance_failed` | Screening returned `failed`. |
| pending_review | `fraud_service_unavailable` | Fraud service returned status `unavailable` or `timeout`. |
| pending_review | `high_fraud_risk` | Valid fraud risk score ≥ 80. |
| pending_review | `compliance_timeout` | Screening returned `timeout`. |
| rejected | `ledger_failure` | The ledger returned `failed`. |

Each row is its own outcome node in `system.json`, so every reason is visible in the diagram (Presenter mode can group them by result).

## Simulation state

| Key | Initial | Meaning |
|---|---|---|
| `availableBalance` | 0 | Balance retrieved from the ledger, reduced by the amount on acceptance. |
| `reservedAmount` | 0 | Funds reserved for this transaction (set on acceptance). |

The outcome and its reason are the terminal record (BR-7); they are not copied into state.

## Simplifications (Phase 1)

- Mocked services return one fixed response per run. The response does not depend on the account or the amount.
- Timeouts are modelled as a response value. No real time passes.
- This flow retries nothing, has no asynchronous steps and never releases a reservation.
- Service failures (unavailability, timeouts) are declared response statuses that the flow branches on. No real time passes.
- Pending review is a terminal outcome of this flow. The manual review itself, and what happens after it, is not modelled.

## Service failures vs simulation errors

- **Simulated service failure:** a mocked service returns a response that represents a failure, such as `{ "status": "unavailable" }`. The flow handles it and the run **completes** with a business outcome (here, `pending_review`). Scenarios assert these with `expect.outcome`.
- **Simulation error:** the engine could not execute the definition, for example an `INVALID_REFERENCE` or `TYPE_MISMATCH`. The run ends with status `error` and **no business outcome**. It means the definition or scenario is wrong, not that a service failed. Every response the fraud contract allows leads to a business outcome; a response it does not allow is rejected before the run (`INVALID_SCENARIO`).

## Service contracts

Every operation declares its response contract in `system.json` (statuses and their fields). The workflow relies on it, so it has no type or range checks of its own:

| Operation | Statuses (fields) |
|---|---|
| Get account status | `OPEN`, `CLOSED`, `IN_CLOSURE`, `SEIZED`, `unavailable`, `timeout` |
| Get available balance | no status; `availableBalance` (integer) |
| Score fraud risk | `ok` (`riskScore`: number 0–100), `unavailable`, `timeout` |
| Screen transaction | `passed`, `failed`, `timeout` |
| Reserve funds | `reserved` (`reservationId`), `failed` |

A mocked response that breaks a contract (an unknown status such as `open` or `FROZEN`, a missing or non-numeric score, a score outside 0–100) is a **configuration error**: the scenario is rejected with `INVALID_SCENARIO` and the exact field, before anything runs. Earlier versions modelled such responses as business outcomes (`invalid_fraud_response`, and `account_status_unknown` for a malformed status). Those cases are now checked in `transaction-processing.test.ts` ("service contracts"), and no business path depends on them.

