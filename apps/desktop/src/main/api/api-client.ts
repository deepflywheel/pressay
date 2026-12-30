import { ticketAttemptFactory } from '../diagnostics/speech-trace.js';
import {
  hedgeTicketRequest,
  type TicketHedgeStats,
  type TicketAttemptVerdict,
} from '@pressay/speech-client';
import {
  COMMAND_REQUEST_TIMEOUT_MS,
  SPEECH_RUN_DEV_CONFIG_HEADER,
  SPEECH_RUN_FLOW_HEADER,
} from '@pressay/contracts';
import {
  SPEECH_FALLBACK,
  SPEECH_FILE_LIMIT_HEADER,
  SPEECH_FILE_LIMIT_REASON_SCHEMA,
  type SpeechFileLimitReason,
  grantSpeechFileContract,
  completeSpeechFileContract,
  type GrantSpeechFileBody,
  type GrantSpeechFileResponse,
  type CompleteSpeechFileBody,
  type SpeechFileTask,
  createFeedbackContract,
  confirmFeedbackAudioContract,
  type CreateFeedbackBody,
  type CreateFeedbackResponse,
  type FeedbackAudioUpload,
  createEmailOtpChallengeContract,
  EMAIL_OTP_PURPOSE_HEADER,
  type EmailOtpPurpose,
  createAuthSessionContract,
  type LegalAcceptance,
  listDictionaryEntriesContract,
  mergeDictionaryEntriesContract,
  toDictionaryPushEntry,
  type DictionaryEntry,
  type ListDictionaryEntriesResponse,
  type MergeDictionaryEntriesResponse,
  createClientEventContract,
  answerOnboardingSurveyContract,
  getFeatureFlagsContract,
  type GetFeatureFlagsResponse,
  createSpeechRunContract,
  prepareSpeechGrantContract,
  deleteAuthSessionContract,
  deletionAuthContract,
  type DeletionAuthBody,
  type DeletionAuthResponse,
  deleteMeContract,
  getAvatarContract,
  getMeContract,
  getSpeechProvidersContract,
  GET_SPEECH_PROVIDERS_RESPONSE_SCHEMA,
  SPEECH_PROVIDER_SCHEMA,
  updateMyPreferencesContract,
  commandContract,
  dictionaryCandidatesContract,
  type SpeechRunConfig,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  API_ERROR_CODES,
  API_ERROR_STATUS,
  DF_CLIENT_HEADER,
  DF_CLIENT_CAPABILITIES_HEADER,
  QUOTA_BACKUP_CAPABILITY,
  GET_CLIENT_POLICY_CONTRACT,
  clientActionFor,
  formatClientHeader,
  type ClientPolicy,
  externalApiPath,
  toRequestInit,
  type EndpointContract,
  type CreateEmailOtpChallengeResponse,
  type CreateAuthSessionResponse,
  type CreateClientEventBody,
  type OnboardingSurveyAnswer,
  type CreateSpeechRunResponse,
  type GetSpeechProvidersResponse,
  type SpeechProvider,
  type CommandRequestBody,
  type DictionaryCandidatesRequestBody,
  type DictionaryCandidatesResponse,
  type CommandResult,
  type GetMeResponse,
  type UpdateMyPreferencesBody,
  type UpdateMyPreferencesResponse,
} from '@pressay/contracts';
import {
  injectTraceContext,
  formatTraceparent,
  type DevlogTraceContext,
} from '@deepflywheel/devlog';
import type { z } from 'zod';

import { APP_VERSION } from '../app-version.js';
import type { ApiFailureAction } from '../../shared/ipc-contract.js';
import { getRuntimeProfile } from '../runtime/runtime-profile.js';
import { logger } from '../diagnostics/logger.js';
import { recordTicketStats } from './ticket-stats.js';

/**
 * Server-side API client.
 *
 * Used only in the main process: The rendering layer cannot obtain a token, so it is not possible to bypass the main process and directly call the backend.
 * This approach of "credentials existing only in one process" is structural, not maintained by conventions.
 */

