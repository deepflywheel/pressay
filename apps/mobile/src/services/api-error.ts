import {
  clientActionFor,
  type ApiErrorCode,
  type ClientAction,
  type DisplayLocale,
} from '@pressay/contracts';

import { localeTag, localized, type Localizable, type LocalizedText } from '../ui/i18n-core';

export class FileRequestError extends Error {
  constructor(
    readonly result: 'timeout' | 'rejected' | 'error',
    readonly category?: import('@pressay/contracts').DiagnosticAttempt['errorCategory'],
    readonly httpStatus?: number,
  ) {
    super('mobile.recording.unavailable');
  }
}

/**
 * Structured representation of API errors.
 *
 * Client follows the contract's "Error Action" branch, not the code branch:
 * `action` Derived from `clientActionFor(code)`, it is the only branch based on the consumption point;
 * `code` Used only to retrieve localized copy of text.
 *
 * The consistency of login state between the keyboard and the host app depends on the ability to distinguish between reauthentication and network failures.
 * Only when the server explicitly responds with "reauth" is the session considered invalid; all other errors must not lead to the user being determined to be unlogged in.
 */
export class ApiError extends Error {
  readonly action: ClientAction;

  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
    notify = true,
  ) {
    super(message);
    this.name = 'ApiError';
    this.action = clientActionFor(code);
    if (notify && this.action === 'update_client') notifyClientUnsupported();
  }
}

/** Only a protected request with an explicit server deletion receipt produces this refusal. */
export class AccountDeletedError extends ApiError {
  constructor() {
    super('Account deleted', 401, 'unauthorized');
  }
}

/**
 * In-process notification for update_client: When the server determines that this version is obsolete, the host app will switch to the blocking interface.
 * Use subscription instead of having each call point make its own judgment—a ruling can occur at any request.
 */
type ClientUnsupportedListener = () => void;
const clientUnsupportedListeners = new Set<ClientUnsupportedListener>();
export function onClientUnsupported(listener: ClientUnsupportedListener): () => void {
  clientUnsupportedListeners.add(listener);
  return () => clientUnsupportedListeners.delete(listener);
}
export function notifyClientUnsupported(): void {
  for (const listener of clientUnsupportedListeners) listener();
}

/**
 * Request did not receive a response from the server: network failure, timeout, or the system blocked the request (the first request from a Guoxing iPhone encountered a network query).
 * Mutually exclusive with ApiError – It is unknown whether the server has processed the request. Retry only at call points that are replay-safe.
 */
export class NoResponseError extends Error {
  /** The request's own time budget ran out (as opposed to a network error or the caller aborting it). */
  readonly timedOut: boolean;

  constructor(message: string, timedOut = false) {
    super(message);
    this.name = 'NoResponseError';
    this.timedOut = timedOut;
  }
}

/** Take the contract actions corresponding to the errors; no actions for non-API errors (disconnection, timeout, local exceptions). */
export function clientActionOf(error: unknown): ClientAction | null {
  return error instanceof ApiError ? error.action : null;
}

/** Dispatch protected HTTP refusals even when the operation is best effort, e.g. quota prewarming. */
type SessionRejectedListener = (error: ApiError, accessToken: string) => void;
const sessionRejectedListeners = new Set<SessionRejectedListener>();
export function onSessionRejected(listener: SessionRejectedListener): () => void {
  sessionRejectedListeners.add(listener);
  return () => sessionRejectedListeners.delete(listener);
}
export function reportSessionRejection(error: ApiError, accessToken?: string): void {
  if (accessToken && error.status === 401)
    for (const listener of sessionRejectedListeners) listener(error, accessToken);
}

