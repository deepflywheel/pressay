import { hedgeTicketRequest, type TicketHedgeStats } from '@pressay/speech-client';
import { ClientPolicySession, CLIENT_POLICY_SNAPSHOT_SCHEMA } from '@pressay/local-storage';
import { COMMAND_REQUEST_TIMEOUT_MS, SPEECH_RUN_FLOW_HEADER } from '@pressay/contracts';
import {
  API_ERROR_CODES,
  DF_CLIENT_HEADER,
  CLIENT_DOWNLOAD_URLS,
  CLIENT_POLICY_SCHEMA,
  DF_CLIENT_CAPABILITIES_HEADER,
  QUOTA_BACKUP_CAPABILITY,
  GET_CLIENT_POLICY_CONTRACT,
  createAuthSessionContract,
  type LegalAcceptance,
  createEmailOtpChallengeContract,
  EMAIL_OTP_PURPOSE_HEADER,
  type EmailOtpPurpose,
  createClientEventContract,
  createSpeechRunContract,
  prepareSpeechGrantContract,
  grantSpeechFileContract,
  completeSpeechFileContract,
  createFeedbackContract,
  confirmFeedbackAudioContract,
  type CreateFeedbackBody,
  type GrantSpeechFileBody,
  type CompleteSpeechFileBody,
  deleteAuthSessionContract,
  deletionAuthContract,
  type DeletionAuthBody,
  type DeletionAuthResponse,
  deleteMeContract,
  externalApiPath,
  getAvatarContract,
  avatarDataUri,
  getMeContract,
  listDictionaryEntriesContract,
  mergeDictionaryEntriesContract,
  getSpeechProvidersContract,
  toDictionaryPushEntry,
  formatClientHeader,
  toRequestInit,
  updateMyPreferencesContract,
  type DictionaryEntry,
  type ListDictionaryEntriesResponse,
  type MergeDictionaryEntriesResponse,
  type CreateClientEventBody,
  type EndpointContract,
  type MyPreferences,
  type DisplayLocale,
  type UpdateMyPreferencesBody,
  type GetClientPolicyResponse,
  type GetMeResponse,
  type GetSpeechProvidersResponse,
  type SpeechProvider,
  type SpeechRunConfig,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_TICKET_TIMEOUT_MS,
  SPEECH_FALLBACK,
  commandContract,
  createBillingStoreContextContract,
  createBillingStorePurchaseContract,
  createBillingStorePurchaseOutcomeContract,
  getBillingStorePurchaseContract,
  reconcileBillingStorePurchasesContract,
  getBillingAccountContract,
  type BillingStorePurchaseRequest,
  type CommandRequestBody,
  type CommandResult,
} from '@pressay/contracts';
import { Platform } from 'react-native';
import type { z } from 'zod';

import packageJson from '../../package.json';
import { mobileRuntime, type NativeHttpResponse } from '../native/mobile-runtime';
import { IS_HARMONY } from '../native/platform';

import {
  AccountDeletedError,
  ApiError,
  NoResponseError,
  reportSessionRejection,
} from './api-error';
import { devlog } from './devlog';
import { recordTicketStats } from './ticket-stats';
import { makeWebSocketUrl } from './websocket-url';

/**
 * The local platform determines only once: the version header and the product event envelope are shared, so they do not each speak separately.
 * HarmonyOS is the `android` platform for product events but its own version group (`pressay-harmony`, from the
 * native constants), with its own version line.
 */
const CLIENT_PLATFORM = Platform.OS === 'ios' ? 'ios' : 'android';

/** Version self-provisioning: Identities are not credentials and do not participate in authentication. */
const kind =
  CLIENT_PLATFORM === 'android'
    ? (mobileRuntime.clientIdentity?.clientKind ?? 'pressay-android-direct')
    : 'pressay-ios';
export const mobileDownloadUrl = CLIENT_DOWNLOAD_URLS[kind];
export const CLIENT_HEADER_VALUE = formatClientHeader({
  kind,
  version: mobileRuntime.clientIdentity?.clientVersion ?? packageJson.version,
});
function createMobilePolicy(): Pick<
  ClientPolicySession,
  'check' | 'snapshot' | 'subscribe' | 'dismiss' | 'businessRejected'