/**
 * Production backend.
 *
 * Native client connection established `api.pressay.ai`; the host-only Cookie session from the website still uses the site domain name
 * Same-origin `/api/` entry access, both share the same Realm backend but do not share browser credentials.
 */
/** After speaking, network requests must be bounded; otherwise, the microphone will continue to occupy the resource without any feedback. */
const API_TIMEOUT_MS = 10_000;
/** Command requests wait for the shared client limit, which stays above the server execution hard limit. */
const COMMAND_TIMEOUT_MS = COMMAND_REQUEST_TIMEOUT_MS;
/** Budget for direct feedback recording: Files up to approximately 17 MB need to be transmitted even during slow upload, without unnecessarily occupying the form. */
const FEEDBACK_AUDIO_UPLOAD_TIMEOUT_MS = 120_000;

export interface ApiFailure {
  readonly ok: false;
  readonly status: number;
  readonly message: string;
  readonly code?: string;
  readonly accountDeleted?: true;
  readonly speechFileLimit?: SpeechFileLimitReason;
  readonly devSpeechConfigMissing?: true;
  /** For diagnostic purposes only; actions are still controlled by 'action'; dynamic exceptions are not exposed. */
  readonly transportFailure?: 'timeout' | 'cancelled';
  /**
   * The only legitimate action the client can take in the face of this failure is to derive from the code at once (Contract `clientActionFor`).
   * Consumer only sees `action`: The same code is processed in the same invocation point, and no changes are required to the invocation points for new code.
   */
  readonly action: ApiFailureAction;
}

export type ApiResult<TResponse> = { readonly ok: true; readonly data: TResponse } | ApiFailure;

/** Server explicitly refuses: Actions are determined by the code. Unknown codes are handled by the contract package according to the client's defects. */
/**
 * Version Self-Declaration: Each request carries the kind and version.
 * The server determines the access state based on these criteria. It is an identity, not a credential, and does not participate in authentication.
 */
export const CLIENT_HEADER_VALUE = formatClientHeader({
  kind: process.platform === 'win32' ? 'pressay-windows' : 'pressay-macos',
  version: APP_VERSION,
});

/**
 * Failure Observer: The access service learned that "a request was ruled as update_client".
 * Avoid using injection instead of direct import to prevent the API-client ↔ admission-service loop.
 */
let businessBlocked = () => false;
export function setBusinessAdmission(blocked: () => boolean): void {
  businessBlocked = blocked;
}

type SessionRejectionObserver = (token: string) => ((deleted: boolean) => boolean) | undefined;
let observeSession: SessionRejectionObserver | undefined;
export function observeSessionRejections(observer: SessionRejectionObserver): void {
  observeSession = observer;
}

let apiFailureObserver: ((failure: ApiFailure) => void) | null = null;
export function observeApiFailures(observer: (failure: ApiFailure) => void): void {
  apiFailureObserver = observer;
}

function rejected(status: number, payload: Record<string, unknown>): ApiFailure {
  // A proxy can strip a 401 body or return a contradictory error. Only a 401
  // can request reauthentication. Discard a conflicting code before deriving the action.
  const bodyCode = typeof payload?.['code'] === 'string' ? payload['code'] : undefined;
  const code =
    status === API_ERROR_STATUS[API_ERROR_CODES.unauthorized]
      ? API_ERROR_CODES.unauthorized
      : bodyCode === API_ERROR_CODES.unauthorized
        ? undefined
        : bodyCode;
  const failure: ApiFailure = {
    ok: false,
    status,
    message: String(payload?.['message'] ?? '请求失败'),
    ...(code ? { code } : {}),
    action: clientActionFor(code),
  };
  return failure;
}

/** Request not reached the server (disconnection, service not started, timeout): Situations outside the contract, specifically classified as `network`. */
function unreachable(error: unknown, signal: AbortSignal): ApiFailure {
  const cause = signal.aborted ? signal.reason : error;
  const transportFailure =
    cause instanceof Error && cause.name === 'TimeoutError'
      ? 'timeout'
      : signal.aborted
        ? 'cancelled'
        : undefined;
  return {
    ok: false,
    status: 0,
    message: `无法连接到 Pressay 服务：${String(error)}`,
    action: 'network',
    ...(transportFailure ? { transportFailure } : {}),
  };
}

