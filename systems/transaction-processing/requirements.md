# Transaction Processing: requirements

A fictional transaction flow used as the reference example for Orchestration Studio. Every service is simulated, and no real money moves.

## Goal

Accept a transaction only when it is valid, the account has enough funds, compliance screening passes, and the ledger successfully reserves the funds.

## Components

| Component | Responsibility |
|---|---|
| Transaction Service | Orchestrates the flow and owns the transaction status. |
| Ledger | Holds balances. Operations: **Get available balance**, **Reserve funds**. |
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
4. Retrieve the available balance from the Ledger.
5. Check for sufficient funds: the available balance must be at least the amount.
6. Call Compliance Screening.
7. Reserve the funds on the Ledger.
8. Return **accepted**.

## Business rules

- **BR-1:** The amount must be a positive integer in minor units.
- **BR-2:** Supported currencies are GBP, EUR and USD.
- **BR-3:** A transaction whose amount equals the available balance is accepted.
- **BR-4:** A compliance timeout is treated as a rejection, not a retry.
- **BR-5:** Funds are reserved only after compliance passes **and** the ledger confirms the reservation.
- **BR-6:** On acceptance, the available balance is reduced by the amount and the reserved amount equals the amount.
- **BR-7:** The terminal transaction status always matches the outcome (`accepted` or `rejected`).
- **BR-8:** On any rejection, no funds are reserved and no later step runs.

## Outcomes

| Outcome | Reason | Trigger |
|---|---|---|
| accepted | (none) | All checks passed and funds were reserved. |
| rejected | `invalid_amount` | Amount ≤ 0. |
| rejected | `unsupported_currency` | Currency is not GBP, EUR or USD. |
| rejected | `insufficient_funds` | Available balance < amount. |
| rejected | `compliance_failed` | Screening returned `failed` (or any status other than `passed` or `timeout`). |
| rejected | `compliance_timeout` | Screening returned `timeout`. |
| rejected | `ledger_failure` | The ledger did not return `reserved`. |

## Simulation state

| Key | Initial | Meaning |
|---|---|---|
| `status` | `received` | Becomes `accepted` or `rejected`. |
| `availableBalance` | 0 | Balance retrieved from the ledger, reduced by the amount on acceptance. |
| `reservedAmount` | 0 | Funds reserved for this transaction. |
| `rejectionReason` | null | Set on rejection. |

## Simplifications (Phase 1)

- Mocked services return one fixed response per run. The response does not depend on the account or the amount.
- Timeouts are modelled as a response value. No real time passes.
- There are no retries, no asynchronous processing and no reservation release.