> {
  const android = mobileRuntime.androidPolicyBridge;
  if (!android)
    return new ClientPolicySession(
      mobileRuntime.clientPolicyCache,
      (snapshot) => mobileRuntime.writeClientPolicy(snapshot),
      () => getClientPolicy(),
    );

  // The Android (and HarmonyOS) host app and the input method have different React instances. Requests from the same native owner are merged, and atomic changes are blocked.
  let previous: string | undefined;
  let state = CLIENT_POLICY_SNAPSHOT_SCHEMA.parse({
    blocked: false,
    policy: null,
    dismissedAt: null,
  });
  const snapshot = () => {
    const raw = android.read();
    if (raw !== previous) {
      const parsed = CLIENT_POLICY_SNAPSHOT_SCHEMA.safeParse(JSON.parse(raw));
      if (parsed.success) state = parsed.data;
      previous = raw;
    }
    return state;
  };
  const check = async (reason: 'auto' | 'manual' | 'rejected') => {
    const raw = await android.check(reason);
    return raw ? CLIENT_POLICY_SCHEMA.parse(JSON.parse(raw)) : null;
  };
  return {
    snapshot,
    subscribe: android.observe,
    dismiss: android.dismiss,
    check,
    businessRejected: () => check('rejected'),
  };
}

export const mobilePolicy = createMobilePolicy();
let pendingBusinessRejections = 0;

let returningFromUpdate = false;

export async function openMobileUpdate(url: string): Promise<void> {
  returningFromUpdate = true;
  try {
    await mobileRuntime.openUrl(url);
  } catch (error) {
    returningFromUpdate = false;
    throw error;
  }
}

export function checkMobileActivation(): void {
  // Returning from an explicit update is a continuation of that user action.
  const reason = returningFromUpdate ? 'manual' : 'auto';
  returningFromUpdate = false;
  const rejection = mobileRuntime.keyboardVersionRejection?.();
  if (rejection) {
    void mobilePolicy.businessRejected().then((policy) => {
      if (policy) mobileRuntime.acknowledgeKeyboardVersionRejection(rejection);
    });
  } else void mobilePolicy.check(reason);
}

/** Source field of the product event envelope: Same origin as the version self-head. */
export const CLIENT_EVENT_ORIGIN: Pick<CreateClientEventBody, 'platform' | 'clientVersion'> = {
  platform: CLIENT_PLATFORM,
  clientVersion: packageJson.version,
};

export const API_BASE_URL = mobileRuntime.developmentBuild
  ? mobileRuntime.developmentApiBaseUrl()
  : 'https://api.pressay.ai';

interface ErrorPayload {
  message?: string;
  code?: string;
}
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
/** Command requests wait for the shared client limit, which stays above the server execution hard limit. */
const COMMAND_TIMEOUT_MS = COMMAND_REQUEST_TIMEOUT_MS;

/**
 * HarmonyOS requests RN fetch cannot send as given go through the native Remote Communication Kit bridge:
 * - PATCH: @ohos.net.http has no such method below API 26;
 * - any other method without a body (sign-out's DELETE, bodyless syncs): @ohos.net.http adds a default
 *   `Content-Type: application/json`, and the server rejects an empty JSON body as unparseable (400).
 * GET / HEAD, requests with a body, and other platforms keep using fetch.
 */
function nativeHttpFor(options: RequestInit) {
  if (!IS_HARMONY) return null;
  const method = options.method?.toUpperCase() ?? 'GET';
  const bodyless = options.body === undefined || options.body === null;
  if (method !== 'PATCH' && (method === 'GET' || method === 'HEAD' || !bodyless)) return null;
  if (!bodyless && typeof options.body !== 'string') return null;
  return mobileRuntime.nativeHttpRequest;
}

