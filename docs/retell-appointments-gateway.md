# Retell appointment gateway

The gateway verifies the exact UTF-8 POST body using the pinned Retell SDK before parsing. A missing, malformed, stale, or invalid signature returns HTTP 401. It never reaches Redis or n8n. Malformed HTTP requests and failures before dispatch use generic 4xx or 503 responses as appropriate. Retell treats non-2xx replies as function failures and can retry them when max_retry is enabled. Keep max_retry at 0 for all three functions. A valid invocation can return an HTTP 200 business rejection or outcome_unknown. Retell should interpret the JSON result alongside the transport status. HTTP 200 does not imply that an appointment was made or changed.

The gateway recognises HTTP 200 JSON from n8n only. It validates exact keys, value types, operation-specific outcomes, expected flags, and known customer-facing text. Dynamic booking policy and availability messages are limited to the saved English templates with constrained date, time, and number values. Alternative messages must describe the supplied slot list. Phase 1 and Phase 2 envelopes remain valid. A new workflow message, locale, field, or HTTP status needs a coordinated contract update and regression test. Any unrecognised response after dispatch becomes outcome_unknown.

## Replay claim lifecycle

The store holds one atomic SET NX EX claim for the verified signature fingerprint for 660 seconds. The value is a constant, with no appointment data. Stage names below are structured log fields, not additional stored Redis state.

| Stage | Dispatch and claim behavior |
|---|---|
| Rejected before claim | No upstream appointment request. Authentication, transport, and input errors occur here. A duplicate delivery also does not acquire a new claim or dispatch. Since another delivery may have dispatched, the duplicate receives outcome_unknown. |
| Claimed but not dispatched | The store acknowledged the claim and the gateway deadline expired before fetch began. The response explicitly says no appointment changed for this request and disallows automatic retry. The claim stays until expiry. |
| Claim unconfirmed | A store error or timeout may occur after Redis committed the claim. The gateway does not dispatch. It returns a generic 503 and never deletes a claim based on an ambiguous store reply. |
| Dispatched with confirmed result | The request was sent and a supported n8n response was received. The gateway returns that result, including supported business rejections, and retains the claim until expiry. |
| Dispatched with unknown result | Dispatch was attempted, but no supported result came back. This includes transport errors, deadlines, and unrecognised responses. The gateway retains the claim and returns outcome_unknown with instructions to avoid automatic retry or appointment confirmation. |

A gateway deadline does not cancel or roll back an n8n write already in flight. An expired replay claim is not evidence that a write failed. A fresh signature can also represent a repeat of the same appointment intent.

For recovery, have authorized staff reconcile the original operation against the tenant's calendar and any available n8n execution record. Confirm an existing result only when it is verified. If staff can establish that the first request made no change and is no longer running, ask for fresh customer confirmation before issuing a new operation. Escalate unresolved cases for manual handling. A future approved enhancement can carry an opaque correlation ID into protected workflow telemetry and record a durable, tenant-scoped appointment outcome for reconciliation.

## Deployment checks

The Vercel Upstash integration supplies `KV_REST_API_URL` and `KV_REST_API_TOKEN`. Use the write-capable REST token for atomic claims. The gateway does not read `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, or `REDIS_URL`. Missing REST configuration fails closed before dispatch.

For Atlas QA, set `RETELL_WEBHOOK_SIGNING_KEY` to a synthetic key, `ATLAS_N8N_APPOINTMENTS_URL` to the HTTPS n8n QA test webhook, and `ATLAS_N8N_GATEWAY_TOKEN` to the token of the QA-only Header Auth credential. Scope all three values to the feature branch Preview. Keep Vercel Authentication enabled and use a signed test fixture from an authenticated session. Rearm the temporary n8n test listener between deliveries as needed. Wait for separate approval if testing requires a published QA endpoint.

The QA workflow should use only Atlas QA Supabase and the two disposable calendars, and capture notifications without sending mail. Check that missing or incorrect gateway tokens and the legacy header are rejected before lookups or locks. Verify execution retention and redaction using synthetic markers and check that gateway logs omit authentication and appointment data.

Before a separately approved production deployment, use a distinct gateway token and production-only Retell and Redis credentials. Verify gateway-only n8n authentication, plan retirement of legacy direct routes, and confirm the Retell 30-second timeout and zero automatic retries on all three functions.

References: [Retell custom functions](https://docs.retellai.com/build/single-multi-prompt/custom-function#retries), [Retell signature verification](https://docs.retellai.com/build/single-multi-prompt/custom-function#verify-the-request-is-from-retell), [Vercel Node.js Request body](https://vercel.com/docs/functions/runtimes/node-js#request-body).