/** Only a request that never got an answer may be outrun by a resend; any server answer settles the ticket. */
function ticketAttemptVerdict(result: ApiResult<unknown>): TicketAttemptVerdict {
  return !result.ok && result.status === 0 && result.action === 'network' ? 'transport' : 'settle';
}

/** The server returned data that is incomprehensible in this version: the mismatch in both contracts indicates a defect rather than a failure. */
function incompatible(message: string): ApiFailure {
  return { ok: false, status: 0, message, action: 'report_defect' };
}

type AnyEndpointContract = EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>;

export interface ApiTransport {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly timeoutSignal: (milliseconds: number) => AbortSignal;
}

const defaultApiTransport: ApiTransport = {
  fetch: (url, init) => globalThis.fetch(url, init),
  timeoutSignal: (milliseconds) => AbortSignal.timeout(milliseconds),
};

function requestSignal(
  transport: ApiTransport,
  timeoutMs: number,
  callerSignal?: AbortSignal,
): AbortSignal {
  const timeout = transport.timeoutSignal(timeoutMs);
  return callerSignal ? AbortSignal.any([timeout, callerSignal]) : timeout;
}

/**
 * Verify the request body according to the contract package's request schema before sending.
 *
 * Breach is a client defect (the contract defines `invalid_request` as `report_defect`): Stopped locally.
 * The shape is completely identical to the server-side 400, and the calling point follows the same `report_defect` branch, so there is no need to distinguish between the two.
 * Devlog only records endpoint keys and error field paths—the main text is never saved.
 */
function contractViolation(
  contract: AnyEndpointContract,
  issues: readonly z.ZodIssue[],
): ApiFailure {
  const code = API_ERROR_CODES.invalidRequest;
  logger.event('error', {
    eventName: 'api.request.contract_violation',
    attrs: {
      'api.endpoint': contract.meta.key,
      'api.issue_paths': issues.map((issue) => issue.path.join('.')).join(','),
    },
  });
  return {
    ok: false,
    status: API_ERROR_STATUS[code],
    message: `${contract.meta.key} 请求不符合契约`,
    code,
    action: clientActionFor(code),
  };
}

/** The shape of the requested schema is `{ body? }` (void endpoints are empty objects); path parameters are not used on the desktop. */
function validateRequest(
  contract: AnyEndpointContract,
  body: unknown,
  query?: Readonly<Record<string, string | number | boolean | undefined>>,
  params?: Readonly<Record<string, string>>,
): ApiFailure | null {
  const parsed = contract.request.safeParse({
    ...(params === undefined ? {} : { params }),
    ...(body === undefined ? {} : { body }),
    ...(query === undefined ? {} : { query }),
  });
  return parsed.success ? null : contractViolation(contract, parsed.error.issues);
}

/**
 * Failure to synthesize when no local sessions are available, the shape is exactly the same as the server response 401.
 * Let "unlogged" and "logged invalid" go to the same `reauth` branch; the calling point does not need to distinguish between the two.
 */
export function unauthenticatedFailure(message: string): ApiFailure {
  const code = API_ERROR_CODES.unauthorized;
  return {
    ok: false,
    status: API_ERROR_STATUS[code],
    message,
    code,
    action: clientActionFor(code),
  };
}

export function baseUrl(): string {
  const profile = getRuntimeProfile();
  const override = profile.allowsApiOverride ? process.env['PRESSAY_API_BASE_URL'] : undefined;
  return override || profile.apiBaseUrl;
}

/**
 * Whether the request header and request body are derived from contract metadata (`toRequestInit`). Only tracking headers and timeouts are provided here.
 * Violation of contract calls (body in non-body endpoints, bearer endpoints without token) throw an error locally, not 400 on the server side.
 * The request body first checks the contract request schema; requests that violate the schema are not sent at all.
 * Only complete contract objects are accepted, not `meta`: verification is path-based, and call points cannot be bypassed.
 */
