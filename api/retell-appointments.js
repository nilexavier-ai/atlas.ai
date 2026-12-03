import { createHash, randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import Retell from 'retell-sdk';
import { isAllowedAppointmentResponse } from '../src/retell-appointment-response.js';

const approvedStubPreview = 'https://atlas-preview-stub-r863ers3r-lureli-lashes.vercel.app/api/appointments';
const maxRequestBytes = 2 * 1024 * 1024;
const maxResponseBytes = 16 * 1024;
const replayTtlSeconds = 660;
const signatureFormat = /^v=(\d+),d=([a-fA-F0-9]{64})$/;
const operationFields = new Map([
  ['BookAppointment', ['customer_name', 'phone_number', 'location', 'postcode', 'job_type', 'issue_details', 'appointment_time']],
  ['RescheduleAppointment', ['customer_name', 'phone_number', 'current_appointment_time', 'new_appointment_time']],
  ['CancelAppointment', ['customer_name', 'phone_number', 'current_appointment_time']],
]);
const uncertainty = {
  status: 'outcome_unknown',
  success: false,
  retryable: false,
  result: 'The appointment outcome is unknown. Do not automatically retry. Do not confirm the appointment or any change to it.',
};

class BodyTooLarge extends Error {}

function isJson(contentType) {
  return contentType?.split(';', 1)[0].trim().toLowerCase() === 'application/json';
}

async function readBody(message, limit, signal) {
  if (Number(message.headers.get('content-length')) > limit) {
    void message.body?.cancel().catch(() => {});
    throw new BodyTooLarge();
  }
  if (!message.body) return '';
  const reader = message.body.getReader();
  const chunks = [];
  let size = 0;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        cancel();
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
    // Preserve a UTF-8 BOM if present and reject undecodable bytes. The SDK verifies a UTF-8 string.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, size));
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function configuredUrl(value, { originOnly = false } = {}) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (originOnly && url.pathname !== '/')) {
    throw new Error('Invalid service URL');
  }
  return url;
}

function forwardedPayload(body) {
  const agentId = body?.call?.agent_id;
  const fields = operationFields.get(body?.name);
  if (!fields || typeof agentId !== 'string' || !/^[A-Za-z0-9_-]+$/.test(agentId) ||
      agentId !== agentId.trim() || !body.args || typeof body.args !== 'object' || Array.isArray(body.args)) {
    return null;
  }
  const args = {};
  for (const field of fields) {
    if (typeof body.args[field] !== 'string' || !body.args[field].trim()) return null;
    args[field] = body.args[field];
  }
  return { name: body.name, call: { agent_id: agentId }, args };
}

async function claimDelivery(fetcher, url, token, key, signal) {
  // Upstash POST command-in-body API. SET with NX and EX claims and expires in one operation.
  const response = await fetcher(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(['SET', key, '1', 'NX', 'EX', replayTtlSeconds]),
    signal,
  });
  if (!response.ok || !isJson(response.headers.get('content-type'))) throw new Error('Replay store unavailable');
  const { result } = JSON.parse(await readBody(response, 1024, signal));
  if (result === 'OK') return true;
  if (result === null) return false;
  throw new Error('Invalid replay store response');
}