/** Only a clear response from the server regarding reauthentication will be considered as session expiration; disconnections, timeouts, etc. are not considered. */
export function isSessionExpiredError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/** Complete Record: Compilation fails here when new error codes are added to the contract, which means a machine force to fill in the three-language strings. */
const API_ERROR_KEYS: Record<ApiErrorCode, string> = {
  rate_limited: '请求过于频繁，请稍后重试',
  email_undeliverable: '验证码发送失败，请稍后重试',
  invalid_client_header: '请求无效，请更新 Pressay 后重试',
  invalid_request: '请求无效，请更新 Pressay 后重试',
  otp_expired: '验证码已过期，请重新获取',
  otp_invalid: '验证码不正确',
  unauthorized: '登录状态已失效，请重新登录',
  forbidden: '没有执行此操作的权限',
  not_found: '没有找到所请求的内容',
  conflict: '内容已更新，请刷新后重试',
  quota_exhausted: 'mobile.notifications.quota_hint',
  command_instruction_unclear: '这条指令没能改动正文，请把要改什么说得更具体',
  upstream_unavailable: '服务暂时不可用，请稍后重试',
  internal_error: '服务暂时不可用，请稍后重试',
  client_unsupported: 'mobile.update.blocked_body',
};

export interface ErrorCopyContext {
  /** Interface language used for displaying recovery moments. */
  locale: DisplayLocale;
  /** `getMe` is the responsive `quota.periodEndsAt`; it indicates the actionable recovery time during the wait_quota period. */
  quotaPeriodEndsAt?: string | null;
}

/** Convert the `periodEndsAt` format into the recovery time in user interface language (in minutes). */
export function formatQuotaRecovery(periodEndsAt: string, locale: DisplayLocale): string {
  const date = new Date(periodEndsAt);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(localeTag(locale), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Actionable copy for wait_quota: with a moment of recovery.
 *
 * The returned value is 「the entire clause + its value», not a concatenated string: The position of the recovery moment within the sentence is determined by the translations in each language.
 * Here, the order of words is fixed for all three languages.
 */
export function quotaRecoveryKey(
  periodEndsAt: string | null | undefined,
  locale: DisplayLocale,
): LocalizedText | null {
  if (!periodEndsAt) return null;
  const recovery = formatQuotaRecovery(periodEndsAt, locale);
  return recovery ? localized('mobile.notifications.quota_recovery', { time: recovery }) : null;
}

/**
 * The user interface only displays actionable errors and does not transmit any server-side or system technical messages.
 * The text content is localized based on the provided code. Only the “wait_quota” parameter is updated to include the specific moment when the recovery occurs.
 */
export function userFacingErrorKey(
  error: unknown,
  fallback: string,
  context?: ErrorCopyContext,
): Localizable {
  if (!(error instanceof ApiError) || !error.code) return fallback;
  if (error.action === 'wait_quota' && context) {
    const recovery = quotaRecoveryKey(context.quotaPeriodEndsAt, context.locale);
    if (recovery) return recovery;
  }
  return (API_ERROR_KEYS as Partial<Record<string, string>>)[error.code] ?? fallback;
}

/**
 * The keyboard can only display text and cannot log in or view quotas by itself, so reauth / wait_quota is necessary.
 * A guide that can be completed on the keyboard, rather than commands like "Please log in again" that cannot be executed on the keyboard and require a server-side process.
 */
export const KEYBOARD_SESSION_REFRESH_HINT = 'mobile.notifications.session_expired';
export const KEYBOARD_QUOTA_HINT = 'mobile.notifications.quota_empty';
export const KEYBOARD_UPDATE_HINT = 'mobile.notifications.update';

export function keyboardVoiceFailureMessage(error: unknown): Localizable {
  if (typeof error === 'object' && error !== null && 'reason' in error) {
    if (error.reason === 'microphone_busy') return 'mobile.voice.error.microphone_busy';
    if (error.reason === 'network_unavailable') return 'mobile.voice.error.network_unavailable';
  }
  switch (clientActionOf(error)) {
    case 'reauth':
      return KEYBOARD_SESSION_REFRESH_HINT;
    case 'wait_quota':
      return KEYBOARD_QUOTA_HINT;
    case 'update_client':
      return KEYBOARD_UPDATE_HINT;
    case 'restart_flow':
      return 'mobile.notifications.flow_expired';
    case 'reread_then_retry':
    case 'retry_later':
    case 'fix_input':
    case 'report_defect':
    case 'give_up':
    case null:
      return userFacingErrorKey(error, '语音输入失败');
  }
}