async function nativeFetch(
  send: (headers: Record<string, string>) => Promise<NativeHttpResponse>,
  options: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  const headers: Record<string, string> = {};
  new Headers(options.headers).forEach((value, name) => {
    headers[name] = value;
  });
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(new Error('Aborted'));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
  const result = await Promise.race([send(headers), aborted]);
  const noBody = result.status === 204 || result.status === 205 || result.status === 304;
  return new Response(noBody ? null : result.body, {
    status: result.status,
    headers: JSON.parse(result.headers) as Record<string, string>,
  });
}

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
  isolateGrant = false,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const abort = () => controller.abort();
  options.signal?.addEventListener('abort', abort, { once: true });
  if (options.signal?.aborted) controller.abort();
  try {
    const transport = isolateGrant && mobileRuntime.isolatedGrantTransport;
    if (transport && options.method === 'POST' && typeof options.body === 'string') {
      const id = 'grant:' + makeVoiceRunRequestId();
      const cancel = () => void transport.cancel(id).catch(() => undefined);
      if (controller.signal.aborted) throw new Error('Aborted');
      controller.signal.addEventListener('abort', cancel, { once: true });
      try {
        const body = options.body;
        return await nativeFetch(
          async (headers) => {
            const response = await transport.send(id, url, headers, body, timeoutMs);
            if ('timedOut' in response) {
              timedOut = true;
              throw new Error('Grant transport timeout');
            }
            return response;
          },
          options,
          controller.signal,
        );
      } finally {
        controller.signal.removeEventListener('abort', cancel);
      }
    }
    const nativeHttp = nativeHttpFor(options);
    if (nativeHttp)
      return await nativeFetch(
        (headers) =>
          nativeHttp(
            options.method?.toUpperCase() ?? 'PATCH',
            url,
            JSON.stringify(headers),
            typeof options.body === 'string' ? options.body : null,
            timeoutMs,
          ),
        options,
        controller.signal,
      );
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (timedOut || controller.signal.aborted) {
      throw new NoResponseError('网络请求超时，请检查连接后重试', timedOut);
    }
    throw new NoResponseError(error instanceof Error ? error.message : String(error));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}

type AnyEndpointContract = EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>;

/** All non-2xx responses are structured and thrown: the consumption point acts according to the contract (ApiError.action). Session failures and network issues follow completely different recovery paths. */
async function apiErrorFrom(response: Response, business: boolean): Promise<ApiError> {
  // The status code-related messages should only be displayed in the Devlog and exception logs. The text for each message is determined based on the corresponding code. If the code is empty, a default message will be used as a fallback option.
  let message = `request failed with HTTP ${response.status}`;
  let code: string | null = null;
  try {
    const body = (await response.json()) as ErrorPayload;
    if (body.message) message = body.message;
    if (body.code) code = body.code;
  } catch {
    // Non-JSON error pages retain the status code to avoid parsing errors masking the real cause.
  }
  // A proxy can omit or mislabel the error code. Only HTTP 401 is a session refusal.
  if (response.status === 401) code = API_ERROR_CODES.unauthorized;
  else if (code === API_ERROR_CODES.unauthorized) code = null;
  if (business && response.status === 403 && code === API_ERROR_CODES.clientUnsupported) {
    pendingBusinessRejections++;
    void mobilePolicy
      .businessRejected()
      .catch(() => null)
      .finally(() => {
        pendingBusinessRejections--;
      });
  }
  return new ApiError(message, response.status, code);
}

/**
 * Self-check by contract package's request schema before sending: Non-compliant requests are not sent at all.
 * Throw `report_defect` (this is a client-side defect, not an input that the user can fix), and only record endpoint and field paths in the local Devlog.
 */
function assertRequestShape(
  contract: AnyEndpointContract,
  body: unknown,
  query: Readonly<Record<string, string | number | boolean | undefined>> | undefined,
  params?: Readonly<Record<string, string>>,
): void {
  const parsed = contract.request.safeParse({
    ...(body === undefined ? {} : { body }),
    ...(query === undefined ? {} : { query }),
    ...(params === undefined ? {} : { params }),
  });
  if (parsed.success) return;
  const endpoint = `${contract.meta.method} ${contract.meta.path}`;
  const issues = parsed.error.issues.map((issue) =>
    issue.path.length > 0 ? issue.path.join('.') : '<root>',
  );
  devlog('error', 'api.request.contract_violation', { endpoint, issues });
  // This message never appears on the screen: `invalid_request` has its own three-language version, and the consumption point retrieves the copy by code.
  // Written in ASCII format to ensure that the "Chinese characters in the src must be translated into readable interface text" without exception.
  throw new ApiError(`request violates contract: ${endpoint}`, 0, 'invalid_request');
}