async function call<TResponse>(
  contract: AnyEndpointContract,
  options: {
    body?: unknown;
    params?: Readonly<Record<string, string>>;
    token?: string;
    timeoutMs?: number;
    traceContext?: DevlogTraceContext;
    segmentedSpeech?: boolean;
    emailOtpPurpose?: EmailOtpPurpose;
    /** Query parameters, encoded according to the contract `toRequestInit`. */
    query?: Readonly<Record<string, string | number | boolean | undefined>>;
    /** Termination signal from the caller; the union of the termination signal and the timeout signal, whichever is triggered first will immediately end the request. */
    signal?: AbortSignal;
  } = {},
  transport: ApiTransport = defaultApiTransport,
): Promise<ApiResult<TResponse>> {
  if (contract.meta.key !== GET_CLIENT_POLICY_CONTRACT.meta.key && businessBlocked()) {
    return {
      ok: false,
      status: 403,
      action: 'update_client',
      code: API_ERROR_CODES.clientUnsupported,
      message: '请更新客户端',
    };
  }
  const violation = validateRequest(contract, options.body, options.query, options.params);
  if (violation) return violation;
  const traceHeaders: Record<string, string> = {
    [DF_CLIENT_HEADER]: CLIENT_HEADER_VALUE,
    [DF_CLIENT_CAPABILITIES_HEADER]: QUOTA_BACKUP_CAPABILITY,
  };
  if (contract.meta.key === createEmailOtpChallengeContract.meta.key && options.emailOtpPurpose) {
    traceHeaders[EMAIL_OTP_PURPOSE_HEADER] = options.emailOtpPurpose;
  }
  if (options.segmentedSpeech) traceHeaders[SPEECH_RUN_FLOW_HEADER] = 'segmented';
  if (options.traceContext) injectTraceContext(options.traceContext, traceHeaders);
  const init = toRequestInit(contract.meta, {
    ...(options.token ? { token: options.token } : {}),
    ...(options.params ? { params: options.params } : {}),
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.query === undefined ? {} : { query: options.query }),
    headers: traceHeaders,
  });
  const url = `${baseUrl()}${externalApiPath(init.path)}`;

  const onUnauthorized =
    (contract.meta.auth === 'bearer-session' || contract.meta.auth === 'billing-session') &&
    options.token
      ? observeSession?.(options.token)
      : undefined;
  const signal = requestSignal(transport, options.timeoutMs ?? API_TIMEOUT_MS, options.signal);
  try {
    const response = await transport.fetch(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
      signal,
    });

    const deletionConfirmed =
      response.status === 401 &&
      onUnauthorized?.(response.headers.get('X-Pressay-Account-Deleted') === '1');

    if (response.ok && contract.meta.key === getAvatarContract.meta.key) {
      const parsed = contract.response.safeParse(new Uint8Array(await response.arrayBuffer()));
      return parsed.success
        ? { ok: true, data: parsed.data as TResponse }
        : incompatible('Invalid avatar');
    }
    if (response.status === 204) {
      const parsed = contract.response.safeParse(null);
      return parsed.success
        ? { ok: true, data: parsed.data as TResponse }
        : incompatible(`${contract.meta.key} 返回了不兼容的数据`);
    }

    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const failure = rejected(response.status, payload);
      if (deletionConfirmed) return { ...failure, accountDeleted: true };
      if (contract.meta.key !== GET_CLIENT_POLICY_CONTRACT.meta.key) apiFailureObserver?.(failure);
      if (
        contract.meta.key === createSpeechRunContract.meta.key &&
        getRuntimeProfile().kind === 'development' &&
        failure.code === API_ERROR_CODES.upstreamUnavailable &&
        response.headers.get(SPEECH_RUN_DEV_CONFIG_HEADER) === 'missing-asr'
      ) {
        return { ...failure, devSpeechConfigMissing: true };
      }
      if (
        contract.meta.key === grantSpeechFileContract.meta.key &&
        response.status === API_ERROR_STATUS[API_ERROR_CODES.rateLimited] &&
        failure.action === 'retry_later'
      ) {
        const reason = SPEECH_FILE_LIMIT_REASON_SCHEMA.safeParse(
          response.headers.get(SPEECH_FILE_LIMIT_HEADER),
        );
        if (reason.success) return { ...failure, speechFileLimit: reason.data };
      }
      return failure;
    }
    const parsed = contract.response.safeParse(payload);
    return parsed.success
      ? { ok: true, data: parsed.data as TResponse }
      : incompatible(`${contract.meta.key} 返回了不兼容的数据`);
  } catch (error) {
    // Network unreachable and service not started are represented the same on the client side, both classified as 0.
    return unreachable(error, signal);
  }
}

