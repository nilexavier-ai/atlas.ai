# Stage 4C Retell function setup

Use one agent per business and the shared authenticated Atlas gateway. During
QA, use only the dedicated QA agent, the protected QA Preview and the exact
unpublished Atlas QA test listener. The gateway requires Retell's signature
over the original request and the normal signed call object. Keep args-only
mode off. Set a 30-second function timeout, wait for the response, and set
provider retries to zero for mutations. Set the Preview-only
ATLAS_INTENT_HMAC_KEY to a distinct high-entropy 64-character hexadecimal
value. The gateway never forwards the raw call ID or transcript.

Use these operation-specific fields. Every listed field is a string, and
timestamps must include an explicit UTC offset or Z. Repeat the same
proposal fields on preparation and confirmation.

| Operation | Required proposal fields |
| --- | --- |
| BookAppointment | customer_name, phone_number, location, postcode, job_type, issue_details, appointment_time |
| RescheduleAppointment | customer_name, phone_number, current_appointment_time, new_appointment_time |
| CancelAppointment | customer_name, phone_number, current_appointment_time |

Configure these five functions against the same gateway endpoint:

| Function | Input and result |
| --- | --- |
| PrepareAppointmentIntent | Include operation (an enum of the three names above) and only its required proposal fields. The gateway enforces which fields are required for the selected operation. The success response contains status=prepared and a UUID intent_id. |
| DeclineAppointmentIntent | Include the UUID intent_id from the active preparation. The acknowledgement is status=declined. |
| BookAppointment | Include the booking fields, UUID intent_id and confirmed=true. |
| RescheduleAppointment | Include the reschedule fields, UUID intent_id and confirmed=true. |
| CancelAppointment | Include the cancellation fields, UUID intent_id and confirmed=true. |

Use the intent_id from the immediately preceding successful preparation tool
result for the exact proposal under discussion. Define intent_id as a string.
Do not use a schema const bound to a preloaded Retell dynamic variable. QA
showed that this can preserve an older value even after a fresh preparation.
Ask the customer to explicitly confirm the exact proposal before calling a
mutation function. On any change, prepare again and obtain fresh confirmation.
On decline, send the active ID to the decline tool and wait for acknowledgement.
Close the proposal even if the acknowledgement is missing or uncertain.

For intent_rejected, appointment_superseded, operation_failed or outcome_unknown,
stop that tool path. Do not retry, automatically prepare a replacement, or
confirm success. A fresh proposal requires a new request and confirmation.
For already_confirmed, acknowledge the existing result and make no new
mutation. These rules also apply after timeouts and lost acknowledgements.

For the QA acceptance run, record safe outcomes and hashed correlation tags
only. Include a clean mock or test call initialized with a stale variable to
check that the latest preparation output supersedes it. Then repeat through
the actual protected gateway and test listener. A Retell playground session
and text simulation can share the same provider call ID. Record that as a
test-surface limitation if distinct identities are unavailable.
