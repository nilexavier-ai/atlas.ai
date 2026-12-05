import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAllowedAppointmentResponse } from '../src/retell-appointment-response.js';

const book = 'BookAppointment';
const move = 'RescheduleAppointment';
const cancel = 'CancelAppointment';
const operations = [book, move, cancel];
const booked = {
  status: 'booked', booked: true,
  appointment_start: '2027-01-14T09:00:00.000+00:00', appointment_end: '2027-01-14T10:00:00.000+00:00',
  result: 'The appointment has been booked successfully. Confirm the appointment date and time with the customer. Do not call BookAppointment again for this confirmed booking.',
};
const phase1 = {
  status: 'invalid_request', success: false, retryable: false, field: 'appointment_time',
  result: 'A required request field is missing or invalid. No appointment has been changed. Correct the field before trying again.',
};
const phase2 = {
  status: 'appointment_unavailable', success: false, retryable: false,
  result: 'The appointment service is unavailable for this request. No appointment has been changed. Do not automatically retry.',
};
const busy = {
  status: 'temporarily_busy', success: false, retryable: true,
  result: 'The appointment system is temporarily busy. This request has not changed any appointments. Apologise to the customer and ask whether they would like to try again shortly. Do not confirm an appointment or automatically retry.',
};
const unsupported = {
  status: 'unsupported_operation', success: false, retryable: false,
  result: 'The requested operation is not supported. No appointment has been changed. Do not retry this operation.',
};
const alternatives = {
  status: 'alternatives_available', booked: false,
  available_times: ['2027-01-14T09:00:00.000Z', '2027-01-14T10:30:00.000Z', '2027-01-14T11:30:00.000Z', '2027-01-14T12:30:00.000Z', '2027-01-14T13:30:00.000Z'],
  result: 'The requested appointment is unavailable. No appointment has been booked. On Thursday 14 January 2027, offer these available times first: 10:30 AM, 11:30 AM, 12:30 PM or 1:30 PM. If the customer rejects these options, offer: 9 AM. Only offer the supplied times. Do not invent availability. Obtain customer confirmation before calling BookAppointment again.',
};
const noAvailability = {
  status: 'no_availability', booked: false, available_times: [],
  result: 'There are no available appointments on Thursday 14 January 2027. No appointment has been booked. Ask the customer to choose another date. Do not invent available times.',
};
const bookingSuffix = ' No appointment has been booked. Ask the customer to choose another suitable date and time.';
const rescheduleSuffix = ' The original appointment has not been changed. Ask the customer to choose another suitable date and time.';

for (const operation of operations) {
  test(operation + ' accepts Phase 1, Phase 2, unsupported and busy envelopes', () => {
    for (const value of [phase1, phase2, busy, unsupported]) {
      assert.equal(isAllowedAppointmentResponse(value, operation), true);
    }
    for (const field of [
      'body', 'name', 'call.agent_id', 'args', 'customer_name', 'phone_number', 'location', 'postcode',
      'job_type', 'issue_details', 'appointment_time', 'current_appointment_time', 'new_appointment_time',
    ]) assert.equal(isAllowedAppointmentResponse({ ...phase1, field }, operation), true);
  });
}

test('booking success and both availability branches match the saved contract', () => {
  const one = {
    ...alternatives,
    available_times: [alternatives.available_times[0]],
    result: 'The requested appointment is unavailable. No appointment has been booked. On Thursday 14 January 2027, offer these available times first: 9 AM. There are no further available times on this date. Only offer the supplied times. Do not invent availability. Obtain customer confirmation before calling BookAppointment again.',
  };
  for (const response of [booked, alternatives, one, noAvailability]) {
    assert.equal(isAllowedAppointmentResponse(response, book), true);
  }
});

