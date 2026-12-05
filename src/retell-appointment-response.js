import { declineName, intentIdPattern, prepareName } from './retell-appointment-intent.js';

const rescheduledMessage = 'The appointment has been rescheduled successfully.';
const bookedMessage = 'The appointment has been booked successfully. Confirm the appointment date and time with the customer. Do not call BookAppointment again for this confirmed booking.';
const invalidMessage = 'A required request field is missing or invalid. No appointment has been changed. Correct the field before trying again.';
const invalidFields = new Set([
  'body', 'name', 'call.agent_id', 'call.call_tag', 'request_tag', 'intent_id', 'confirmed', 'args', 'customer_name', 'phone_number',
  'location', 'postcode', 'job_type', 'issue_details',
  'appointment_time', 'current_appointment_time', 'new_appointment_time',
]);
const sharedRejections = new Map([
  ['invalid_request', [false, invalidMessage]],
  ['appointment_unavailable', [false, 'The appointment service is unavailable for this request. No appointment has been changed. Do not automatically retry.']],
  ['unsupported_operation', [false, 'The requested operation is not supported. No appointment has been changed. Do not retry this operation.']],
  ['temporarily_busy', [true, 'The appointment system is temporarily busy. This request has not changed any appointments. Apologise to the customer and ask whether they would like to try again shortly. Do not confirm an appointment or automatically retry.']],
]);
const rescheduleMessages = new Set([
  rescheduledMessage,
  'No matching appointment was found. Ask the customer to confirm their name, phone number and current appointment time, then try again.',
  'The requested appointment time is unavailable. The original appointment has not been changed. Ask the customer to choose another date or time.',
]);
const cancellationMessages = new Set([
  'The appointment has been cancelled successfully.',
  'No unique matching appointment was found. No appointment has been cancelled. Ask the customer to confirm their full name, phone number and existing appointment date and time before trying again.',
]);
const ruleReasons = new Set([
  'The requested appointment time is invalid.',
  'The business booking policy is unavailable.',
  'The business is closed on the requested day.',
  'The business opening hours are unavailable.',
]);

const dateLabel = '(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) (?:[1-9]|[12][0-9]|3[01]) (?:January|February|March|April|May|June|July|August|September|October|November|December) [0-9]{4}';
const clock = '(?:[01][0-9]|2[0-3]):[0-5][0-9]';
const hoursClock = clock + '(?::[0-5][0-9](?:[.,][0-9]{1,6})?)?';
const notice = '(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?(?:e[+-]?[0-9]+)?';
const speechTime = '(?:[1-9]|1[0-2])(?::[0-5][0-9])? (?:AM|PM)(?: \\(UTC[+-](?:[01][0-9]|2[0-3]):[0-5][0-9]\\))?';
const speechList = speechTime + '(?:(?:, ' + speechTime + ')* or ' + speechTime + ')?';
const alternativesPattern = new RegExp(
  '^The requested appointment is unavailable\\. No appointment has been booked\\. On (' + dateLabel +
  '), offer these available times first: (' + speechList +
  ')\\. (?:If the customer rejects these options, offer: (' + speechList +
  ')\\. |There are no further available times on this date\\. )Only offer the supplied times\\. Do not invent availability\\. Obtain customer confirmation before calling BookAppointment again\\.$',
);
const noAvailabilityPattern = new RegExp(
  '^There are no available appointments on (' + dateLabel + ')' +
  '\\. No appointment has been booked\\. Ask the customer to choose another date\\. Do not invent available times\\.$',
);
const hoursPattern = new RegExp('^Appointments must fit within business hours of ' + hoursClock + ' to ' + hoursClock + '\\.$');
const bookingNotice = new RegExp(
  '^This business requires at least ' + notice + ' hours of booking notice\\. The earliest permitted time is (' +
  dateLabel.replace('(?:[1-9]|[12][0-9]|3[01])', '(?:0[1-9]|[12][0-9]|3[01])') +
  ') ' + clock + ', subject to business hours and availability\\.$',
);
const rescheduleNotice = new RegExp('^This business requires at least ' + notice + ' hours of booking notice\\.$');
const isoPattern = new RegExp(
  '^([0-9]{4}-[0-9]{2}-[0-9]{2})T(' + clock + '):[0-5][0-9](?:\\.[0-9]{3})?(?:Z|[+-](?:[01][0-9]|2[0-3]):[0-5][0-9])$',
);

