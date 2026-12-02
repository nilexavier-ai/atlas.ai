import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';
import Retell from 'retell-sdk';
import { createGateway } from '../api/retell-appointments.js';
import endpoint, { createPreviewStub } from '../preview-stub/api/appointments.js';
import { isAllowedAppointmentResponse } from '../src/retell-appointment-response.js';

const stubUrl = 'https://stub.example.test/api/appointments';
const token = 'synthetic-preview-token-not-a-real-key';
const signingKey = 'synthetic-signing-key-for-tests';
const preview = { VERCEL_ENV: 'preview', ATLAS_PREVIEW_STUB_ENABLED: 'true', ATLAS_N8N_GATEWAY_TOKEN: token };
const common = { customer_name: 'Synthetic Customer', phone_number: '+44 7700 900123' };
const time = '2030-01-14T11:30:00Z';
const operations = {
  BookAppointment: {
    ...common, location: 'Synthetic address', postcode: 'AB1 2CD',
    job_type: 'Synthetic job', issue_details: 'Synthetic issue', appointment_time: time,
  },
  RescheduleAppointment: {
    ...common, current_appointment_time: time, new_appointment_time: '2030-01-15T11:30:00Z',
  },
  CancelAppointment: { ...common, current_appointment_time: time },
};

function payload(name = 'BookAppointment', scenario = 'success') {
  return { name, call: { agent_id: 'agent_atlas_preview_' + scenario }, args: operations[name] };
}

function request(body = payload(), options = {}) {
  const headers = { 'Content-Type': 'application/json', 'X-Atlas-Gateway-Token': token, ...options.headers };
  return new Request(stubUrl, { method: 'POST', body: JSON.stringify(body), ...options, headers });
}

test('stub exports a Vercel Web Fetch handler', () => {
  assert.equal(typeof endpoint.fetch, 'function');
});

for (const [label, env, suppliedToken] of [
  ['production even with valid token and enable flag', { ...preview, VERCEL_ENV: 'production' }, token],
  ['development', { ...preview, VERCEL_ENV: 'development' }, token],
  ['missing Vercel environment', { ...preview, VERCEL_ENV: undefined }, token],
  ['missing explicit enable flag', { ...preview, ATLAS_PREVIEW_STUB_ENABLED: undefined }, token],
  ['short configured token', { ...preview, ATLAS_N8N_GATEWAY_TOKEN: 'short' }, 'short'],
  ['wrong token', preview, 'synthetic-wrong-token'],
  ['empty token', preview, ''],
]) {
  test('stub returns an empty 404 for ' + label, async () => {
    const stub = createPreviewStub({ env, sleep: () => assert.fail('Must not schedule a timeout') });
    const response = await stub(request(undefined, { headers: { 'X-Atlas-Gateway-Token': suppliedToken } }));
    assert.equal(response.status, 404);
    assert.equal(await response.text(), '');
    assert.equal(response.headers.get('cache-control'), 'no-store');
  });
}

test('stub returns the same empty 404 when the gateway token header is absent', async () => {
  const stub = createPreviewStub({ env: preview });
  const response = await stub(new Request(stubUrl));
  assert.equal(response.status, 404);
  assert.equal(await response.text(), '');
});

test('stub rejects non-POST, malformed and oversized bodies, and unknown operations or fixture agents', async () => {
  const stub = createPreviewStub({ env: preview });
  const nonPost = new Request(stubUrl, { headers: { 'X-Atlas-Gateway-Token': token } });
  const response = await stub(nonPost);
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'POST');
  for (const input of [
    request(undefined, { body: '{' }),
    request(undefined, { body: ' '.repeat(16 * 1024 + 1) }),
    request(undefined, { headers: { 'Content-Type': 'text/plain' } }),
    request({ ...payload(), name: 'UnexpectedOperation' }),
    request({ ...payload(), call: { agent_id: 'agent_not_a_fixture' } }),
    request({ ...payload(), args: [] }),
  ]) {
    const rejected = await stub(input);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), { error: 'Invalid preview fixture.' });
  }
});

for (const operation of Object.keys(operations)) {
  test(operation + ' returns a fixed fixture accepted by the gateway contract', async () => {
    const stub = createPreviewStub({ env: preview });
    const response = await stub(request(payload(operation)));
    const result = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(isAllowedAppointmentResponse(result, operation), true);
    assert.doesNotMatch(JSON.stringify(result), /Synthetic Customer|synthetic-preview-token/);
  });
}

test('stub returns a controlled 503, malformed JSON, and a 29-second delayed fixture', async () => {
  const delays = [];
  const stub = createPreviewStub({ env: preview, sleep: async delay => { delays.push(delay); } });
  const error = await stub(request(payload('BookAppointment', 'error')));
  assert.equal(error.status, 503);
  assert.deepEqual(await error.json(), { error: 'Synthetic upstream failure.' });
  const malformed = await stub(request(payload('BookAppointment', 'malformed')));
  assert.equal(malformed.status, 200);
  assert.equal(malformed.headers.get('content-type'), 'application/json');
  await assert.rejects(malformed.json(), SyntaxError);
  const slow = await stub(request(payload('BookAppointment', 'timeout')));
  assert.deepEqual(delays, [29_000]);
  assert.equal(isAllowedAppointmentResponse(await slow.json(), 'BookAppointment'), true);
});

for (const [scenario, outcome] of [
  ['success', 'complete'], ['error', 'upstream_response_rejected'],
  ['malformed', 'upstream_error'], ['timeout', 'upstream_timeout'],
]) {
  test('signed gateway-to-stub scenario: ' + scenario, async () => {
    let stubCalls = 0;
    let redisCalls = 0;
    let outgoingSignal;
    const logs = [];
    const stub = createPreviewStub({
      env: preview,
      sleep: delay => {
        assert.equal(delay, 29_000);
        return setTimeout(delay, undefined, { signal: outgoingSignal });
      },
    });
    const gateway = createGateway({
      env: {
        RETELL_WEBHOOK_SIGNING_KEY: signingKey,
        ATLAS_N8N_APPOINTMENTS_URL: stubUrl,
        ATLAS_N8N_GATEWAY_TOKEN: token,
        KV_REST_API_URL: 'https://redis.example.test',
        KV_REST_API_TOKEN: 'synthetic-redis-token',
      },
      deadlineMs: 150,
      log: entry => logs.push(entry),
      fetcher: async (destination, options) => {
        if (destination.hostname === 'redis.example.test') {
          redisCalls++;
          return Response.json({ result: 'OK' });
        }
        assert.equal(destination.toString(), stubUrl);
        outgoingSignal = options.signal;
        stubCalls++;
        return stub(new Request(destination, options));
      },
    });
    const raw = JSON.stringify(payload('BookAppointment', scenario));
    const signed = new Request('https://gateway.example.test/api/retell-appointments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Retell-Signature': await Retell.sign(raw, signingKey) },
      body: raw,
    });
    const response = await gateway(signed);
    assert.equal(response.status, 200);
    assert.equal(redisCalls, 1);
    assert.equal(stubCalls, 1);
    assert.equal(logs[0].outcome, outcome);
    if (scenario === 'success') {
      assert.equal((await response.json()).status, 'booked');
    } else {
      const body = await response.json();
      assert.equal(body.status, 'outcome_unknown');
      assert.equal(body.retryable, false);
    }
  });
}
