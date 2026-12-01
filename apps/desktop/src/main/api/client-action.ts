import type { ApiFailure } from './api-client.js';
import { logger } from '../diagnostics/logger.js';

/**
 * `report_defect` The sole point of action.
 *
 * The contract defines `invalid_request` / `internal_error` and the unknown code as defects: not fixable by users.
 * It's not better to wait. What the client can do is to log it as an error in the devlog, so that troubleshooting can start from the logs.
 * Instead of relying on the user to repeat a text message. Only remember the security scalar, not the main text or server diagnostic messages.
 */
export function reportApiDefect(eventName: string, failure: ApiFailure): void {
  logger.event('error', {
    eventName,
    attrs: {
      'http.response.status_code': failure.status,
      ...(failure.code ? { 'error.code': failure.code } : {}),
      'client.action': failure.action,
    },
  });
}
