# Customer Onboarding Platform: requirements

A fictional centralised onboarding platform. Several customer-facing products (a mobile app, a website, an in-store kiosk, and so on) used to register customers in their own ways. The platform gives them one reusable capability: send a registration and get back a clear onboarding outcome. Every service is simulated, and all data is synthetic.

This is the **workshop baseline**. It is deliberately simple. Email verification, retry policies and asynchronous continuation are planned extensions (see "Not in the baseline").

## Goal

Register each new customer exactly once. Create an account only when the Customer Directory confirms that no account exists for the customer's email, and tell existing customers to sign in instead. When a service can't give a trustworthy answer, fail safely: never create an account on a guess.

## Components

| Component | Responsibility |
|---|---|
| Onboarding Orchestrator | Receives registrations from products, coordinates onboarding and owns the registration record. All decisions in this flow are made here. |
| Customer Directory | Knows which customers already have an account. Operation: **Find customer by email** (`found`, `not_found`, or `unavailable` / `timeout` when it cannot answer). |
| Account Service | Creates accounts. Operation: **Create account** (`created` with an `accountId`, `failed`, or `unavailable` / `timeout` when it cannot answer). |

## Input

| Field | Type | Notes |
|---|---|---|
| `fullName` | string | The customer's name. Must not be empty. |
| `email` | string | The customer's email address. Also identifies an existing account. Must not be empty. |
| `sourceProduct` | string | The product that sent the registration, e.g. `mobile-app`. Must not be empty. |

There are no defaults: a registration must state all three fields. A request that leaves a field out entirely, or sends the wrong type, is **malformed**. It is refused before the flow starts and does not count as a rejected registration. A field that is present but empty is a **rejected** registration (BR-1).

## Flow

1. Receive the registration request.
2. **Validate registration:** the name, email and originating product must each be non-empty, checked in that order.
3. **Check for an existing customer:** look up the email in the Customer Directory.
   - `found`: tell the customer to **sign in** (no account is created).
   - `not_found`: continue to account creation.
   - `unavailable` or `timeout`: **fail** (directory unavailable).
4. **Create account:** ask the Account Service to create the account.
   - `created` (always with an `accountId`): record the account ID and return **onboarded**.
   - `failed`: **fail** (account creation failed).
   - `unavailable` or `timeout`: **fail** (Account Service unavailable).

## Business rules

- **BR-1 (complete registration):** A registration needs a non-empty name, email and originating product. An incomplete registration is rejected before any service is called. The first missing field is reported.
- **BR-2 (one account per customer):** An account is created only after the Customer Directory gives a definite `not_found`. If the directory says `found`, the customer is directed to sign in.
- **BR-3 (fail safe on an uncertain directory):** If the directory is unavailable or times out, onboarding fails and no account is created. The platform never guesses that a customer is new.
- **BR-4 (trustworthy success):** A customer is onboarded only when the Account Service reports `created`. Its contract guarantees that `created` comes with an account ID, which is recorded. Any other answer is a failure.
- **BR-5 (distinguish failure causes):** Failures record why they happened: the directory was unavailable, the Account Service was unavailable, or the Account Service refused. "Unavailable" covers both `unavailable` and `timeout`.
- **BR-6 (single attempt):** Each service is called at most once per registration. There are no retries in the baseline.
- **BR-7 (outcome is the record):** The outcome (`onboarded`, `sign_in_required`, `rejected` or `failed`, with its reason) is the registration's terminal record; it is not copied into state. The account ID is recorded only when the customer is onboarded.
- Service statuses are case-sensitive: `FOUND` is not `found` (see "Service contracts").

## Outcomes

| Outcome | Reason | Trigger |
|---|---|---|
| onboarded | (none) | A new account was created. `accountId` holds its ID. |
| sign_in_required | `account_exists` | The directory already has an account for this email. |
| rejected | `missing_name`, `missing_email`, `missing_source_product` | The registration is incomplete (BR-1). |
| failed | `directory_unavailable` | The directory was unavailable or timed out. |
| failed | `account_service_unavailable` | The Account Service was unavailable or timed out. |
| failed | `account_creation_failed` | The Account Service reported `failed`. |

Each row is its own outcome node in `system.json` (the three `rejected` reasons too), so every reason is visible in the diagram. Presenter mode can group them by result.

## State

| Key | Initial | Meaning |
|---|---|---|
| `accountId` | null | The new account's ID; set only when onboarded. |

## Open product questions

These were decided for the baseline and are worth discussing in the workshop:

1. **What counts as "present"?** The baseline only rejects empty values. A name of spaces, or an email without an `@`, passes. The engine has no trimming or pattern matching (see "Modelling limitations").
2. **Should originating products be restricted?** Any non-empty `sourceProduct` is accepted. A real platform might accept only registered products.
3. **Is email the identity?** An existing account is found by email alone. Case and formatting (`Alex@Example.com` and `alex@example.com`) are left to the Customer Directory.
4. **What should a customer see when a service fails?** The baseline returns `failed` with a reason. It does not say whether the product should ask the customer to try again later. That is a natural place to introduce retry policies.
5. **What if the Account Service says the account already exists?** That could happen if another registration won a race after the directory lookup. The baseline's Account Service contract has no such status. Adding one (for example `already_exists`) would make `validate` point at the decision that must handle it, which might map it to `sign_in_required`.
6. **Report every missing field, or the first?** The baseline reports the first missing field only.

## Not in the baseline

Planned workshop extensions, deliberately not modelled yet:

- Email verification before account activation.
- Retry and failure-handling policies.
- Asynchronous continuation after verification.

## Service contracts

Each operation declares its response contract in `system.json`, and the flow relies on it:

| Operation | Statuses (fields) |
|---|---|
| Find customer by email | `found`, `not_found`, `unavailable`, `timeout` |
| Create account | `created` (`accountId`), `failed`, `unavailable`, `timeout` |

**Changed in format 2 (deliberate).** Earlier versions of the baseline handled malformed answers as business outcomes: `directory_invalid_response` (a missing, non-text or unrecognised directory status, such as `FOUND`) and `account_invalid_response` (an unrecognised Account Service status, or `created` without an account ID). Those responses now break a contract. A scenario that mocks one is a configuration error (`INVALID_SCENARIO`, naming the field) and never runs, so the two reasons, their outcome paths and their four scenarios were removed. The cases are kept as contract checks in `customer-onboarding.test.ts` ("service contracts"). All other behaviour is unchanged.

## Modelling limitations

- **Validation is limited to "not empty".** The engine compares whole values (`eq`, `neq`, `in`, …) and has no trimming, length or pattern checks, so email format and whitespace-only names cannot be validated.
- **A missing field is malformed input, not a rejection.** The engine refuses requests that omit a declared input. A business rejection for an omitted field would need the field to have a default, which would silently fill in a placeholder name or email.
- **The baseline is single-pass and synchronous, and retries nothing**, by design. The engine supports the workshop extensions: a service node can declare a `retry` policy (tested with mock sequences), and a `wait` node can pause the run until an event such as "email verified" arrives. A simulated retry says nothing about whether the real service is safe to call again; record that assumption with the policy.