export function createGateway({
  env = process.env,
  fetcher = globalThis.fetch,
  log = entry => console.info(JSON.stringify(entry)),
  deadlineMs = 27_000,
} = {}) {
  return async function gateway(request) {
    const started = performance.now();
    const requestId = randomUUID();
    let stage = 'before_claim';
    const send = (outcome, status, body, headers = {}) => {
      log({ event: 'retell_appointments', request_id: requestId, stage, outcome, duration_ms: Math.round(performance.now() - started) });
      return Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
    };

    if (request.method !== 'POST') {
      return send('method_rejected', 405, { error: 'Method not allowed.' }, { Allow: 'POST' });
    }
    if (!isJson(request.headers.get('content-type'))) {
      return send('content_type_rejected', 415, { error: 'Unsupported content type.' });
    }

    const signature = request.headers.get('x-retell-signature');
    const parts = signature?.match(signatureFormat);
    const unauthorized = () => send('authentication_rejected', 401, { error: 'Unauthorized.' });
    if (!parts) return unauthorized();

    const signingKey = env.RETELL_WEBHOOK_SIGNING_KEY;
    const unavailable = outcome => send(outcome, 503, { error: 'Appointment service unavailable.' });
    if (!signingKey) return unavailable('configuration_error');

    const deadline = AbortSignal.timeout(deadlineMs);
    let raw;
    try {
      raw = await readBody(request, maxRequestBytes, deadline);
    } catch (error) {
      if (error instanceof BodyTooLarge) return send('body_too_large', 413, { error: 'Request too large.' });
      return send('body_rejected', 400, { error: 'Invalid request.' });
    }

    try {
      if (!await Retell.verify(raw, signingKey, signature)) return unauthorized();
    } catch {
      return unavailable('verification_error');
    }

    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return send('invalid_json', 400, { error: 'Invalid request.' });
    }
    if (typeof body?.name !== 'string' || !body.name.trim()) {
      return send('invalid_operation', 400, { error: 'Invalid request.' });
    }
    if (!operationFields.has(body.name)) {
      return send('operation_rejected', 200, {
        status: 'unsupported_operation',
        success: false,
        retryable: false,
        result: 'The requested operation is not supported. No appointment has been changed. Do not retry this operation.',
      });
    }
    const payload = forwardedPayload(body);
    if (!payload) return send('invalid_arguments', 400, { error: 'Invalid request.' });

    let destination, redisUrl, redisToken, upstreamHeaders;
    try {
      destination = configuredUrl(env.ATLAS_N8N_APPOINTMENTS_URL);
      redisUrl = configuredUrl(env.KV_REST_API_URL, { originOnly: true });
      const gatewayToken = env.ATLAS_N8N_GATEWAY_TOKEN;
      redisToken = env.KV_REST_API_TOKEN;
      if (!gatewayToken || !redisToken) throw new Error('Missing service credential');
      upstreamHeaders = new Headers({ 'Content-Type': 'application/json', 'X-Atlas-Gateway-Token': gatewayToken });
      const bypass = env.ATLAS_STUB_VERCEL_BYPASS_SECRET;
      if (bypass !== undefined) {
        if (!bypass || env.VERCEL_ENV !== 'preview' ||
            (env.VERCEL_TARGET_ENV !== undefined && env.VERCEL_TARGET_ENV !== 'preview') ||
            env.ATLAS_N8N_APPOINTMENTS_URL !== approvedStubPreview) {
          throw new Error('Preview bypass configuration rejected');
        }
        upstreamHeaders.set('x-vercel-protection-bypass', bypass);
      }
    } catch {
      return unavailable('configuration_error');
    }

    // Canonicalize the verified timestamp and hex digest before fingerprinting.
    const fingerprint = createHash('sha256').update(`${Number(parts[1])}:${parts[2].toLowerCase()}`).digest('hex');
    try {
      if (!await claimDelivery(fetcher, redisUrl, redisToken, `atlas:retell-appointments:v1:${fingerprint}`, deadline)) {
        return send('duplicate_delivery', 200, uncertainty);
      }
    } catch {
      stage = 'claim_unconfirmed';
      return unavailable('replay_store_error');
    }

    stage = 'claimed_not_dispatched';
    if (deadline.aborted) {
      return send('deadline_before_dispatch', 200, {
        status: 'appointment_unavailable',
        success: false,
        retryable: false,
        result: 'The appointment service is unavailable for this request. No appointment has been changed. Do not automatically retry.',
      });
    }

    stage = 'dispatched_unknown';
    try {
      const downstream = await fetcher(destination, {
        method: 'POST',
        redirect: 'error',
        headers: upstreamHeaders,
        body: JSON.stringify(payload),
        signal: deadline,
      });
      if (downstream.status !== 200 || !isJson(downstream.headers.get('content-type'))) {
        return send('upstream_response_rejected', 200, uncertainty);
      }
      const result = JSON.parse(await readBody(downstream, maxResponseBytes, deadline));
      if (!isAllowedAppointmentResponse(result, payload.name)) {
        return send('upstream_response_rejected', 200, uncertainty);
      }
      stage = 'dispatched_confirmed';
      return send('complete', 200, result);
    } catch {
      return send(deadline.aborted ? 'upstream_timeout' : 'upstream_error', 200, uncertainty);
    }
  };
}

export default { fetch: createGateway() };
