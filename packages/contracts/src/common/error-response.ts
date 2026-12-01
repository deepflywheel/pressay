import { z } from 'zod';

export const API_ERROR_CODES = {
  invalidClientHeader: 'invalid_client_header',
  invalidRequest: 'invalid_request',
  unauthorized: 'unauthorized',
  forbidden: 'forbidden',
  clientUnsupported: 'client_unsupported',
  notFound: 'not_found',
  conflict: 'conflict',
  otpInvalid: 'otp_invalid',
  otpExpired: 'otp_expired',
  rateLimited: 'rate_limited',
  emailUndeliverable: 'email_undeliverable',
  quotaExhausted: 'quota_exhausted',
  commandInstructionUnclear: 'command_instruction_unclear',
  upstreamUnavailable: 'upstream_unavailable',
  internalError: 'internal_error',
} as const;

export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];

/**
 * A single factual source for status↔code: Each code has exactly one status (multiple codes can share the same status).
 * The server derives the status from the code. The list of errors in the document is compared with the consistency test reference table. Neither side is allowed to have manual drift.
 */
export const API_ERROR_STATUS = {
  invalid_client_header: 400,
  invalid_request: 400,
  otp_invalid: 400,
  otp_expired: 400,
  unauthorized: 401,
  forbidden: 403,
  client_unsupported: 403,
  not_found: 404,
  conflict: 409,
  command_instruction_unclear: 422,
  rate_limited: 429,
  quota_exhausted: 429,
  internal_error: 500,
  email_undeliverable: 503,
  upstream_unavailable: 503,
} as const satisfies Record<ApiErrorCode, number>;

export type ApiErrorStatus = (typeof API_ERROR_STATUS)[ApiErrorCode];

/**
 * The only valid action for the client regarding an error.
 * Actions are semantic in code: clients follow action branches, not code branches; copywriting can still be localized using code-based copies.
 */
export const CLIENT_ACTIONS = [
  'reauth',
  'reread_then_retry',
  'retry_later',
  'wait_quota',
  'fix_input',
  'restart_flow',
  'update_client',
  'report_defect',
  'give_up',
] as const;
export type ClientAction = (typeof CLIENT_ACTIONS)[number];
export const CLIENT_ACTION_SCHEMA = z.enum(CLIENT_ACTIONS);

/** Code → A single source of truth for actions. It needs to be reconciled line by line with the shared file containing information on incorrect actions. A copy of this data is also generated on the native side using scripts. */
export const API_ERROR_ACTION = {
  invalid_client_header: 'report_defect',
  invalid_request: 'report_defect',
  unauthorized: 'reauth',
  forbidden: 'give_up',
  client_unsupported: 'update_client',
  not_found: 'give_up',
  conflict: 'reread_then_retry',
  otp_invalid: 'fix_input',
  otp_expired: 'restart_flow',
  rate_limited: 'retry_later',
  email_undeliverable: 'retry_later',
  quota_exhausted: 'wait_quota',
  command_instruction_unclear: 'fix_input',
  upstream_unavailable: 'retry_later',
  internal_error: 'report_defect',
} as const satisfies Record<ApiErrorCode, ClientAction>;

/** Unknown code (added in the contract but not updated on the client) is treated as a client defect: reported and abandoned. */
export function clientActionFor(code: string | null | undefined): ClientAction {
  return (API_ERROR_ACTION as Record<string, ClientAction>)[code ?? ''] ?? 'report_defect';
}

/** The business error code is a closed enumeration; new errors must be registered and the multilingual client copy must be updated. */
export const API_ERROR_CODE_SCHEMA = z.enum([
  API_ERROR_CODES.invalidClientHeader,
  API_ERROR_CODES.invalidRequest,
  API_ERROR_CODES.unauthorized,
  API_ERROR_CODES.forbidden,
  API_ERROR_CODES.clientUnsupported,
  API_ERROR_CODES.notFound,
  API_ERROR_CODES.conflict,
  API_ERROR_CODES.otpInvalid,
  API_ERROR_CODES.otpExpired,
  API_ERROR_CODES.rateLimited,
  API_ERROR_CODES.emailUndeliverable,
  API_ERROR_CODES.quotaExhausted,
  API_ERROR_CODES.commandInstructionUnclear,
  API_ERROR_CODES.upstreamUnavailable,
  API_ERROR_CODES.internalError,
]);

export const API_ERROR_RESPONSE_SCHEMA = z.object({
  message: z.string().min(1),
  code: API_ERROR_CODE_SCHEMA,
});

export type ApiErrorResponse = z.infer<typeof API_ERROR_RESPONSE_SCHEMA>;