/**
 * The request headers and request body are derived from the credential carrier via contract metadata (`toRequestInit`). The wire path only comes from `*_ENDPOINT`.
 * The request body is verified against the contract request schema before sending. Calls that violate the contract will throw an error locally, without waiting for the server response, resulting in a 400 error.
 */
async function request<C extends AnyEndpointContract>(
  contract: C,
  options: {
    token?: string;
    body?: unknown;
    emailOtpPurpose?: EmailOtpPurpose;
    segmentedSpeech?: boolean;
    timeoutMs?: number;
    isolateGrant?: boolean;
    signal?: AbortSignal;
    params?: Readonly<Record<string, string>>;
    query?: Readonly<Record<string, string | number | boolean | undefined>>;
  } = {},
): Promise<z.infer<C['response']>> {
  assertRequestShape(contract, options.body, options.query, options.params);
  const endpoint = contract.meta;
  if (
    endpoint.key !== GET_CLIENT_POLICY_CONTRACT.meta.key &&
    (pendingBusinessRejections > 0 ||
      mobilePolicy.snapshot().blocked ||
      mobileRuntime.keyboardVersionRejection?.())
  ) {
    throw new ApiError('mobile.update.blocked_body', 403, API_ERROR_CODES.clientUnsupported, false);
  }
  const init = toRequestInit(endpoint, {
    ...(options.token ? { token: options.token } : {}),
    ...(options.body === undefined ? {} : { body: options.body }),
    ...(options.query === undefined ? {} : { query: options.query }),
    ...(options.params === undefined ? {} : { params: options.params }),
    headers: {
      accept: endpoint.key === getAvatarContract.meta.key ? 'image/*' : 'application/json',
      [DF_CLIENT_HEADER]: CLIENT_HEADER_VALUE,
      [DF_CLIENT_CAPABILITIES_HEADER]: QUOTA_BACKUP_CAPABILITY,
      ...(endpoint.key === createEmailOtpChallengeContract.meta.key && options.emailOtpPurpose
        ? { [EMAIL_OTP_PURPOSE_HEADER]: options.emailOtpPurpose }
        : {}),
      ...(options.segmentedSpeech ? { [SPEECH_RUN_FLOW_HEADER]: 'segmented' } : {}),
    },
  });
  const response = await fetchWithTimeout(
    `${API_BASE_URL}${externalApiPath(init.path)}`,
    {
      signal: options.signal,
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    },
    options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
    options.isolateGrant,
  );
  if (!response.ok) {
    const confirmed =
      options.token &&
      response.status === 401 &&
      response.headers.get('X-Pressay-Account-Deleted') === '1';
    const error = confirmed
      ? new AccountDeletedError()
      : await apiErrorFrom(response, endpoint.key !== GET_CLIENT_POLICY_CONTRACT.meta.key);
    // A retried DELETE awaits cleanup through the same path as the original 204.
    if (!confirmed || endpoint.key !== deleteMeContract.meta.key)
      reportSessionRejection(error, options.token);
    throw error;
  }
  const body: unknown =
    response.status === 204
      ? null
      : endpoint.key === getAvatarContract.meta.key
        ? new Uint8Array(await response.arrayBuffer())
        : await response.json();
  const parsed = contract.response.safeParse(body);
  if (!parsed.success) throw new Error('服务返回了无法识别的数据');
  return parsed.data as z.infer<C['response']>;
}

/** Public Version Policy Endpoint: GET /api/client-policy. Identifies clients only through version self-hashes, without the need for credentials. */
export async function getClientPolicy(): Promise<GetClientPolicyResponse> {
  return request(GET_CLIENT_POLICY_CONTRACT);
}

/** The wireless data license only requires confirmation that the request receives a response; HEAD does not read or apply policies, nor does it consume a reminder interval. */
export async function probeNetworkAccess(): Promise<void> {
  await fetchWithTimeout(
    `${API_BASE_URL}${externalApiPath(GET_CLIENT_POLICY_CONTRACT.meta.path)}`,
    {
      method: 'HEAD',
      headers: { [DF_CLIENT_HEADER]: CLIENT_HEADER_VALUE },
    },
    DEFAULT_REQUEST_TIMEOUT_MS,
  );
}