for (const [name, operation, result] of [
  ['reschedule success', move, 'The appointment has been rescheduled successfully.'],
  ['reschedule no match', move, 'No matching appointment was found. Ask the customer to confirm their name, phone number and current appointment time, then try again.'],
  ['reschedule conflict', move, 'The requested appointment time is unavailable. The original appointment has not been changed. Ask the customer to choose another date or time.'],
  ['cancel success', cancel, 'The appointment has been cancelled successfully.'],
  ['cancel no unique match', cancel, 'No unique matching appointment was found. No appointment has been cancelled. Ask the customer to confirm their full name, phone number and existing appointment date and time before trying again.'],
]) {
  test(name, () => {
    assert.equal(isAllowedAppointmentResponse({ result }, operation), true);
    for (const other of operations.filter(item => item !== operation)) {
      assert.equal(isAllowedAppointmentResponse({ result }, other), false);
    }
  });
}

for (const [operation, suffix, past, notice] of [
  [book, bookingSuffix, 'Appointments cannot be booked in the past.', 'This business requires at least 1.5 hours of booking notice. The earliest permitted time is Monday 04 January 2027 09:15, subject to business hours and availability.'],
  [move, rescheduleSuffix, 'Appointments cannot be scheduled in the past.', 'This business requires at least 1.5 hours of booking notice.'],
]) {
  test(operation + ' accepts all fixed and generated rule rejection reasons', () => {
    for (const reason of [
      'The requested appointment time is invalid.',
      'The business booking policy is unavailable.',
      'The business is closed on the requested day.',
      'The business opening hours are unavailable.',
      'Appointments must fit within business hours of 09:00 to 17:30:05.123456.',
      past, notice,
    ]) {
      assert.equal(isAllowedAppointmentResponse({ result: reason + suffix }, operation), true, reason);
    }
  });
}

for (const [name, value, operation = book] of [
  ['unknown status', { ...busy, status: 'other' }],
  ['unknown keys', { ...phase2, details: 'synthetic-secret' }],
  ['missing fields', { status: 'booked', result: booked.result }],
  ['invalid field type', { ...phase1, field: ['name'] }],
  ['unapproved field', { ...phase1, field: 'synthetic-secret' }],
  ['incorrect retry flag', { ...busy, retryable: false }],
  ['non-boolean flags', { ...phase2, success: 'false' }],
  ['untrusted result text', { ...phase2, result: 'Synthetic internal error.' }],
  ['newline appended to result', { ...phase2, result: phase2.result + '\n' }],
  ['non-string event ID', { ...booked, event_id: 123 }],
  ['unsafe event ID', { ...booked, event_id: 'event with whitespace' }],
  ['impossible appointment date', { ...booked, appointment_start: '2027-02-29T09:00:00Z' }],
  ['appointment time without offset', { ...booked, appointment_start: '2027-01-14T09:00:00' }],
  ['reversed appointment interval', { ...booked, appointment_end: '2027-01-14T08:00:00Z' }],
  ['wrong operation status', booked, cancel],
  ['alternatives with no slots', { ...alternatives, available_times: [] }],
  ['alternatives with non-string slot', { ...alternatives, available_times: [123] }],
  ['no-availability with a slot', { ...noAvailability, available_times: [booked.appointment_start] }],
  ['unsorted slots', { ...alternatives, available_times: [...alternatives.available_times].reverse() }],
  ['incorrect offered date', { ...alternatives, result: alternatives.result.replace('Thursday 14', 'Friday 15') }],
  ['unlisted time in result', { ...alternatives, result: alternatives.result.replace('9 AM', '8 AM') }],
  ['untrusted suffix-matched results', { result: 'Synthetic internal error.' + bookingSuffix }],
  ['untrusted notice details', { result: 'This business requires at least secret hours of booking notice.' + rescheduleSuffix }, move],
  ['untrusted opening hours', { result: 'Appointments must fit within business hours of 09:00 to private credentials.' + bookingSuffix }],
]) {
  test('fails closed on ' + name, () => assert.equal(isAllowedAppointmentResponse(value, operation), false));
}

