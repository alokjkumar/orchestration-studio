# Notification Platform: requirements

A fictional centralised notification platform. Product teams submit a notification request, and the platform decides how (and whether) to deliver it. Every service is simulated, and no real messages are sent.

## Goal

Deliver each notification through a channel the recipient has agreed to receive. Use the product team's preferred channel when it is permitted. If SMS is not usable, fall back to email when the recipient has opted into email. Never send through a channel the recipient has not opted into.

## Components

| Component | Responsibility |
|---|---|
| Notification Service | Receives requests, routes them to a channel and owns the request record. |
| Preference Service | Holds communication preferences. Operation: **Get communication preferences** (`found`, `not_found` or `unavailable`; when `found`, `smsOptIn` and `emailOptIn` are true/false). |
| SMS Gateway | Operation: **Send SMS** (`delivered`, `failed` or `timeout`). |
| Email Provider | Operation: **Send email** (`delivered`, `failed` or `timeout`). |

## Input

| Field | Type | Default | Notes |
|---|---|---|---|
| `recipientId` | string | user-001 | The person the notification is for. |
| `message` | string | Your order has shipped. | Must not be empty. |
| `preferredChannel` | string | sms | `sms` or `email`. |

Input that is malformed (missing fields or wrong types) is refused before the flow starts. It does not count as a rejected request.

## Flow

1. Receive the request.
2. Validate the message: it must not be empty.
3. Validate the preferred channel: it must be `sms` or `email`.
4. Retrieve the recipient's communication preferences.
5. Route by preferred channel:
   - **SMS requested**
     - Opted into SMS: send the SMS. If it is delivered, return **delivered** (channel `sms`). If it fails, fall back to email when opted into email; otherwise return **failed**.
     - Not opted into SMS: fall back to email when opted into email; otherwise return **rejected**.
   - **Email requested**
     - Opted into email: send the email.
     - Not opted into email: return **rejected**.
6. Email (direct or fallback): if it is delivered, return **delivered** (channel `email`); otherwise return **failed**.

## Business rules

- **BR-1:** The message must not be empty, and the preferred channel must be `sms` or `email`.
- **BR-2 (consent):** A message is only sent through a channel the recipient has opted into. If preferences cannot be confirmed (the service is unavailable), nothing is sent and the request is rejected.
- **BR-3:** The preferred channel is always tried first when it is permitted.
- **BR-4 (fallback):** Email is the only fallback channel. The platform falls back from SMS to email when SMS is not permitted, or when SMS delivery fails (a `failed` or `timeout` status), provided the recipient has opted into email.
- **BR-5:** SMS is never used as a fallback for email.
- **BR-6:** A request is **rejected** when it is invalid, the recipient is unknown, preferences can't be confirmed, or no permitted channel is available. A rejected request sends nothing.
- **BR-7:** A request **fails** when at least one delivery was attempted and none succeeded.
- **BR-8:** Each channel is attempted at most once per request. There are no retries.
- **BR-9:** The final delivery channel is recorded only when a notification is delivered. Whether a fallback was used, and why, is recorded either way.
- **BR-10:** The outcome (`delivered`, `failed` or `rejected`, with its reason) is the request's terminal record. The simulated state holds delivery data only (channel and fallback), never a copy of the outcome.

## Outcomes

| Outcome | Reason | Trigger |
|---|---|---|
| delivered | (none) | The preferred channel or the email fallback delivered the message. See `deliveryChannel` and `fallbackReason`. |
| failed | `sms_failed_no_fallback` | SMS failed and the recipient has not opted into email. |
| failed | `email_failed` | Email (requested directly or as the fallback) was not delivered. |
| rejected | `empty_message` | The message is empty. |
| rejected | `unsupported_channel` | The preferred channel is not `sms` or `email`. |
| rejected | `recipient_not_found` | The Preference Service has no record of the recipient. |
| rejected | `preferences_unavailable` | The Preference Service was unavailable. |
| rejected | `no_permitted_channel` | No permitted channel: SMS was requested and the recipient opted out of both channels, or email was requested and the recipient opted out of email. |

## Simulation state

| Key | Initial | Meaning |
|---|---|---|
| `deliveryChannel` | null | `sms` or `email` once delivered; stays null otherwise. |
| `fallbackUsed` | false | True when the platform switched from SMS to email. |
| `fallbackReason` | null | `sms_not_permitted` or `sms_failed` when a fallback was used. |

## Simplifications (Phase 1)

- Mocked services return one fixed response per run. The response does not depend on the recipient or the message.
- Timeouts are modelled as a response value. No real time passes.
- Only SMS and email are supported. There are no retries, no queueing, no delivery receipts and no rate limiting.

## Service contracts

Each operation declares its response contract in `system.json`:

| Operation | Statuses (fields) |
|---|---|
| Get communication preferences | `found` (`smsOptIn`, `emailOptIn`: true/false), `not_found`, `unavailable` |
| Send SMS | `delivered` (`messageId`), `failed`, `timeout` |
| Send email | `delivered` (`messageId`), `failed`, `timeout` |

The workflow relies on these contracts and does not re-check types. *(Changed in format 2:)* a mocked response that breaks one (an opt-in such as `"yes"`, or an SMS response with no status) used to be handled as `preferences_unavailable` or as a failed SMS. It is now a configuration error: the scenario is rejected with `INVALID_SCENARIO` before it runs. These cases are checked in `notification-platform.test.ts` ("service contracts").
