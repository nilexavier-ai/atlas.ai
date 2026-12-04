import { createHmac } from 'node:crypto';

export const prepareName = 'PrepareAppointmentIntent';
export const declineName = 'DeclineAppointmentIntent';
export const intentIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const identityPattern = /^[A-Za-z0-9_-]{1,200}$/;
const dateTimePattern = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:[.,]\d{1,3})?)?(?:Z|[+-](?:[01]\d|2[0-3]):?[0-5]\d)$/;
const fieldsByOperation = new Map([
  ['BookAppointment', ['customer_name', 'phone_number', 'location', 'postcode', 'job_type', 'issue_details', 'appointment_time']],
  ['RescheduleAppointment', ['customer_name', 'phone_number', 'current_appointment_time', 'new_appointment_time']],
  ['CancelAppointment', ['customer_name', 'phone_number', 'current_appointment_time']],
]);

export function supportsIntentFunction(name) {
  return fieldsByOperation.has(name) || name === prepareName || name === declineName;
}

function normalizeTime(value) {
  const match = dateTimePattern.exec(value);
  if (!match) return null;
  const [, y, m, d] = match.map(Number);
  const calendarDate = new Date(0);
  calendarDate.setUTCFullYear(y, m - 1, d);
  if (calendarDate.getUTCFullYear() !== y || calendarDate.getUTCMonth() !== m - 1 ||
      calendarDate.getUTCDate() !== d) return null;
  const time = new Date(value.replace(',', '.'));
  return Number.isFinite(time.getTime()) ? time.toISOString() : null;
}

export function forwardIntent(body, key) {
  const { agent_id: agentId, call_id: callId } = body?.call ?? {};
  if (typeof agentId !== 'string' || !identityPattern.test(agentId) ||
      typeof callId !== 'string' || !identityPattern.test(callId) ||
      !body.args || typeof body.args !== 'object' || Array.isArray(body.args)) return null;

  const hmac = (domain, parts) => createHmac('sha256', key)
    .update(JSON.stringify(['atlas-appointments', 1, domain, ...parts])).digest('hex');
  const call = { agent_id: agentId, call_tag: hmac('call', [agentId, callId]) };
  const { name, args } = body;

  if (name === declineName) {
    if (typeof args.intent_id !== 'string' || !intentIdPattern.test(args.intent_id)) return null;
    return { name, call, args: { intent_id: args.intent_id } };
  }

  const operation = name === prepareName ? args.operation : name;
  const fields = fieldsByOperation.get(operation);
  if (!fields) return null;
  const proposal = {};
  for (const field of fields) {
    if (typeof args[field] !== 'string' || !args[field].trim()) return null;
    const trimmed = args[field].trim();
    proposal[field] = field.endsWith('_time') ? normalizeTime(trimmed) : trimmed;
    if (proposal[field] === null) return null;
  }
  const digits = proposal.phone_number.replace(/\D/g, '').length;
  if (!/^\+?[0-9(). -]+$/.test(proposal.phone_number) || digits < 7 || digits > 15) return null;

  const request_tag = hmac('proposal', [agentId, operation, ...fields.map(field => proposal[field])]);
  if (name === prepareName) return { name, call, request_tag, args: { operation, ...proposal } };
  if (typeof args.intent_id !== 'string' || !intentIdPattern.test(args.intent_id) ||
      args.confirmed !== true) return null;
  return { name, call, request_tag, args: { ...proposal, intent_id: args.intent_id, confirmed: true } };
}