export async function requestEmailOtp(
  email: string,
  locale: DisplayLocale,
  purpose: EmailOtpPurpose,
) {
  return request(createEmailOtpChallengeContract, {
    body: { email, locale },
    emailOtpPurpose: purpose,
  });
}

export async function signInWithEmail(
  challengeToken: string,
  emailOtpCode: string,
  legalAcceptance: LegalAcceptance,
) {
  return request(createAuthSessionContract, {
    body: { grantType: 'email_otp', challengeToken, emailOtpCode, legalAcceptance },
  });
}

/** The website handover document, along with this verifier exchange Bearer session; the document can only be exchanged once. */
export async function exchangeHandoffTicket(ticket: string, codeVerifier: string) {
  return request(createAuthSessionContract, {
    body: { grantType: 'handoff_ticket', ticket, codeVerifier },
  });
}

/** Logging out when the session has expired is already implemented on the server side, and does not count as a failure. */
async function ignoreUnauthorized(run: Promise<null>): Promise<void> {
  try {
    await run;
  } catch (error) {
    if (error instanceof ApiError && error.action === 'reauth') return;
    throw error;
  }
}

export async function deleteSession(accessToken: string): Promise<void> {
  await ignoreUnauthorized(
    request(deleteAuthSessionContract, { token: accessToken }).catch((error: unknown) => {
      if (error instanceof ApiError) throw error;
      throw new Error('退出登录失败');
    }),
  );
}

/** Account dictionary merge copy: `sinceRevision` is the account serial number obtained from the last pull, 0 indicates full data. */
export async function listDictionaryEntries(
  accessToken: string,
  sinceRevision: number,
): Promise<ListDictionaryEntriesResponse> {
  return request(listDictionaryEntriesContract, { token: accessToken, query: { sinceRevision } });
}

export async function mergeDictionaryEntries(
  accessToken: string,
  entries: readonly DictionaryEntry[],
): Promise<MergeDictionaryEntriesResponse> {
  // Revision is allocated by the server side and does not go into the request body; the same implementation is separated using a contract package, and neither end writes the same code.
  return request(mergeDictionaryEntriesContract, {
    token: accessToken,
    body: { entries: entries.map(toDictionaryPushEntry) },
  });
}

export async function getAvatar(token: string) {
  return avatarDataUri(await request(getAvatarContract, { token }));
}

export async function getMe(accessToken: string): Promise<GetMeResponse> {
  return request(getMeContract, { token: accessToken });
}

export function getBillingAccount(token: string, timeoutMs?: number) {
  return request(getBillingAccountContract, { token, timeoutMs });
}
export function getStorePurchaseContext(
  token: string,
  store: 'apple' | 'google_play',
  timeoutMs?: number,
) {
  return request(createBillingStoreContextContract, { token, body: { store }, timeoutMs });
}
export function prepareStorePurchase(token: string, body: BillingStorePurchaseRequest) {
  return request(createBillingStorePurchaseContract, { token, body });
}
export function getStorePurchase(token: string, orderId: string, timeoutMs?: number) {
  return request(getBillingStorePurchaseContract, { token, params: { orderId }, timeoutMs });
}
export function recordStorePurchaseOutcome(
  token: string,
  orderId: string,
  outcome: 'started' | 'cancelled' | 'pending' | 'unknown' | 'resume',
  attemptId?: string,
) {
  return request(createBillingStorePurchaseOutcomeContract, {
    token,
    params: { orderId },
    body: { outcome, ...(attemptId ? { attemptId } : {}) },
  });
}
export function reconcileStorePurchases(token: string, timeoutMs?: number) {
  return request(reconcileBillingStorePurchasesContract, { token, timeoutMs });
}

/**
 * Account preferences are all managed through this entry: fields of any subset.
 * The response represents a complete representation of the preferred resources, which the caller receives as is in the account.json file.
 */
export async function updatePreferences(
  accessToken: string,
  patch: UpdateMyPreferencesBody,
): Promise<MyPreferences> {
  return request(updateMyPreferencesContract, {
    token: accessToken,
    body: patch,
  });
}

