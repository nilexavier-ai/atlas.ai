import { createHash, timingSafeEqual } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

const maxBodyBytes = 16 * 1024;
const timeoutMs = 29_000;
const headers = { 'Cache-Control': 'no-store' };

const scenarios = new Map([
  ['agent_atlas_preview_success', 'success'],
  ['agent_atlas_preview_error', 'error'],
  ['agent_atlas_preview_malformed', 'malformed'],
  ['agent_atlas_preview_timeout', 'timeout'],
]);

const fixtures = new Map([
  ['BookAppointment', {
    status: 'booked',
    booked: true,
    event_id: 'atlas-preview-event',
    appointment_start: '2030-01-14T11:30:00.000Z',
    appointment_end: '2030-01-14T12:30:00.000Z',
    result: 'The appointment has been booked successfully. Confirm the appointment date and time with the customer. Do not call BookAppointment again for this confirmed booking.',
  }],
  ['RescheduleAppointment', { result: 'The appointment has been rescheduled successfully.' }],
  ['CancelAppointment', { result: 'The appointment has been cancelled successfully.' }],
]);

function sameToken(received, expected) {
  if (!received) return false;
  const hash = token => createHash('sha256').update(token).digest();
  return timingSafeEqual(hash(received), hash(expected));
}

async function readPayload(request) {
  if (!request.body || Number(request.headers.get('content-length')) > maxBodyBytes) {
    throw new Error('Invalid request size');
  }
  const reader = request.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBodyBytes) {
        void reader.cancel().catch(() => {});
        throw new Error('Invalid request size');
      }
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  } finally {
    reader.releaseLock();
  }
}

export function createPreviewStub({ env = process.env, sleep = setTimeout } = {}) {
  return async function previewStub(request) {
    const token = env.ATLAS_N8N_GATEWAY_TOKEN;
    if (env.VERCEL_ENV !== 'preview' || env.ATLAS_PREVIEW_STUB_ENABLED !== 'true' ||
        typeof token !== 'string' || token.length < 32 ||
        !sameToken(request.headers.get('x-atlas-gateway-token'), token)) {
      return new Response(null, { status: 404, headers });
    }

    if (request.method !== 'POST') {
      return Response.json({ error: 'Method not allowed.' }, {
        status: 405, headers: { ...headers, Allow: 'POST' },
      });
    }

    const invalid = () => Response.json({ error: 'Invalid preview fixture.' }, { status: 400, headers });
    if (request.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return invalid();
    }

    let payload;
    try {
      payload = await readPayload(request);
    } catch {
      return invalid();
    }
    const scenario = scenarios.get(payload?.call?.agent_id);
    const fixture = fixtures.get(payload?.name);
    if (!scenario || !fixture || !payload.args || typeof payload.args !== 'object' || Array.isArray(payload.args)) {
      return invalid();
    }

    if (scenario === 'error') {
      return Response.json({ error: 'Synthetic upstream failure.' }, { status: 503, headers });
    }
    if (scenario === 'malformed') {
      return new Response('{', { headers: { ...headers, 'Content-Type': 'application/json' } });
    }
    if (scenario === 'timeout') await sleep(timeoutMs);
    return Response.json(fixture, { headers });
  };
}

export default { fetch: createPreviewStub() };
