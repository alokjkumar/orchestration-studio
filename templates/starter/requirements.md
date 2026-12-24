# Expense Approval: requirements

A starter system created by `orchestration-studio init`. It is deliberately small: replace it with your own system, or keep it as a reference. Every service is simulated.

## Goal

Approve an expense claim only when the amount is positive and within the department's remaining budget.

## Components

| Component | Responsibility |
|---|---|
| Expense Service | Receives expense claims and decides on them. |
| Budget Service | Operation: **Get remaining budget** (`found` with `remaining` in cents, or `unavailable`). |

## Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `department` | string | engineering | Sent to the Budget Service. |
| `amount` | integer | 12000 | Minor units (cents). Must be positive. |

## Rules

1. A claim whose amount is not positive is **rejected** (`invalid_amount`) without calling the Budget Service.
2. If the Budget Service is unavailable, the claim is **rejected** (`budget_unavailable`). It is never approved blindly.
3. A claim up to and including the remaining budget is **approved**, and the approved amount is recorded; above it, **rejected** (`over_budget`).
4. The outcome (with its reason) is the claim's terminal record. `approvedAmount` stays 0 unless the claim is approved.

## Service contract

**Get remaining budget** returns `found` (with `remaining`, an integer in cents) or `unavailable`. The flow relies on this contract: a mocked response that breaks it is a configuration error (`INVALID_SCENARIO`), not a rejection.