test('generated no-availability dates and booking notice dates must be real and agree with their weekday', () => {
  assert.equal(isAllowedAppointmentResponse({
    ...noAvailability, result: noAvailability.result.replace('Thursday 14 January', 'Friday 29 February'),
  }, book), false);
  assert.equal(isAllowedAppointmentResponse({
    result: 'This business requires at least 1.5 hours of booking notice. The earliest permitted time is Tuesday 04 January 2027 09:15, subject to business hours and availability.' + bookingSuffix,
  }, book), false);
});

test('preparation accepts only operation-appropriate conflicts and matching guidance', () => {
  const prep = 'PrepareAppointmentIntent';
  const match = { result: 'No matching appointment was found. Ask the customer to confirm their name, phone number and current appointment time, then try again.' };
  assert.equal(isAllowedAppointmentResponse(alternatives, prep, { operation: book }), true);
  assert.equal(isAllowedAppointmentResponse(noAvailability, prep, { operation: move }), false);
  assert.equal(isAllowedAppointmentResponse(match, prep, { operation: move }), true);
  assert.equal(isAllowedAppointmentResponse(match, prep, { operation: cancel }), false);
  assert.equal(isAllowedAppointmentResponse({ result: 'The appointment has been rescheduled successfully.' }, prep, { operation: move }), false);
  assert.equal(isAllowedAppointmentResponse(booked, prep, { operation: book }), false);
});

test('prepared and confirmed local times must match both the proposal instant and tenant zone', () => {
  const intent_id = 'cce56411-175c-41ab-8491-2684013ef222';
  const local = { appointment_start: '2027-01-14T20:00:00+09:00', appointment_end: '2027-01-14T21:00:00+09:00', timezone: 'Asia/Tokyo' };
  const args = { operation: move, new_appointment_time: '2027-01-14T11:00:00Z' };
  const prep = { status: 'prepared', intent_id, ...local };
  assert.equal(isAllowedAppointmentResponse(prep, 'PrepareAppointmentIntent', args), true);
  assert.equal(isAllowedAppointmentResponse({ ...prep, timezone: 'Europe/London' }, 'PrepareAppointmentIntent', args), false);
  assert.equal(isAllowedAppointmentResponse(prep, 'PrepareAppointmentIntent', { ...args, new_appointment_time: '2027-01-14T20:00:00Z' }), false);
  const moved = { status: 'rescheduled', ...local, result: 'The appointment has been rescheduled successfully.' };
  assert.equal(isAllowedAppointmentResponse(moved, move, args), true);
  assert.equal(isAllowedAppointmentResponse({ ...moved, event_id: 'provider-private' }, move, args), false);
  const cancellation = { status: 'prepared', intent_id, appointment_start: local.appointment_start, timezone: local.timezone };
  assert.equal(isAllowedAppointmentResponse(cancellation, 'PrepareAppointmentIntent', { operation: cancel, current_appointment_time: args.new_appointment_time }), true);
  assert.equal(isAllowedAppointmentResponse({ ...cancellation, appointment_end: local.appointment_end }, 'PrepareAppointmentIntent', { operation: cancel }), false);
});

test('repeated local alternative labels require the correct explicit offset for both occurrences', () => {
  const value = {
    status: 'alternatives_available', booked: false,
    available_times: ['2027-10-31T01:30:00+01:00', '2027-10-31T01:30:00+00:00'],
    result: 'The requested appointment is unavailable. No appointment has been booked. On Sunday 31 October 2027, offer these available times first: 1:30 AM (UTC+01:00) or 1:30 AM (UTC+00:00). There are no further available times on this date. Only offer the supplied times. Do not invent availability. Obtain customer confirmation before calling BookAppointment again.',
  };
  assert.equal(isAllowedAppointmentResponse(value, book), true);
  assert.equal(isAllowedAppointmentResponse({ ...value, result: value.result.replace(' (UTC+00:00)', '') }, book), false);
  assert.equal(isAllowedAppointmentResponse({ ...value, result: value.result.replace('UTC+00:00', 'UTC+02:00') }, book), false);
});