/**
 * A retried deletion may receive the explicit account-deleted receipt instead of the original 204.
 * An ordinary 401 is never confirmation and leaves local data recoverable.
 * When the error code (OTPInvalid) or challenge expiration occurs, the server does not delete any data and simply throws it, requiring the caller to take action according to the contract.
 */
export function deletionAuth(token: string, body: DeletionAuthBody): Promise<DeletionAuthResponse> {
  return request(deletionAuthContract, { token, body });
}
export async function deleteAccount(
  accessToken: string,
  challengeToken: string,
  emailOtpCode?: string,
): Promise<void> {
  await request(deleteMeContract, {
    token: accessToken,
    body: emailOtpCode === undefined ? { proof: challengeToken } : { challengeToken, emailOtpCode },
  }).catch((error: unknown) => {
    if (error instanceof AccountDeletedError) return;
    if (error instanceof ApiError) throw error;
    throw new Error('账户删除失败，请稍后重试');
  });
}

/** The actual adapter for the mobile App (RN path) is the vendor; it is stated that the candidate on the server side can only be reduced in size. */
export const MOBILE_SUPPORTED_PROVIDER_IDS = ['soniox', 'bailian'] as const;

export function prepareVoiceGrant(token: string, preferredProviderId: string) {
  return request(prepareSpeechGrantContract, {
    token,
    body: { preferredProviderId, supportedProviderIds: MOBILE_SUPPORTED_PROVIDER_IDS },
    timeoutMs: 3000,
  });
}

/** Idempotent keys with the same preheating; reuse it after timeout and cooling retries, and invalidate it upon success. */
let pendingVoiceRunRequestId: string | null = null;
/**
 * Idempotent key for the same quota continuation: Fixed by the source ticket, reused for retries after response loss (including provider switching).
 * Hit the server playback instead of encountering the message "Continuation ticket used".
 */
let continuationRequest: { readonly from: string; readonly requestId: string } | null = null;

/** Owner binding changes are invalid: The idempotency key used during the preheating of the previous account must not be carried over to the next generation. */
export function resetPendingVoiceRunRequestId(): void {
  pendingVoiceRunRequestId = null;
  continuationRequest = null;
}

function makeVoiceRunRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

export async function createVoiceRun(
  accessToken: string,
  avoidProvider?: SpeechProvider,
  prewarm = false,
  continuationTicket?: string,
  segmentedSpeech = false,
  initialFallback = false,
  preferredProviderId?: string,
) {
  // avoidProvider has changed the candidate set, which is another warm-up. The previous ticket cannot be recalled.
  if (continuationTicket && continuationRequest?.from !== continuationTicket) {
    continuationRequest = { from: continuationTicket, requestId: makeVoiceRunRequestId() };
  }
  const requestId = continuationTicket
    ? continuationRequest!.requestId
    : avoidProvider
      ? makeVoiceRunRequestId()
      : (pendingVoiceRunRequestId ??= makeVoiceRunRequestId());
  const body = {
    requestId,
    ...(preferredProviderId ? { preferredProviderId } : {}),
    ...(prewarm ? { warmHolder: 'app' as const } : {}),
    ...(continuationTicket ? { continuationTicket } : {}),
    ...(avoidProvider
      ? initialFallback
        ? { fallbackFromProviderId: avoidProvider }
        : { avoidProviderId: avoidProvider }
      : {}),
    // The support set includes the handshake authentication capabilities required by the adapter.
    supportedProviderIds: MOBILE_SUPPORTED_PROVIDER_IDS,
  };
  const requestSpeechRun = (attempt: number, timeoutMs: number, signal: AbortSignal) =>
    request(createSpeechRunContract, {
      token: accessToken,
      segmentedSpeech,
      isolateGrant: attempt > 0,
      body,
      timeoutMs,
      signal,
    });
  // Hedge the ticket: every attempt carries the same requestId, so the server merges concurrent duplicates (or
  // replays the issued ticket) and never mints a second credential. Only "no answer" lets another attempt win; any
  // HTTP answer (ApiError) or a usable ticket settles the hedge and aborts the attempts still in flight.
  type Attempt =
    | { readonly ok: true; readonly value: Awaited<ReturnType<typeof requestSpeechRun>> }
    | { readonly ok: false; readonly error: unknown };
  let stats: TicketHedgeStats | undefined;
  const outcome = await hedgeTicketRequest<Attempt>(
    (attempt, timeoutMs, signal) =>
      requestSpeechRun(attempt, timeoutMs, signal).then(
        (value): Attempt => ({ ok: true, value }),
        (error: unknown): Attempt => ({ ok: false, error }),
      ),
    {
      classify: (attempt) =>
        attempt.ok || !(attempt.error instanceof NoResponseError) ? 'settle' : 'transport',
      onSettled: (settled) => {
        stats = settled;
      },
    },
  );
  if (stats) recordTicketStats(outcome.ok ? outcome.value : outcome.error, stats);
  if (!outcome.ok) throw outcome.error;
  if (!avoidProvider) pendingVoiceRunRequestId = null;
  return outcome.value;
}