export function createApiClient(transport: ApiTransport = defaultApiTransport) {
  const request = <TResponse>(
    contract: AnyEndpointContract,
    options?: Parameters<typeof call<TResponse>>[1],
    nextAttempt?: ReturnType<typeof ticketAttemptFactory>,
  ) => {
    const send = () => call<TResponse>(contract, options, transport);
    const attempt =
      contract === createSpeechRunContract ||
      contract === grantSpeechFileContract ||
      contract === completeSpeechFileContract
        ? (nextAttempt ?? ticketAttemptFactory())()
        : undefined;
    if (!attempt) return send();
    return attempt.run(send).then(
      (result) => {
        if (!result.ok && result.status) attempt.mark({ status: result.status });
        attempt.end(
          result.ok
            ? undefined
            : (result.transportFailure ?? (result.status ? 'http_error' : 'unknown')),
        );
        return result;
      },
      (error: unknown) => {
        attempt.failed(error);
        attempt.end('unknown');
        throw error;
      },
    );
  };

  return {
    grantSpeechFile(token: string, body: GrantSpeechFileBody, signal?: AbortSignal) {
      return request<GrantSpeechFileResponse>(grantSpeechFileContract, {
        token,
        body,
        signal,
        timeoutMs: SPEECH_FALLBACK.fileGrantTimeoutMs,
      });
    },
    completeSpeechFile(token: string, body: CompleteSpeechFileBody, signal?: AbortSignal) {
      return request<SpeechFileTask>(completeSpeechFileContract, { token, body, signal });
    },
    /** Access policy reading; public endpoint, no credentials required and not blocked by hard limits. */
    getClientPolicy() {
      return request<ClientPolicy>(GET_CLIENT_POLICY_CONTRACT);
    },

    /** Website for issuing bearer session tickets: The same issuance interface as Google tickets, but with a different grantType. */
    redeemHandoffTicket(ticket: string, codeVerifier?: string) {
      return request<CreateAuthSessionResponse>(createAuthSessionContract, {
        body: { grantType: 'handoff_ticket', ticket, ...(codeVerifier ? { codeVerifier } : {}) },
      });
    },
    signInWithEmail(
      challengeToken: string,
      emailOtpCode: string,
      legalAcceptance: LegalAcceptance,
    ) {
      return request<CreateAuthSessionResponse>(createAuthSessionContract, {
        body: { grantType: 'email_otp', challengeToken, emailOtpCode, legalAcceptance },
      });
    },
    requestEmailCode(email: string, locale: string, emailOtpPurpose: EmailOtpPurpose) {
      return request<CreateEmailOtpChallengeResponse>(createEmailOtpChallengeContract, {
        body: { email, locale },
        emailOtpPurpose,
      });
    },

    signOut(token: string) {
      return request<null>(deleteAuthSessionContract, { token });
    },

    /** Verify the account holder before requesting deletion. */
    deletionAuth(token: string, body: DeletionAuthBody) {
      return request<DeletionAuthResponse>(deletionAuthContract, { token, body });
    },
    deleteAccount(token: string, challengeToken: string, emailOtpCode?: string) {
      return request<null>(deleteMeContract, {
        token,
        body:
          emailOtpCode === undefined ? { proof: challengeToken } : { challengeToken, emailOtpCode },
      });
    },

    avatar(token: string) {
      return request<Uint8Array>(getAvatarContract, { token });
    },

    me(token: string) {
      return request<GetMeResponse>(getMeContract, { token });
    },

    /** Account dictionary merge copy: `sinceRevision` is the account serial number obtained from the last pull, 0 indicates full data. */
    listDictionaryEntries(token: string, sinceRevision: number) {
      return request<ListDictionaryEntriesResponse>(listDictionaryEntriesContract, {
        token,
        query: { sinceRevision },
      });
    },

    mergeDictionaryEntries(token: string, entries: readonly DictionaryEntry[]) {
      // Revision is allocated by the server side and does not go into the request body; the same implementation is separated using a contract package, and neither end writes the same code.
      const body = { entries: entries.map(toDictionaryPushEntry) };
      return request<MergeDictionaryEntriesResponse>(mergeDictionaryEntriesContract, {
        token,
        body,
      });
    },

    updatePreferences(token: string, body: UpdateMyPreferencesBody) {
      return request<UpdateMyPreferencesResponse>(updateMyPreferencesContract, { token, body });
    },

    async recordClientEvent(token: string, body: CreateClientEventBody) {
      const result = await request<null>(createClientEventContract, { token, body });
      // A rollback to a strict older server must not block the durable event queue.
      if (!result.ok && result.status === 400 && 'speechTrace' in body && body.speechTrace) {
        const { speechTrace: _trace, ...legacy } = body;
        return request<null>(createClientEventContract, { token, body: legacy });
      }
      return result;
    },

    getFeatureFlags(token: string) {
      return request<GetFeatureFlagsResponse>(getFeatureFlagsContract, { token, timeoutMs: 750 });
    },

    /** Question onboarding survey API of the guide questionnaire: One question at a time, only this question needs to be modified. */
    answerOnboardingSurvey(token: string, body: OnboardingSurveyAnswer) {
      return request<null>(answerOnboardingSurveyContract, { token, body });
    },

    /**
     * Historical Record Feedback: The same `feedbackId` retries only affect one row at a time. Retries before confirmation will reissue the upload address.
     * The request body contains user content. If there is a failure, only a stable status and action will be returned, with no log entries recorded.
     */
    createFeedback(token: string, body: CreateFeedbackBody, signal?: AbortSignal) {
      return request<CreateFeedbackResponse>(createFeedbackContract, { token, body, signal });
    },

    /** Confirmed that the feedback recording has been uploaded; if the object does not exist or the byte count does not match, the server will return `conflict`. */
    confirmFeedbackAudio(token: string, feedbackId: string, signal?: AbortSignal) {
      return request<null>(confirmFeedbackAudioContract, { token, params: { feedbackId }, signal });
    },

    /**
     * Feedback recordings are directly sent to private storage: no application server of Pressay is involved, and no session credentials or version headers are included.
     * The signature of the upload address binds `Content-Type` to `Content-Length`, and both must be exactly consistent with what was declared at the time of submission.
     * The address itself is a one-time credential: used only for this single request, without any logging.
     */
    async uploadFeedbackAudio(
      upload: FeedbackAudioUpload,
      audio: Uint8Array,
      signal?: AbortSignal,
    ): Promise<boolean> {
      try {
        const response = await transport.fetch(upload.url, {
          method: 'PUT',
          headers: {
            'content-type': upload.contentType,
            'content-length': String(audio.byteLength),
          },
          body: audio as BodyInit,
          signal: requestSignal(transport, FEEDBACK_AUDIO_UPLOAD_TIMEOUT_MS, signal),
        });
        return response.ok;
      } catch {
        return false;
      }
    },

    createFileVoiceRun(
      token: string,
      requestId: string,
      fileTaskId: string,
      fileTranscript: string,
      traceContext?: DevlogTraceContext,
      fileConfig?: SpeechRunConfig,
      signal?: AbortSignal,
    ) {
      return request<CreateSpeechRunResponse>(createSpeechRunContract, {
        token,
        ...(signal ? { signal } : {}),
        body: { requestId, fileTaskId, fileTranscript, ...(fileConfig ? { fileConfig } : {}) },
        timeoutMs: SPEECH_FLOW_TICKET_TIMEOUT_MS + (fileConfig ? SPEECH_FLOW_REFINE_TIMEOUT_MS : 0),
        traceContext,
      });
    },
    prepareVoiceGrant(token: string, preferredProviderId?: string) {
      return request<{ expiresAt: string | null }>(prepareSpeechGrantContract, {
        token,
        body: {
          supportedProviderIds: SPEECH_PROVIDER_SCHEMA.options,
          ...(preferredProviderId ? { preferredProviderId } : {}),
        },
      });
    },

    async createVoiceRun(
      token: string,
      requestId: string,
      avoidProviderId?: SpeechProvider,
      traceContext?: DevlogTraceContext,
      warmHolder?: 'app',
      continuationTicket?: string,
      segmentedSpeech = false,
      preferredProviderId?: string,
      coolingProvider?: SpeechProvider,
    ) {
      // One stuck request must not cost the run its realtime path: resend the same body (same requestId, so the
      // server joins or replays the one issuance) when nothing has answered yet, and take the first answer.
      let stats: TicketHedgeStats | undefined;
      const nextAttempt = ticketAttemptFactory();
      const result = await hedgeTicketRequest(
        (_attempt, timeoutMs, signal) =>
          request<CreateSpeechRunResponse>(
            createSpeechRunContract,
            {
              token,
              body: {
                requestId,
                ...(warmHolder ? { warmHolder } : {}),
                ...(continuationTicket ? { continuationTicket } : {}),
                ...(preferredProviderId ? { preferredProviderId } : {}),
                ...(avoidProviderId
                  ? { fallbackFromProviderId: avoidProviderId }
                  : coolingProvider
                    ? { avoidProviderId: coolingProvider }
                    : {}),
                // Declared fully supported vendors (including handshake authentication); only server-side candidates can be narrowed down.
                supportedProviderIds: SPEECH_PROVIDER_SCHEMA.options,
              },
              timeoutMs,
              signal,
              traceContext,
              segmentedSpeech,
            },
            nextAttempt,
          ),
        {
          classify: ticketAttemptVerdict,
          timeoutMs: SPEECH_FLOW_TICKET_TIMEOUT_MS,
          onSettled: (settled) => {
            stats = settled;
          },
        },
      );
      if (stats) recordTicketStats(result, stats);
      return result;
    },

    /** provider Catalog: Rereads every time it is opened; retains only "Auto" if failed. */
    async speechProviders(token: string): Promise<ApiResult<GetSpeechProvidersResponse>> {
      const result = await request<unknown>(getSpeechProvidersContract, { token });
      if (!result.ok) return result;
      const parsed = GET_SPEECH_PROVIDERS_RESPONSE_SCHEMA.safeParse(result.data);
      if (!parsed.success) return incompatible('供应商目录返回了不兼容的数据');
      return { ok: true, data: parsed.data };
    },

    /**
     * Command mode: Complete response for a single request.
     * Rewriting a long text may significantly exceed the scope of a regular request; please provide a higher budget. If the task fails, no partial output will be returned—the caller retains the content before execution.
     */
    command(
      token: string,
      body: CommandRequestBody,
      signal?: AbortSignal,
    ): Promise<ApiResult<CommandResult>> {
      return request<CommandResult>(commandContract, {
        token,
        body,
        timeoutMs: COMMAND_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
    },

    /**
     * Judgment of Dictionary Candidates: A request made after the observation window ends.
     * No retry; budget is determined at the same level of precision as rewriting.
     */
    dictionaryCandidates(
      token: string,
      body: DictionaryCandidatesRequestBody,
      signal?: AbortSignal,
    ): Promise<ApiResult<DictionaryCandidatesResponse>> {
      return request<DictionaryCandidatesResponse>(dictionaryCandidatesContract, {
        token,
        body,
        timeoutMs: COMMAND_TIMEOUT_MS,
        ...(signal ? { signal } : {}),
      });
    },

    /** The WebSocket address is derived from the HTTP base, avoiding configuration drift in two places. */
    voiceWebSocketUrl(
      channelPath: string,
      ticket: string,
      traceContext?: DevlogTraceContext,
    ): string {
      const url = new URL(baseUrl());
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.pathname = channelPath;
      url.searchParams.set('ticket', ticket);
      if (traceContext) url.searchParams.set('traceparent', formatTraceparent(traceContext));
      return url.toString();
    },
  };
}

export const apiClient = createApiClient();