const dateFormat = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
});

function formatDay(date) {
  return dateFormat.format(date).replace(',', '');
}

function validDateLabel(label) {
  const date = new Date(label.slice(label.indexOf(' ') + 1) + ' UTC');
  return Number.isFinite(date.getTime()) && formatDay(date) === label.replace(/ 0([1-9]) /, ' $1 ');
}

function exactKeys(value, keys) {
  return Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validInstant(value) {
  const match = typeof value === 'string' && value === value.trim() && value.match(isoPattern);
  if (!match || !Number.isFinite(Date.parse(value))) return false;
  const day = new Date(match[1] + 'T00:00:00.000Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === match[1];
}

function validRuleMessage(message, operation) {
  const booking = operation === 'BookAppointment';
  const suffix = booking
    ? ' No appointment has been booked. Ask the customer to choose another suitable date and time.'
    : ' The original appointment has not been changed. Ask the customer to choose another suitable date and time.';
  if (!message.endsWith(suffix)) return false;
  const reason = message.slice(0, -suffix.length);
  return ruleReasons.has(reason) || hoursPattern.test(reason) ||
    reason === (booking ? 'Appointments cannot be booked in the past.' : 'Appointments cannot be scheduled in the past.') ||
    (booking ? validBookingNotice(reason) : rescheduleNotice.test(reason));
}

function validBookingNotice(reason) {
  const match = reason.match(bookingNotice);
  return Boolean(match && validDateLabel(match[1]));
}

function slotLabel(instant) {
  const [hour, minute] = instant.slice(11, 16).split(':').map(Number);
  return (hour % 12 || 12) + (minute ? ':' + String(minute).padStart(2, '0') : '') + (hour < 12 ? ' AM' : ' PM');
}

function instantOffset(instant) {
  return instant.endsWith('Z') ? '+00:00' : instant.slice(-6);
}

function validLocalInstant(instant, zone) {
  if (!validInstant(instant) || typeof zone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/.test(zone) || zone.length > 80) return false;
  try {
    const offset = new Intl.DateTimeFormat('en-GB', { timeZone: zone, timeZoneName: 'longOffset' })
      .formatToParts(new Date(instant)).find(part => part.type === 'timeZoneName')?.value;
    return offset === 'GMT' + instantOffset(instant) || (offset === 'GMT' && instantOffset(instant) === '+00:00');
  } catch {
    return false;
  }
}

function validLocalInterval(value) {
  return validLocalInstant(value.appointment_start, value.timezone) &&
    validLocalInstant(value.appointment_end, value.timezone) &&
    Date.parse(value.appointment_end) > Date.parse(value.appointment_start);
}

function validAvailability(value) {
  if (!exactKeys(value, ['status', 'booked', 'available_times', 'result']) ||
      value.booked !== false || !Array.isArray(value.available_times)) return false;
  const slots = value.available_times;
  if (value.status === 'no_availability') {
    const match = value.result.match(noAvailabilityPattern);
    return slots.length === 0 && Boolean(match && validDateLabel(match[1]));
  }
  if (slots.length === 0 || slots.length > 25 || !slots.every(validInstant) ||
      slots.some((slot, i) => i > 0 && Date.parse(slot) <= Date.parse(slots[i - 1]))) return false;

  const match = value.result.match(alternativesPattern);
  if (!match) return false;
  const [, offeredDay, first, remaining] = match;
  if (slots.some(slot => formatDay(new Date(slot.slice(0, 10) + 'T00:00:00Z')) !== offeredDay)) {
    return false;
  }
  const firstSlots = first.split(/, | or /);
  const remainingSlots = remaining?.split(/, | or /) ?? [];
  if (firstSlots.length !== Math.min(4, slots.length)) return false;
  const offeredLabels = [...firstSlots, ...remainingSlots];
  if (offeredLabels.length !== slots.length || new Set(offeredLabels).size !== slots.length) return false;
  const remainingLabels = new Set(offeredLabels);
  const wallLabels = slots.map(slotLabel);
  for (const slot of slots) {
    const plain = slotLabel(slot);
    const exact = plain + ' (UTC' + instantOffset(slot) + ')';
    if (!remainingLabels.delete(exact) &&
        (wallLabels.filter(label => label === plain).length !== 1 || !remainingLabels.delete(plain))) return false;
  }
  return remainingLabels.size === 0;
}

const intentResults = new Map([
  ['outcome_unknown', 'The appointment outcome is unknown. Do not automatically retry. Do not confirm the appointment or any change to it.'],
  ['intent_rejected', 'The appointment request is no longer valid. No appointment has been changed by this request.'],
  ['already_confirmed', 'This appointment request was already confirmed. Do not perform it again.'],
  ['appointment_superseded', 'The appointment has since changed. Do not repeat or confirm the earlier request.'],
  ['operation_failed', 'The appointment operation failed. Ask before preparing a new request.'],
]);

export function isAllowedAppointmentResponse(value, operation, args = {}) {
  const preparedOperation = args.operation;
  const proposalOperation = operation === prepareName ? preparedOperation : operation;
  const expectedStart = proposalOperation === 'BookAppointment' ? args.appointment_time :
    proposalOperation === 'RescheduleAppointment' ? args.new_appointment_time : args.current_appointment_time;
  const matchesProposal = () => expectedStart === undefined ||
    Date.parse(expectedStart) === Date.parse(value.appointment_start);
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (operation === prepareName && value.status === 'prepared') {
    if (typeof value.intent_id !== 'string' || !intentIdPattern.test(value.intent_id)) return false;
    if (exactKeys(value, ['status', 'intent_id'])) return true; // staged rollout
    if (!matchesProposal()) return false;
    const keys = ['status', 'intent_id', 'appointment_start', 'timezone'];
    if (preparedOperation === 'CancelAppointment') {
      return exactKeys(value, keys) && validLocalInstant(value.appointment_start, value.timezone);
    }
    return (preparedOperation === 'BookAppointment' || preparedOperation === 'RescheduleAppointment') &&
      exactKeys(value, [...keys, 'appointment_end']) && validLocalInterval(value);
  }
  if (operation === declineName && value.status === 'declined') return exactKeys(value, ['status']);
  if (intentResults.has(value.status)) {
    return (['intent_rejected', 'outcome_unknown'].includes(value.status) || (operation !== prepareName && operation !== declineName)) &&
      exactKeys(value, ['status', 'success', 'retryable', 'result']) &&
      value.success === (value.status === 'already_confirmed') && value.retryable === false &&
      value.result === intentResults.get(value.status);
  }
  if (typeof value.result !== 'string' || !/^[ -~]+$/.test(value.result) ||
      value.result !== value.result.trim()) return false;

  const rejection = sharedRejections.get(value.status);
  if (rejection) {
    const [retryable, message] = rejection;
    const keys = ['status', 'success', 'retryable', 'result'];
    if (value.status === 'invalid_request') {
      keys.push('field');
      if (!invalidFields.has(value.field)) return false;
    }
    return exactKeys(value, keys) && value.success === false &&
      value.retryable === retryable && value.result === message;
  }

  if (operation === 'BookAppointment' && value.status === 'booked') {
    const keys = ['status', 'booked', 'appointment_start', 'appointment_end', 'result'];
    if (value.booked !== true || value.result !== bookedMessage) return false;
    if (exactKeys(value, [...keys, 'timezone'])) return matchesProposal() && validLocalInterval(value);
    return exactKeys(value, keys) && validInstant(value.appointment_start) &&
      validInstant(value.appointment_end) && Date.parse(value.appointment_end) > Date.parse(value.appointment_start);
  }
  if (operation === 'RescheduleAppointment' && value.status === 'rescheduled') {
    return exactKeys(value, ['status', 'appointment_start', 'appointment_end', 'timezone', 'result']) &&
      value.result === rescheduledMessage && matchesProposal() && validLocalInterval(value);
  }

  if (proposalOperation === 'BookAppointment' &&
      (value.status === 'alternatives_available' || value.status === 'no_availability')) {
    return validAvailability(value);
  }

  if (!exactKeys(value, ['result'])) return false;
  if (proposalOperation === 'CancelAppointment') {
    return cancellationMessages.has(value.result) &&
      (operation !== prepareName || !value.result.startsWith('The appointment has been cancelled'));
  }
  if (proposalOperation === 'RescheduleAppointment' && rescheduleMessages.has(value.result)) {
    return operation !== prepareName || value.result !== rescheduledMessage;
  }
  return (proposalOperation === 'BookAppointment' || proposalOperation === 'RescheduleAppointment') &&
    validRuleMessage(value.result, proposalOperation);
}
