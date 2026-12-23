# Customer Onboarding Platform: requirements

A fictional centralised onboarding platform. Several customer-facing products (a mobile app, a website, an in-store kiosk, and so on) used to register customers in their own ways. The platform gives them one reusable capability: send a registration and get back a clear onboarding outcome. Every service is simulated, and all data is synthetic.

This is the **workshop baseline**. It is deliberately simple. Email verification, retry policies and asynchronous continuation are planned extensions (see "Not in the baseline").

## Goal

Register each new customer exactly once. Create an account only when the Customer Directory confirms that no account exists for the customer's email, and tell existing customers to sign in instead. When a service can't give a trustworthy answer, fail safely: never create an account on a guess.

## Components

| Component | Responsibility |
|---|---|
| Onboarding Orchestrator | Receives registrations from products, coordinates onboarding and owns the registration status. All decisions in this flow are made here. |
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
   - A missing, non-text or unrecognised status: **fail** (invalid directory response).
4. **Create account:** ask the Account Service to create the account.
   - `created` with a text `accountId`: record the account ID and return **onboarded**.
   - `failed`: **fail** (account creation failed).
   - `unavailable` or `timeout`: **fail** (Account Service unavailable).
   - `created` without an `accountId`, or a missing, non-text or unrecognised status: **fail** (invalid Account Service response).

## Business rules

- **BR-1 (complete registration):** A registration needs a non-empty name, email and originating product. An incomplete registration is rejected before any service is called. The first missing field is reported.
- **BR-2 (one account per customer):** An account is created only after the Customer Directory gives a definite `not_found`. If the directory says `found`, the customer is directed to sign in.
- **BR-3 (fail safe on an uncertain directory):** If the directory is unavailable, times out, or gives an unreadable or unrecognised answer, onboarding fails and no account is created. The platform never guesses that a customer is new.
- **BR-4 (trustworthy success):** A customer is onboarded only when the Account Service reports `created` *and* returns an account ID. Any other answer is a failure.
- **BR-5 (distinguish failure causes):** Failures record why they happened: the directory was unavailable, the directory's answer was invalid, the Account Service was unavailable, the Account Service refused, or its answer was invalid. "Unavailable" covers both `unavailable` and `timeout`.
- **BR-6 (single attempt):** Each service is called at most once per registration. There are no retries in the baseline.
- **BR-7 (consistent status):** The terminal registration status always matches the outcome (`onboarded`, `sign_in_required`, `rejected` or `failed`). The account ID is recorded only when the customer is onboarded.
- Service statuses are case-sensitive: `FOUND` is not `found`.

## Outcomes

| Outcome | Reason | Trigger |
|---|---|---|
| onboarded | (none) | A new account was created. `accountId` holds its ID. |
| sign_in_required | `account_exists` | The directory already has an account for this email. |
| rejected | `missing_name`, `missing_email`, `missing_source_product` | The registration is incomplete (BR-1). |
| failed | `directory_unavailable` | The directory was unavailable or timed out. |
| failed | `directory_invalid_response` | The directory's status was missing, not text, or unrecognised. |
| failed | `account_service_unavailable` | The Account Service was unavailable or timed out. |
| failed | `account_creation_failed` | The Account Service reported `failed`. |
| failed | `account_invalid_response` | The Account Service's status was missing, not text or unrecognised, or it reported `created` without an account ID. |

## State

| Key | Initial | Meaning |
|---|---|---|
| `status` | `received` | The registration status. It ends equal to the outcome. |
| `reason` | null | Why the registration did not complete as onboarded (null when onboarded). |
| `accountId` | null | The new account's ID; set only when onboarded. |

## Open product questions

These were decided for the baseline and are worth discussing in the workshop:

1. **What counts as "present"?** The baseline only rejects empty values. A name of spaces, or an email without an `@`, passes. The engine has no trimming or pattern matching (see "Modelling limitations").
2. **Should originating products be restricted?** Any non-empty `sourceProduct` is accepted. A real platform might accept only registered products.
3. **Is email the identity?** An existing account is found by email alone. Case and formatting (`Alex@Example.com` and `alex@example.com`) are left to the Customer Directory.
4. **What should a customer see when a service fails?** The baseline returns `failed` with a reason. It does not say whether the product should ask the customer to try again later. That is a natural place to introduce retry policies.
5. **What if the Account Service says the account already exists?** That could happen if another registration won a race after the directory lookup. The baseline treats any status other than `created`, `failed`, `unavailable` or `timeout` as an invalid response. A future rule might map it to `sign_in_required`.
6. **Report every missing field, or the first?** The baseline reports the first missing field only.

## Not in the baseline

Planned workshop extensions, deliberately not modelled yet:

- Email verification before account activation.
- Retry and failure-handling policies.
- Asynchronous continuation after verification.

## Modelling limitations

- **Validation is limited to "not empty".** The engine compares whole values (`eq`, `neq`, `in`, …) and has no trimming, length or pattern checks, so email format and whitespace-only names cannot be validated.
- **A missing field is malformed input, not a rejection.** The engine refuses requests that omit a declared input. A business rejection for an omitted field would need the field to have a default, which would silently fill in a placeholder name or email.
- **Single-pass, synchronous flow.** The engine runs one synchronous path to an outcome. Waiting for a customer to verify their email, and resuming later, cannot be modelled as a pause. It would have to be modelled as a separate flow (e.g. "verification received") or as an outcome such as `verification_pending`.
- **Retries.** Mocked responses are fixed per run (one response per operation), so a "first call times out, second succeeds" retry can't be simulated. Cycles are supported, but every call to the same operation returns the same mocked response.
