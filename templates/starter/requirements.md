# Expense Approval: requirements

A starter system created by `orchestration-studio init`. It is deliberately small: replace it with your own system, or keep it as a reference. Every service is simulated.

## Goal

Approve an expense claim only when the amount is positive and within the department's remaining budget.

## Components

| Component | Responsibility |
|---|---|
| Expense Service | Receives expense claims and owns their status. |
| Budget Service | Operation: **Get remaining budget** (`found` with `remaining` in cents, or `unavailable`). |

## Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `department` | string | engineering | Sent to the Budget Service. |
| `amount` | integer | 12000 | Minor units (cents). Must be positive. |

## Rules

1. A claim whose amount is not positive is **rejected** (`invalid_amount`) without calling the Budget Service.
2. If the remaining budget cannot be read, the claim is **rejected** (`budget_unavailable`). It is never approved blindly.
3. A claim up to and including the remaining budget is **approved**; above it, **rejected** (`over_budget`).
4. The terminal `status` in state always matches the outcome.