/**
 * Command Mode: The host app initiates for the iOS keyboard. The command is for stable transcription, and the material is a frozen selection.
 * Full response for one request; if failed, an HTTP error will be returned, and no partial output will be provided.
 */
export async function executeCommand(
  accessToken: string,
  body: CommandRequestBody,
  signal?: AbortSignal,
): Promise<CommandResult> {
  return request(commandContract, {
    token: accessToken,
    body,
    signal,
    timeoutMs: COMMAND_TIMEOUT_MS,
  });
}

/** provider Catalog: Rereads every time it is opened; retains the automatic setting if it fails. */
export async function getSpeechProviders(accessToken: string): Promise<GetSpeechProvidersResponse> {
  return request(getSpeechProvidersContract, { token: accessToken });
}

/**
 * Product Event Reporting: Contains only a limited enumeration of values, no text, audio, or host identity information.
 * The server-side execution fact is not a ClientEvent and is not within `CreateClientEventBody.name`.
 */
export async function reportClientEvent(
  accessToken: string,
  body: CreateClientEventBody,
): Promise<void> {
  await request(createClientEventContract, { token: accessToken, body });
}

export function toWebSocketUrl(path: string, ticket: string): string {
  return makeWebSocketUrl(API_BASE_URL, path, ticket);
}

export function grantSpeechFile(token: string, body: GrantSpeechFileBody, signal?: AbortSignal) {
  return request(grantSpeechFileContract, {
    token,
    body,
    signal,
    // Only one caller can receive the file credential. Isolate it without duplicating the POST.
    isolateGrant: true,
    timeoutMs: SPEECH_FALLBACK.fileGrantTimeoutMs,
  });
}
export function completeSpeechFile(token: string, body: CompleteSpeechFileBody) {
  return request(completeSpeechFileContract, { token, body, timeoutMs: 10_000 });
}
export function createFileVoiceRun(
  token: string,
  requestId: string,
  fileTaskId: string,
  fileTranscript: string,
  fileConfig?: SpeechRunConfig,
  signal?: AbortSignal,
) {
  return request(createSpeechRunContract, {
    token,
    ...(signal ? { signal } : {}),
    body: { requestId, fileTaskId, fileTranscript, ...(fileConfig ? { fileConfig } : {}) },
    timeoutMs: SPEECH_FLOW_TICKET_TIMEOUT_MS + (fileConfig ? SPEECH_FLOW_REFINE_TIMEOUT_MS : 0),
  });
}

/**
 * Historical Record Feedback: Submit text and accompanying content first; provide a one-time upload link when attaching a recording.
 * The same `feedbackId` retries only affect one line at a time. The upload address will be reissued before confirmation. The request body is user-generated content and is not logged.
 */
export function createFeedback(token: string, body: CreateFeedbackBody, signal?: AbortSignal) {
  return request(createFeedbackContract, { token, body, signal });
}
/** After the recording is directly transferred to private storage, confirm with the server; the server verifies that the object exists and that the number of bytes matches the declaration. */
export function confirmFeedbackAudio(token: string, feedbackId: string, signal?: AbortSignal) {
  return request(confirmFeedbackAudioContract, { token, params: { feedbackId }, signal });
}
