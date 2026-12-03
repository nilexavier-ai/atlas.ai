# Appointment gateway Preview stub

The stub is a standalone, dependency-free Vercel Node function in the preview-stub directory. Its route within that separate project is POST /api/appointments. The Atlas website project continues to use the repository root, so the nested stub is outside its API directory. The stub has no outbound requests, never loads appointment-provider credentials, and only returns fixed synthetic fixtures. It does not log or echo request bodies, customer fields, or credentials.

## Isolated Preview setup

1. After deployment approval, use a separate Vercel sandbox project with preview-stub as its root directory. If deploying from the CLI from that directory, confirm the linked project is the stub sandbox before deploying. Keep Atlas's website root, project settings, and domains as they are. The stub configuration also disables Git-triggered deployments.
2. Use an actual Preview deployment. Vercel classifies the first deployment in a new project as Production even when Preview is requested. Prefer an existing sandbox that has already had a deployment. If a new sandbox is needed, obtain separate approval for its initialization. A Production-classified deployment of the stub returns an empty HTTP 404 for every request.
3. Set ATLAS_PREVIEW_STUB_ENABLED=true and ATLAS_N8N_GATEWAY_TOKEN as **Preview-only** variables on the stub project, scoped to the authorized preview when available. Generate a fresh synthetic token of at least 32 characters. Vercel must expose its system VERCEL_ENV variable with value preview. The stub returns the same empty HTTP 404 if any of these checks fail or the X-Atlas-Gateway-Token header is missing or wrong. Do not hardcode or override VERCEL_ENV to make another environment pass.
4. Configure the gateway's isolated Preview with ATLAS_N8N_APPOINTMENTS_URL set to the stub's fixed HTTPS preview URL plus /api/appointments and ATLAS_N8N_GATEWAY_TOKEN set to the same synthetic token. Keep the existing synthetic Retell signing key and the dedicated Preview Redis database. Keep Vercel Authentication enabled on both projects. After separate approval, create a Protection Bypass for Automation secret on atlas-preview-stub only and set it as the gateway's Preview-only ATLAS_STUB_VERCEL_BYPASS_SECRET. With that variable present, the gateway requires VERCEL_ENV=preview, a Preview VERCEL_TARGET_ENV if exposed, and the exact pinned deployment URL below. It sends the secret only in the outbound x-vercel-protection-bypass header and refuses redirects. The stub still checks its separate X-Atlas-Gateway-Token. Do not use a bypass query parameter, branch alias, or production domain.
5. Check that the stub rejects a request without its token before sending signed synthetic fixtures through the protected gateway Preview. Use only the stub URL as the gateway destination. Remove or expire the stub Preview and its synthetic token after testing.

## Approved stub deployment

Set the gateway Preview ATLAS_N8N_APPOINTMENTS_URL to:

https://atlas-preview-stub-r863ers3r-lureli-lashes.vercel.app/api/appointments

The approved URL is pinned in the gateway. A replacement deployment requires an explicit code update and review. The bypass secret applies at the stub Vercel project boundary, so keep it separate from the synthetic gateway token and revoke it after the test. The Production stub remains disabled by its runtime checks.

## Fixtures

Use the usual Retell wrapper with a supported name, call.agent_id from the table, and valid synthetic nested args for that operation. Sign the exact fixture bytes with the synthetic key. Do not use a real agent ID, customer details, or appointment-system credential. The fixture agent IDs select behavior within the authenticated stub.

| Synthetic agent ID | Stub response | Expected gateway result |
|---|---|---|
| agent_atlas_preview_success | HTTP 200 with the approved fixed booking, reschedule, or cancellation response | Matching appointment response |
| agent_atlas_preview_error | HTTP 503 with a fixed synthetic error | outcome_unknown, no automatic retry or confirmation |
| agent_atlas_preview_malformed | HTTP 200 with a deliberately invalid JSON body | outcome_unknown, no automatic retry or confirmation |
| agent_atlas_preview_timeout | Waits 29 seconds, then returns the fixed success fixture | Gateway stops at its 27-second deadline and returns outcome_unknown |

The separate token protects application access even if the stub's HTTPS origin is network-reachable. The stub has no live appointment capability. Its delayed fixture can consume compute if a token leaks, so keep the token scoped to the isolated preview and rotate it if exposed.

Run node --test test/retell-preview-stub.test.js from the repository root for a local test with synthetic secrets and in-process transport. The timeout test asserts the configured 29-second delay and uses a shortened gateway deadline. It does not deploy or call any service.

References: [Vercel first-deployment behavior](https://vercel.com/docs/deployments/environments#first-deployment), [Vercel system environment variables](https://vercel.com/docs/environment-variables/system-environment-variables), and [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection).
