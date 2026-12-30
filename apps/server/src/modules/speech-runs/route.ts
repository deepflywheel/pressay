import { FileResponseTransport } from './file-response-transport.js';
import { accountPrivateKey } from '../../data-access/context-key.repository.js';
import { createHash, randomUUID } from 'node:crypto';

import {
  CREATE_SPEECH_RUN_ENDPOINT,
  CREATE_SPEECH_RUN_REQUEST_SCHEMA,
  prepareSpeechGrantContract,
  SPEECH_RUN_DEV_CONFIG_HEADER,
  SPEECH_RUN_FLOW_HEADER,
  SPEECH_FLOW_CLOSE_CODE,
  SPEECH_FLOW_PROVIDER_SESSION_MAX_MS,
  SPEECH_PROVIDER_SCHEMA,
  SPEECH_FLOW_REFINE_TIMEOUT_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  SPEECH_RUN_CHANNEL_ROUTE,
  speechRunChannelPath,
  type CreateSpeechRunResponse,
  type SpeechProvider,
  type SpeechFileTask,
  type SpeechFlowServerMessage,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

type CreateSpeechRunRequest = z.infer<typeof CREATE_SPEECH_RUN_REQUEST_SCHEMA>['body'];
import {
  createChildTraceContext,
  parseTraceparent,
  type DevlogTraceContext,
} from '@deepflywheel/devlog';

import type { RawData, WebSocket } from 'ws';

import { issuePressaySpeechGrant } from '../../integrations/asr/client-grant.js';
import { hashToken, sessionRepository } from '../../data-access/session.repository.js';
import { userRepository } from '../../data-access/user.repository.js';
import {
  SpeechTicketAlreadyContinued,
  speechRunTicketLedger,
} from '../../data-access/speech-run-ticket.repository.js';
import { sweepSharedSpeechGrants } from '../../data-access/speech-grant-pool.repository.js';
import { findSupportedSpeechProvider } from '../speech/provider-directory.js';
import { resolveSpeechProviderCandidates } from '../speech/resolve.js';
import {
  assertOutboundMessage,
  failure,
  sendServiceResult,
  type ServiceResult,
} from '../../platform/http/service-result.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { getRequestTrace, logServerEvent } from '../../platform/logger.js';
import { parseBody } from '../../platform/http/validate.js';
import { openPayload, sealPayload } from '../../platform/sealed-payload.js';

import type { UserAccount } from '../../data-access/user.repository.js';
import { hasQuotaRemaining } from './quota.js';
import {
  currentUsagePeriod,
  usageRecordRepository,
} from '../../data-access/usage-record.repository.js';
import { quotaPolicyRepository } from '../../data-access/quota-policy.repository.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { createSpeechSessionRateLimiter } from './session-rate-limit.js';
import { PreparedSpeechGrants } from './prepared-grants.js';
import { replenishSharedGrants, sharedGrantConfig, takeSharedGrant } from './shared-grants.js';
import { isSpeechFlowDraining, SpeechFlowSession } from './speech-flow-session.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { supportsSpeechFiles, supportsQuotaBackup } from '../client-policy/identity.js';
import { speechFileService } from '../speech-files/service.js';
import type { FileSpeechInput } from './speech-flow-session.js';
import { getServerEnv } from '../../config/env.js';

const TICKET_TTL_MS = 10 * 60_000;
const TICKET_SWEEP_INTERVAL_MS = 60_000;
const TICKET_PURPOSE = 'speech-run-ticket';
type DirectProvider = SpeechProvider | SpeechFileTask['provider'];

/**
 * The plaintext content of the channel ticket. The ticket itself is its ciphertext (platform/sealed-payload.ts):
 * Any server instance can be unlocked; there is no need to return to the issuing instance for handshake, and releasing and restarting does not lose the preheated tickets.
 * Across instances, only "can be exchanged once" is available, and quotas are shared per account, with the responsibility for exchange records falling on the exchange record.
 *
 * Only include identifiers and basic fields, no account snapshots: Ticket redemption across release versions requires a stable structure and field-by-field verification.
 * The account is rechecked during the handshake; the ticket appears again in the request address of the access log, without including personal data such as email addresses.
 * During parsing, unknown fields are discarded: new fields in the new version are ignored, and missing fields are treated as invalid tickets.
 */

const TICKET_CLAIMS_SCHEMA = z.object({
  /** Server-sent run identity; settlement primary key, cannot be created by the client. */
  runId: z.string().min(1),
  userId: z.string().min(1),
  /**
   * Issuing a summary of the session token. Logout and invalidation of the session voids ongoing tasks:
   * Use this for verification during redemption to ensure the issued session is still valid. Only encapsulate the summary, not the token itself.
   */
  sessionTokenHash: z.string().min(1),
  provider: z.string().min(1),
  expiresAt: z.number(),
  traceContext: z
    .object({
      traceId: z.string(),
      spanId: z.string(),
      parentSpanId: z.string().nullable().optional(),
      tracestate: z.string().optional(),
      traceFlags: z.number().optional(),
    })
    .nullable()
    .transform((trace): DevlogTraceContext | null =>
      trace === null
        ? null
        : (Object.fromEntries(
            Object.entries(trace).filter(([, value]) => value !== undefined),
          ) as DevlogTraceContext),
    ),
  /** Task identity for file recovery tickets; full text not included in tickets, stored encrypted with exchange records. */
  file: z.object({ taskId: z.string().min(1), durationMs: z.number() }).optional(),
  realtime: z
    .object({
      periodStart: z.string().datetime(),
      rootRunId: z.guid(),
      continuationUntil: z.number(),
      flow: z.literal('segmented').optional(),
    })
    .optional(),
});
type TicketClaims = z.infer<typeof TICKET_CLAIMS_SCHEMA>;

interface RunEntry extends TicketClaims {
  readonly user: UserAccount;
  readonly fileInput?: Omit<FileSpeechInput, 'canContinue'>;
}

/**
 * This instance has been issued and can still be replayed. It only serves for replay of the same requestId:
 * If the retry fails to find the instance in another instance, a new run will be issued, and the quota will be calculated accordingly (as decided before).
 */
interface IssuedRun {
  readonly ticket: string;
  readonly body: CreateSpeechRunResponse;
  readonly userId: string;
  readonly sessionTokenHash: string;
  readonly expiresAt: number;
}

/**
 * The maximum number of credentials that can be held by each account without incurring additional costs.
 *
 * Each token corresponds to a credential that has been issued to the provider and can be directly used by the client—that is, an action that has already taken place.
 * But Pressay side still doesn't have any cost-based settlement basis. The upper limit also blocks two things: how much can a single account create out of thin air.
 * Unmeasured costs, and how much the exchange records and frozen full text can be sustained. 8 is much higher than the actual client's warm-up concurrency (at most one or two at a time).
 *
 * What is billed are credentials, not tickets: Discarding tickets does not mean that credentials can no longer be billed. The provider does not enforce single-time billing.
 * The quota is valid until the credentials expire; otherwise, "exchanging one for another" will result in no upper limit on the number of credentials held simultaneously.
 * Number of issued exchange records across instances; number of issued records in transit only within this instance. Concurrent issuance across multiple instances may result in several copies being generated momentarily.
 */
const MAX_LIVE_CREDENTIALS_PER_USER = 8;

/**
 * A single account is being replaced with a new, preheated account, but there may still be a cost associated with the upper limit of credentials.
 *
 * Preheating no longer requires returning old tickets: The fact that a ticket has not been exchanged does not mean that the provider's credentials in it have not been used. Returning the ticket may result in the disposal of invalid credentials.
 * The cost is that the holder incurs an additional signature for each time a local ticket is lost; the old one cannot be revoked, and it remains a potential cost.
 * So set a separate upper limit, rather than allowing it to continue to occupy the top 8 and block normal oral communication.
 * Only reject preheating when exceeding the limit, and proceed with cold issuance as orally instructed.
 */
const MAX_SUPERSEDED_CREDENTIALS_PER_USER = 8;

/**
 * The number of real-time channels that can be exchanged per minute for a single account. A global limit of 120/min is set as a capacity limit, aimed at preventing one account from overwhelming the system.
 *
 * It also represents the upper bound on the issuance rate: the unexchanged capacity is constrained by the upper limit of 8. To continue issuing, it is necessary to exchange some of the capacity first.
 * And the exchange must pass through this bucket. Therefore, there is no need for a third "issuing rate" limit—that will always be blocked by these two.
 * A rule that cannot be tested.
 */
const SPEECH_SESSIONS_PER_MINUTE_PER_USER = 20;

/**
 * Idempotent Key → The run created in this instance.
 *
 * Client warm-up has a 10-second timeout; retries after 15 seconds: Without this layer of indexing, a timeout retry for one warm-up will occur.
 * Re-sign a provider grant. The key includes the account ID, and using the same ID across accounts does not constitute a hit.
 */
const issuedByIdempotencyKey = new Map<string, IssuedRun>();
const preparedGrants = new PreparedSpeechGrants();
const prepareGrantLimiter = createKeyedRateLimiter({ maxPerMinute: 20 });
/**
 * Document → Full text recovery of the document, only stored in the issuing instance, not saved to the database (transcription not included in the database).
 * When the connection falls to other instances, the full text cannot be obtained. A service unavailable error with retry allowed is reported. The client delivers the local original text.
 * File restoration itself is a long-tail path, and under multiple instances, this step is counted per instance as an accepted trade-off.
 */
const fileTextByTicket = new Map<
  string,
  {
    readonly text: string;
    readonly userId: string;
    readonly sessionTokenHash: string;
    readonly expiresAt: number;
  }
>();
/** Concurrent capacity guardian within tasks; entrance WAF separately limits WebSocket handshake rate. */
const speechSessionCreationLimiter = createSpeechSessionRateLimiter();
/**
 * Real-time channel budget for each account.
 *
 * The global limiter does not use bucketing, so if any one account reaches a rate of 120/min, all other users' requests will be rejected.
 * A path of mutual refusal to serve, where each account bucket is evaluated individually, and the global bucket degenerates to its true capacity limit.
 */
const speechSessionUserLimiter = createKeyedRateLimiter({
  maxPerMinute: SPEECH_SESSIONS_PER_MINUTE_PER_USER,
});
const exhaustedTicketLimiter = createKeyedRateLimiter({
  maxPerMinute: SPEECH_SESSIONS_PER_MINUTE_PER_USER,
});

interface HandshakeSocket {
  send(data: string, callback?: (error?: Error) => void): unknown;
  close(code?: number): unknown;
}

/** The waiting limit for the handshake final state write callback is consistent with the final state within the session. */
const HANDSHAKE_FLUSH_TIMEOUT_MS = 2_000;

/**
 * In the handshake phase, there is no session, and the downstream still follows the same contract type and outbound verification. Handwriting JSON is not allowed.
 * Do not close the connection before writing the final state to the network buffer ([speech.terminal-flushed-before-close] also applies to handshake rejection):
 * When send is called immediately after close through Nginx, close frame may be executed first, causing `unauthorized` to result in a silent disconnection.
 */
function rejectHandshake(socket: HandshakeSocket, message: SpeechFlowServerMessage): void {
  assertOutboundMessage(SPEECH_FLOW_SERVER_MESSAGE_SCHEMA, message, `ws ${message.type}`);
  let closed = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    socket.close(SPEECH_FLOW_CLOSE_CODE);
  };
  const timeout = setTimeout(close, HANDSHAKE_FLUSH_TIMEOUT_MS);
  try {
    socket.send(JSON.stringify(message), () => close());
  } catch (error) {
    logServerEvent('error', { eventName: 'voice.handshake.reject_send_failed', error });
    close();
  }
}

function rejectIfSpeechSessionRateLimited(socket: HandshakeSocket, userId: string): boolean {
  // First check individual accounts, then the overall budget: Conversely, if one account exceeds the overall budget, it will still reject all requests.
  const userLimit = speechSessionUserLimiter.consume(userId);
  const allowed = userLimit.allowed && speechSessionCreationLimiter.consume().allowed;
  if (allowed) return false;
  rejectUnavailable(socket);
  return true;
}

/**
 * Unlock the ticket without invalidating it: When limiting traffic, it's necessary to know who is being affected. The handshake for limiting traffic should not automatically terminate the user's warm-up.
 * If the ticket cannot be resolved (tampering, key rotation, old version processes), does not match the run, or has expired, it will be treated as an invalid ticket.
 */
function unsealTicket(ticket: string): TicketClaims | null {
  let opened: unknown;
  try {
    opened = openPayload<unknown>(TICKET_PURPOSE, ticket);
  } catch {
    return null;
  }
  const parsed = TICKET_CLAIMS_SCHEMA.safeParse(opened);
  return parsed.success ? parsed.data : null;
}

function openTicket(ticket: string, runId: string): TicketClaims | null {
  const claims = unsealTicket(ticket);
  return claims?.runId === runId && claims.expiresAt > Date.now() ? claims : null;
}

function forgetIssued(
  predicate: (issued: Pick<IssuedRun, 'userId' | 'sessionTokenHash' | 'expiresAt'>) => boolean,
): void {
  for (const [key, issued] of issuedByIdempotencyKey) {
    if (predicate(issued)) issuedByIdempotencyKey.delete(key);
  }
  for (const [ticket, file] of fileTextByTicket) {
    if (predicate(file)) fileTextByTicket.delete(ticket);
  }
}

/**
 * Called when logging out and revoking a session: This instance does not replay or restore the run issued for that session.
 * Tickets do not need to be invalidated individually: verification of the issued session is performed during redemption ([speech.logout-invalidates-tickets]).
 * Revocation means all are invalid. Only the memory is modified, and logging in does not fail due to this step.
 */
export function invalidateSpeechRunTicketsForSession(sessionToken: string): void {
  const sessionTokenHash = hashToken(sessionToken);
  forgetIssued((issued) => issued.sessionTokenHash === sessionTokenHash);
  preparedGrants.forget((_userId, session) => session === sessionTokenHash);
}

/** Called when the account is deleted; exchange records are deleted in line with the account, and session lines are also deleted in line. The exchange side performs a survival check as a backup. */
export function invalidateSpeechRunTicketsForUser(userId: string): void {
  forgetIssued((issued) => issued.userId === userId);
  preparedGrants.forget((id) => id === userId);
}

/**
 * Replay the same warm-up run that was created previously; tickets that have been exchanged or expired are no longer considered the same warm-up.
 * The exchange may occur in other instances, so whether it has been exchanged is determined by the exchange record.
 */
async function replayIssuedRun(key: string): Promise<CreateSpeechRunResponse | null> {
  const issued = issuedByIdempotencyKey.get(key);
  if (!issued) return null;
  if (
    issued.expiresAt <= Date.now() ||
    !(await speechRunTicketLedger().isRedeemable(issued.ticket))
  ) {
    issuedByIdempotencyKey.delete(key);
    return null;
  }
  return issued.body;
}

export function startTicketSweeper(): NodeJS.Timeout {
  const timer = setInterval(() => {
    const now = Date.now();
    forgetIssued((issued) => issued.expiresAt <= now);
    preparedGrants.forget((_userId, _session, expiresAt) => expiresAt <= now);
    void speechRunTicketLedger()
      .sweep()
      .catch((error: unknown) => {
        logServerEvent('error', { eventName: 'voice.ticket.sweep_failed', error });
      });
    void sweepSharedSpeechGrants().catch(() => {
      logServerEvent('warn', { eventName: 'voice.grant.pool_sweep_failed' });
    });
  }, TICKET_SWEEP_INTERVAL_MS);
  timer.unref();
  return timer;
}

/** Each app only has one cleaner; Fastify releases it synchronously when it is disabled, and no handles are leaked during testing or hot restarts. */
export function installTicketSweeper(app: FastifyInstance): void {
  const timer = startTicketSweeper();
  let refilling: Promise<void> | null = null;
  const refill = () => {
    if (refilling || isSpeechFlowDraining()) return;
    refilling = replenishSharedGrants((provider, clientReference) =>
      issuePressaySpeechGrant({ candidates: [provider], clientReference, issuance: 'reserved' }),
    )
      .catch(() => {
        logServerEvent('warn', { eventName: 'voice.grant.pool_refresh_failed' });
      })
      .finally(() => {
        refilling = null;
      });
  };
  const poolTimer =
    sharedGrantConfig('soniox') || sharedGrantConfig('bailian') ? setInterval(refill, 5_000) : null;
  if (poolTimer) {
    poolTimer.unref();
    app.addHook('onReady', async () => {
      refill();
    });
  }
  app.addHook('onClose', async () => {
    clearInterval(timer);
    if (poolTimer) clearInterval(poolTimer);
    await refilling;
  });
}

/**
 * Clear the internal state of the running process. Only used for calls at boundaries; the redemption records are cleared by the substitute of the case itself.
 *
 * Both idempotent indexing and throttling windows are module-level features—this is correct in production (they should inherently survive across requests).
 * However, between different test cases, whether "the same requestId is replayed or newly created" and "how many times it has been rejected due to throttling" depend on
 * Who runs first? Actual testing shows that asynchronous execution of this module's idempotent cases can lead to red status.
 */
export function __resetSpeechRunStateForTests(): void {
  issuedByIdempotencyKey.clear();
  preparedGrants.forget(() => true);
  prepareGrantLimiter.reset();
  fileTextByTicket.clear();
  inflightByIdempotencyKey.clear();
  inflightByWarmHolder.clear();
  pendingCredentialsByUser.clear();
  speechSessionCreationLimiter.reset();
  speechSessionUserLimiter.reset();
  exhaustedTicketLimiter.reset();
}

export function registerSpeechRunRoutes(app: FastifyInstance): void {
  const prepareEndpoint = prepareSpeechGrantContract.meta;
  app.post(prepareEndpoint.path, routeOptions(prepareEndpoint), async (request, reply) => {
    const parsed = parseBody(prepareSpeechGrantContract.request, request.body);
    if (!parsed.ok) return sendServiceResult(reply, parsed);
    const user = request.authUser!;
    const limit = prepareGrantLimiter.consume(user.id);
    if (!limit.allowed) {
      return sendServiceResult(
        reply,
        failure('rate_limited', '语音令牌请求过于频繁，请稍后再试', {
          retryAfterSeconds: limit.retryAfterSeconds,
        }),
      );
    }
    let expiresAt: string | null = null;
    if (supportsQuotaBackup(request) && speechFileService.capabilities().enabled) {
      try {
        const now = new Date();
        const { source } = await quotaPolicyRepository.effectivePolicy(user.id, user.plan, now);
        const quota = await usageRecordRepository.quotaForVoice(user.id, source, now);
        if (quota.noticeLevel !== 'exhausted') {
          const [provider] = await resolveSpeechProviderCandidates({
            preferredProvider: parsed.body.preferredProviderId ?? user.preferences.speechProvider,
            legacyRouting: !parsed.body.preferredProviderId,
            supportedProviderIds: parsed.body.supportedProviderIds,
          });
          const directProvider = SPEECH_PROVIDER_SCHEMA.safeParse(provider);
          if (directProvider.success && !sharedGrantConfig(directProvider.data)) {
            expiresAt = await preparedGrants.prepare(
              user.id,
              hashToken(request.authToken!),
              directProvider.data,
              async () => {
                const runId = randomUUID();
                const grant = await issuePressaySpeechGrant({
                  candidates: [directProvider.data],
                  clientReference: createHash('sha256').update(`${user.id}:${runId}`).digest('hex'),
                });
                return { runId, grant };
              },
            );
          }
        }
      } catch (error) {
        logServerEvent('warn', { eventName: 'voice.grant.prepare_failed', error });
      }
    }
    return sendServiceResult(reply, { ok: true, body: { expiresAt } });
  });

  app.post(
    CREATE_SPEECH_RUN_ENDPOINT.path,
    routeOptions(CREATE_SPEECH_RUN_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(CREATE_SPEECH_RUN_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const user = request.authUser!;
      if (parsed.body.fileTaskId && !supportsSpeechFiles(request)) {
        return sendServiceResult(reply, failure('forbidden', '当前客户端不支持文件恢复'));
      }
      const quotaBackupEnabled =
        supportsQuotaBackup(request) && speechFileService.capabilities().enabled;
      const env = getServerEnv();
      if (
        env.NODE_ENV === 'development' &&
        !parsed.body.fileTaskId &&
        !quotaBackupEnabled &&
        env.asrSlots.length === 0
      ) {
        reply.header(SPEECH_RUN_DEV_CONFIG_HEADER, 'missing-asr');
        return sendServiceResult(
          reply,
          failure('upstream_unavailable', '本地实时听写未配置，请设置 PRESSAY_ASR_1_API_KEY'),
        );
      }
      // This path never returns a redeemable ticket or caches a transcript for replay.
      // A duplicate is rejected by the shared ledger, even on another instance.
      if (parsed.body.fileConfig) {
        const body = parsed.body;
        const trace = getRequestTrace(request);
        const key = JSON.stringify(['inline-file', user.id, body.fileTaskId, body.requestId]);
        const created = await createRun(
          user,
          request.authToken!,
          body,
          key,
          trace,
          quotaBackupEnabled,
          false,
        );
        if (!created.ok) return sendServiceResult(reply, created);
        const issued = created.body;
        const transport = new FileResponseTransport();
        const abort = () => transport.close();
        reply.raw.once('close', abort);
        try {
          const entry = await admitHandshake(transport, issued.ticket, issued.runId);
          if (!entry?.fileInput)
            return sendServiceResult(
              reply,
              failure(
                transport.reason === 'unauthorized' ? 'unauthorized' : 'upstream_unavailable',
                'File admission failed',
              ),
            );
          const privateKey = await accountPrivateKey(entry.user.id).catch(() => null);
          if (reply.raw.destroyed || transport.closed) return;
          new SpeechFlowSession(
            transport,
            entry.runId,
            entry.user,
            entry.provider as DirectProvider,
            entry.traceContext,
            { ...entry.fileInput, canContinue: () => isIssuingSessionAlive(entry) },
            undefined,
            privateKey,
          );
          const result = await transport.refine(parsed.body.fileConfig);
          if (!result)
            return sendServiceResult(
              reply,
              failure(
                transport.reason === 'unauthorized' ? 'unauthorized' : 'upstream_unavailable',
                'File refinement unavailable',
              ),
            );
          return sendServiceResult(reply, { ok: true, body: { ...issued, fileResult: result } });
        } finally {
          reply.raw.off('close', abort);
          transport.close();
          fileTextByTicket.delete(issued.ticket);
        }
      }
      const warmKey = parsed.body.warmHolder
        ? JSON.stringify([
            user.id,
            request.authToken,
            parsed.body.warmHolder,
            parsed.body.preferredProviderId ?? user.preferences.speechProvider,
            [...(parsed.body.supportedProviderIds ?? [])].sort(),
            parsed.body.avoidProviderId ?? null,
          ])
        : null;
      // The old call maintains idempotence within the account; idle warm-up must also isolate the issuance of sessions and holders.
      const idempotencyKey = parsed.body.fileTaskId
        ? JSON.stringify([
            user.id,
            request.authToken,
            'file',
            parsed.body.fileTaskId,
            parsed.body.requestId,
            createHash('sha256').update(parsed.body.fileTranscript!).digest('hex'),
          ])
        : parsed.body.warmHolder
          ? JSON.stringify([
              user.id,
              request.authToken,
              parsed.body.warmHolder,
              parsed.body.requestId,
            ])
          : // The quota continues to deduplicate based on the source ticket, not based on requestId: A ticket can only be continued once. If the response is lost, the client will be disconnected.
            // Regardless of whether the requestId is changed, the retry will retrieve the same ticket, instead of being interrupted by the message "Continued ticket used" and cutting off the oral narration.
            quotaBackupEnabled && parsed.body.continuationTicket
            ? JSON.stringify([
                user.id,
                request.authToken,
                'realtime-continuation',
                createHash('sha256').update(parsed.body.continuationTicket).digest('hex'),
              ])
            : quotaBackupEnabled
              ? JSON.stringify([
                  user.id,
                  request.authToken,
                  'realtime-quota',
                  parsed.body.requestId,
                ])
              : `${user.id}:${parsed.body.requestId}`;
      // Replay before quota and strategy determination: This capability has already been issued this time, and retrying should not be rejudged.
      let replay: CreateSpeechRunResponse | null;
      try {
        replay = await replayIssuedRun(idempotencyKey);
      } catch (error) {
        logServerEvent('error', { eventName: 'voice.grant.failed', error });
        return sendServiceResult(
          reply,
          failure('upstream_unavailable', '语音服务暂时不可用，请重试'),
        );
      }
      if (replay) return sendServiceResult(reply, { ok: true, body: replay });
      // In-transit merging: Concurrent requests with the same requestId share the same issuance, and provider credentials are issued only once.
      // During the await period for the above retrieval records, another request with the same ID may have already been issued: return it directly.
      const inflight = inflightByIdempotencyKey.get(idempotencyKey);
      if (inflight) return sendServiceResult(reply, await inflight);
      const justIssued = issuedByIdempotencyKey.get(idempotencyKey);
      if (justIssued) return sendServiceResult(reply, { ok: true, body: justIssued.body });
      const warming = warmKey ? inflightByWarmHolder.get(warmKey) : undefined;
      if (warming) return sendServiceResult(reply, await warming);
      const segmented = request.headers[SPEECH_RUN_FLOW_HEADER] === 'segmented';
      const creation = createRun(
        user,
        request.authToken!,
        parsed.body,
        idempotencyKey,
        getRequestTrace(request),
        quotaBackupEnabled,
        segmented,
      );
      if (warmKey) inflightByWarmHolder.set(warmKey, creation);
      inflightByIdempotencyKey.set(idempotencyKey, creation);
      try {
        return sendServiceResult(reply, await creation);
      } finally {
        inflightByIdempotencyKey.delete(idempotencyKey);
        if (warmKey) inflightByWarmHolder.delete(warmKey);
      }
    },
  );
}

const inflightByIdempotencyKey = new Map<string, Promise<ServiceResult<CreateSpeechRunResponse>>>();
const inflightByWarmHolder = new Map<string, Promise<ServiceResult<CreateSpeechRunResponse>>>();
// Providers also occupy resources during the await period, to prevent concurrent access by different holders from exceeding the account limit.
const pendingCredentialsByUser = new Map<string, number>();

async function createRun(
  user: UserAccount,
  sessionToken: string,
  body: CreateSpeechRunRequest,
  idempotencyKey: string,
  traceContext: ReturnType<typeof getRequestTrace>,
  quotaBackupEnabled: boolean,
  segmented: boolean,
): Promise<ServiceResult<CreateSpeechRunResponse>> {
  let reserved = false;
  let runId: string = randomUUID();
  const sessionTokenHash = hashToken(sessionToken);
  const ledger = speechRunTicketLedger();
  /** First, occupy the existing in-transit quotas, then read the number of already issued ones. During database reading, concurrent requests from the same account can also be seen and compared with each other. */
  const reserve = async (): Promise<boolean> => {
    pendingCredentialsByUser.set(user.id, (pendingCredentialsByUser.get(user.id) ?? 0) + 1);
    reserved = true;
    const live = (await ledger.countLive(user.id)) + (pendingCredentialsByUser.get(user.id) ?? 0);
    if (live <= MAX_LIVE_CREDENTIALS_PER_USER) return true;
    logServerEvent('warn', {
      eventName: 'voice.grant.live_credential_limit',
      attrs: { live: live - 1 },
    });
    return false;
  };
  const issue = async (
    claims: TicketClaims,
    credentialSingleUse: boolean,
    warmSlot: string | null,
    providerGrant: CreateSpeechRunResponse['providerGrant'],
    fileText?: string,
  ): Promise<ServiceResult<CreateSpeechRunResponse>> => {
    const ticket = sealPayload(TICKET_PURPOSE, claims);
    await ledger.record({
      ticket,
      userId: user.id,
      expiresAt: claims.expiresAt,
      credentialSingleUse,
      ...(warmSlot ? { warmSlot } : {}),
      ...(body.fileConfig
        ? { continuationFrom: idempotencyKey, retainUntil: claims.expiresAt }
        : {}),
      ...(body.continuationTicket ? { continuationFrom: body.continuationTicket } : {}),
      ...(claims.realtime ? { retainUntil: claims.realtime.continuationUntil } : {}),
    });
    if (fileText !== undefined) {
      fileTextByTicket.set(ticket, {
        text: fileText,
        userId: user.id,
        sessionTokenHash,
        expiresAt: claims.expiresAt,
      });
    }
    const issued: CreateSpeechRunResponse = {
      runId,
      ticket,
      expiresAt: new Date(claims.expiresAt).toISOString(),
      channelPath: speechRunChannelPath(runId),
      providerGrant,
      ...(claims.realtime?.flow ? { flow: claims.realtime.flow } : {}),
    };
    if (!body.fileConfig)
      issuedByIdempotencyKey.set(idempotencyKey, {
        ticket,
        body: issued,
        userId: user.id,
        sessionTokenHash,
        expiresAt: claims.expiresAt,
      });
    return { ok: true, body: issued };
  };
  try {
    if (body.fileTaskId) {
      if (!(await reserve())) {
        return failure('rate_limited', '有过多进行中的语音会话，请稍后再试', {
          retryAfterSeconds: 60,
        });
      }
      if (!quotaBackupEnabled && !(await hasQuotaRemaining(user)))
        return failure('quota_exhausted', '本周额度已用完');
      const task = await speechFileService.status(user.id, body.fileTaskId);
      if (!task.ok) return task;
      if (
        task.body.status !== 'succeeded' ||
        task.body.durationMs === null ||
        !body.fileTranscript
      ) {
        return failure('conflict', '文件转录结果尚未就绪或已清理');
      }
      // The file ticket does not hold ASR credentials, but still occupies a slot, preventing unlimited freezing of the full text.
      return await issue(
        {
          runId,
          userId: user.id,
          sessionTokenHash,
          provider: task.body.provider,
          traceContext,
          expiresAt: Date.now() + TICKET_TTL_MS,
          file: { taskId: body.fileTaskId, durationMs: task.body.durationMs },
        },
        true,
        null,
        null,
        body.fileTranscript,
      );
    }
    if (quotaBackupEnabled && body.warmHolder)
      return failure('invalid_request', '当前客户端需在任务开始时申请实时令牌');
    let realtime: TicketClaims['realtime'];
    if (body.continuationTicket) {
      const previous = unsealTicket(body.continuationTicket);
      if (
        !quotaBackupEnabled ||
        !previous?.realtime ||
        previous.file ||
        previous.userId !== user.id ||
        previous.sessionTokenHash !== sessionTokenHash ||
        previous.realtime.continuationUntil <= Date.now()
      ) {
        return failure('forbidden', '语音接续票据不可用');
      }
      // The replay did not hit (the issued tickets have been exchanged, expired, or issued in another instance) but was still connected: This is a fork.
      // Reject before signing vendor credentials, create a dummy credential for requests that inherently violate the unique constraint.
      if (await ledger.isContinued(body.continuationTicket))
        return failure('forbidden', '语音接续票据不可用');
      realtime = previous.realtime;
    } else if (quotaBackupEnabled) {
      const now = new Date();
      const { source } = await quotaPolicyRepository.effectivePolicy(user.id, user.plan, now);
      const quota = await usageRecordRepository.quotaForVoice(user.id, source, now);
      if (quota.noticeLevel === 'exhausted') {
        const limit = exhaustedTicketLimiter.consume(user.id);
        return limit.allowed
          ? failure('quota_exhausted', '本周额度已用完')
          : failure('rate_limited', '语音令牌请求过于频繁，请稍后再试', {
              retryAfterSeconds: limit.retryAfterSeconds,
            });
      }
      realtime = {
        periodStart: currentUsagePeriod(now).start.toISOString(),
        rootRunId: runId,
        ...(segmented ? { flow: 'segmented' as const } : {}),
        continuationUntil:
          now.getTime() + SPEECH_FLOW_PROVIDER_SESSION_MAX_MS + SPEECH_FLOW_REFINE_TIMEOUT_MS,
      };
    }
    // Read the valid strategy again and parse the candidates each time it is issued; client cache directory or request parameters
    // Only scope can be reduced, not expanded beyond the permissions of the Admin whitelist.
    const candidates = await resolveSpeechProviderCandidates({
      preferredProvider: body.preferredProviderId ?? user.preferences.speechProvider,
      legacyRouting: !body.preferredProviderId && !body.fallbackFromProviderId,
      supportedProviderIds: body.supportedProviderIds,
      avoidProviderId: body.avoidProviderId,
      fallbackFromProviderId: body.fallbackFromProviderId,
    });
    if (candidates.length === 0) {
      recordAlarmMetric('SpeechGrant', { Outcome: 'failed' });
      return failure('upstream_unavailable', '语音服务暂时不可用，请重试');
    }
    // Preheat Slot = Account + Issue Session + Holder. New preheats in the same slot are issued separately, without returning the old tickets:
    // The non-redemption of tickets does not mean that the provider's single credential has not been used.
    const warmSlot = body.warmHolder
      ? createHash('sha256')
          .update(JSON.stringify([user.id, sessionTokenHash, body.warmHolder]))
          .digest('hex')
      : null;
    if (warmSlot) {
      const replaceable = await ledger.countReplaceable(user.id, warmSlot);
      if (replaceable > 0) {
        if (
          (await ledger.countSuperseded(user.id)) + replaceable >
          MAX_SUPERSEDED_CREDENTIALS_PER_USER
        ) {
          logServerEvent('warn', {
            eventName: 'voice.grant.superseded_credential_limit',
            attrs: { replaceable },
          });
          return failure('rate_limited', '有过多进行中的语音会话，请稍后再试', {
            retryAfterSeconds: 60,
          });
        }
        // Replace first, then reserve space: The old tickets are vacated, allowing the issuance of those 8 new tickets without being blocked by the one that needs to be replaced.
        await ledger.supersede(user.id, warmSlot);
      }
    }
    // Expired records do not count towards quotas; valid old grants are not released upon renewal.
    if (!(await reserve())) {
      return failure('rate_limited', '有过多进行中的语音会话，请稍后再试', {
        retryAfterSeconds: 60,
      });
    }
    if (!realtime && !(await hasQuotaRemaining(user)))
      return failure('quota_exhausted', '本周额度已用完');
    const grantStartedAt = performance.now();
    const firstProvider = SPEECH_PROVIDER_SCHEMA.safeParse(candidates[0]);
    const pool = firstProvider.success ? sharedGrantConfig(firstProvider.data) : null;
    const normalRun =
      !body.warmHolder &&
      !body.continuationTicket &&
      !body.avoidProviderId &&
      !body.fallbackFromProviderId;
    const shared = pool && normalRun ? await takeSharedGrant(pool) : null;
    const prepared =
      !pool && realtime && normalRun
        ? await preparedGrants.take(user.id, sessionTokenHash, candidates[0]!)
        : null;
    if (prepared && realtime) {
      runId = prepared.runId;
      realtime = { ...realtime, rootRunId: runId };
    }
    const providerGrant =
      shared?.grant ??
      prepared?.grant ??
      (await issuePressaySpeechGrant({
        candidates,
        clientReference: createHash('sha256').update(`${user.id}:${runId}`).digest('hex'),
        ...(warmSlot ? { issuance: 'background' } : {}),
      }));
    logServerEvent('info', {
      eventName: 'voice.grant.resolved',
      traceContext,
      durationMs: performance.now() - grantStartedAt,
      attrs: {
        'voice.ticket_source': shared ? 'shared_pool' : prepared ? 'server_prepared' : 'online',
        ...(shared ? { speech_client_reference_id: shared.reference, run_id: runId } : {}),
      },
    });
    // Channel ticket and provider grant are claimed as the same warm-up capability; whichever expires first.
    // The whole system must fail, to avoid the Pressay channel being available but the provider credentials having expired.
    const expiresAt = Math.min(Date.now() + TICKET_TTL_MS, Date.parse(providerGrant.expiresAt));
    return await issue(
      {
        runId,
        userId: user.id,
        sessionTokenHash,
        provider: providerGrant.provider,
        expiresAt,
        traceContext,
        ...(realtime ? { realtime } : {}),
      },
      // The release time of the quota depends on whether the provider enforces a one-time limit; expiresAt has already been set for the ticket and credentials.
      // The earlier time when both would fail, so holding until that point means "holding until the credentials can no longer incur costs".
      findSupportedSpeechProvider(providerGrant.provider)?.credentialSingleUse ?? false,
      warmSlot,
      providerGrant,
    );
  } catch (error) {
    if (error instanceof SpeechTicketAlreadyContinued && body.fileConfig)
      return failure('conflict', 'File refinement already requested');
    if (error instanceof SpeechTicketAlreadyContinued)
      return failure('forbidden', '语音接续票据不可用');
    logServerEvent('error', { eventName: 'voice.grant.failed', error });
    return failure('upstream_unavailable', '语音服务暂时不可用，请重试');
  } finally {
    if (reserved) {
      const pending = (pendingCredentialsByUser.get(user.id) ?? 1) - 1;
      if (pending > 0) pendingCredentialsByUser.set(user.id, pending);
      else pendingCredentialsByUser.delete(user.id);
    }
  }
}

type IssuingSessionState = 'alive' | 'revoked' | 'unknown';

/**
 * Verify that the issued session is still valid: after logging out, deleting the account (session cascading deletion), or the session expires.
 * Preheated tickets cannot be exchanged for a single oral statement. If the query fails, no release is allowed. However, it should be reported separately from "invalid tickets".
 * The former is a service that can be retried when unavailable, while the latter requires the user to log in again.
 */
async function issuingSessionState(claims: TicketClaims): Promise<IssuingSessionState> {
  try {
    const session = await sessionRepository.resolveTokenHash(claims.sessionTokenHash);
    if (!session || session.userId !== claims.userId) return 'revoked';
    if (claims.file && !(await speechFileService.canRefine(claims.userId, claims.file.taskId))) {
      return 'revoked';
    }
    return 'alive';
  } catch (error) {
    logServerEvent('error', { eventName: 'voice.handshake.session_check_failed', error });
    return 'unknown';
  }
}

/** File organization: recheck before each round; failed queries are considered invalid (speech runs API file branch). */
async function isIssuingSessionAlive(claims: TicketClaims): Promise<boolean> {
  return (await issuingSessionState(claims)) === 'alive';
}

/** Invalid ticket itself: Retrying the same ticket will never succeed; the client must handle the case with an authentication failure. */
function rejectInvalidTicket(socket: HandshakeSocket): null {
  rejectHandshake(socket, {
    type: 'error',
    reason: 'unauthorized',
    message: '通道票据无效或已过期',
    retryable: false,
  });
  return null;
}

/** The issued session or account no longer exists: It can only be restored by logging in again. */
function rejectRevokedSession(socket: HandshakeSocket): null {
  rejectHandshake(socket, {
    type: 'error',
    reason: 'unauthorized',
    message: '登录状态已失效，请重新登录',
    retryable: false,
  });
  return null;
}

/**
 * Access-dependent storage is temporarily unavailable: not due to invalid tickets, but due to services that are unavailable and can be retried.
 * ([speech.handshake-store-failure-retryable]), instead of reporting an authentication failure or causing the connection to be silently disconnected.
 */
function rejectUnavailable(socket: HandshakeSocket): null {
  rejectHandshake(socket, {
    type: 'error',
    reason: 'upstream_unavailable',
    message: '语音服务暂时不可用，请重试',
    retryable: true,
  });
  return null;
}

/** Handshake Access: Unlock ticket, empty space, exchangeable, session survival, throttling, exchange, retrieve account. If any step fails, terminate with a rejection and return null. */
async function admitHandshake(
  socket: HandshakeSocket,
  ticket: string | undefined,
  runId: string | undefined,
): Promise<RunEntry | null> {
  const claims = ticket && runId ? openTicket(ticket, runId) : null;
  if (!claims) return rejectInvalidTicket(socket);
  // During shutdown and evacuation, stop accepting new work ([speech.shutdown-rejects-new-handshake]):
  // Determine that before redemption, the ticket is not burned; the client retries and falls back to the rebuilt process, which will create a new run.
  if (isSpeechFlowDraining()) {
    rejectHandshake(socket, {
      type: 'error',
      reason: 'upstream_unavailable',
      message: '服务端正在重启，请稍后重试',
      retryable: true,
    });
    return null;
  }
  const ledger = speechRunTicketLedger();
  // Rejected tickets with expired sessions after throttling, without consuming any budget
  // ([speech.invalid-ticket-does-not-consume-session-budget]): The ticket will appear in the access logs.
  // A person who has already used a ticket cannot borrow it to exhaust the handshake quota of the affected account. Both steps are read-only and do not burn tickets.
  let redeemable: boolean;
  try {
    redeemable = await ledger.isRedeemable(ticket!);
  } catch (error) {
    logServerEvent('error', { eventName: 'voice.handshake.ticket_lookup_failed', error });
    return rejectUnavailable(socket);
  }
  if (!redeemable) return rejectInvalidTicket(socket);
  // File restoration is only available for issued instances: when it falls to other instances, no tickets will be burned, no budget will be deducted, and the client will receive the original local file.
  if (claims.file && !fileTextByTicket.has(ticket!)) return rejectUnavailable(socket);
  const session = await issuingSessionState(claims);
  if (session === 'unknown') return rejectUnavailable(socket);
  if (session === 'revoked') return rejectRevokedSession(socket);
  // Pre-warming ticket exchange is not a session; only the one-time ticket can be truly exchanged into a SpeechFlowSession
  // Consume creation budget to avoid idle refresh and wasting real-time capacity.
  //
  // Throttling judgment comes before redemption: Redemption is destructive, and the handshake subject to throttling has already conveniently burned the user's preheated data.
  // Run, so "retry later" requires re-signing the provider credentials. Perform the cheaper and non-destroying check first.
  if (rejectIfSpeechSessionRateLimited(socket, claims.userId)) return null;
  // Exchange is invalid: Any ticket issued by any instance can be exchanged at any instance. There is only one successful exchange for all instances combined.
  let redeemed: boolean;
  try {
    redeemed = await ledger.redeem(ticket!);
  } catch (error) {
    logServerEvent('error', { eventName: 'voice.handshake.ticket_redeem_failed', error });
    return rejectUnavailable(socket);
  }
  if (!redeemed) return rejectInvalidTicket(socket);
  let fileInput: RunEntry['fileInput'];
  if (claims.file) {
    // Confirmed that the full text is within this instance; after successful redemption, it will be removed and no longer stored in memory.
    const file = fileTextByTicket.get(ticket!);
    fileTextByTicket.delete(ticket!);
    if (!file) return rejectUnavailable(socket);
    fileInput = { ...claims.file, text: file.text };
  }
  // The account rechecks during handshake instead of being encapsulated in a ticket: Preferences and package values are taken as current, and the ticket structure does not change with the account fields.
  let user: UserAccount | null;
  try {
    user = await userRepository.findById(claims.userId);
  } catch (error) {
    logServerEvent('error', { eventName: 'voice.handshake.user_lookup_failed', error });
    return rejectUnavailable(socket);
  }
  if (!user) return rejectRevokedSession(socket);
  return { ...claims, user, ...(fileInput ? { fileInput } : {}) };
}

/** WebSocket routing registered separately: Handshake authentication uses a short-term one-time ticket, without exposing Bearer Session. */
export function registerSpeechFlowWebSocket(app: FastifyInstance): void {
  app.get(SPEECH_RUN_CHANNEL_ROUTE, { websocket: true }, async (socket: WebSocket, request) => {
    // Access requires passing through the database (per account throttling, session persistence). The client may have already sent the start in this await.
    // Events without listeners will be discarded directly ([speech.early-start-not-dropped]):
    // Buffer up before the first await, and replay in the original order after the SpeechFlowSession has set up the listener.
    const buffered: { data: RawData; isBinary: boolean }[] = [];
    const bufferMessage = (data: RawData, isBinary: boolean): void => {
      buffered.push({ data, isBinary });
    };
    let closedDuringHandshake = false;
    const markClosed = (): void => {
      closedDuringHandshake = true;
    };
    socket.on('message', bufferMessage);
    socket.on('close', markClosed);
    const query = request.query as { ticket?: string; traceparent?: string } | undefined;
    const runId = (request.params as { runId?: string } | undefined)?.runId;
    let entry: RunEntry | null;
    let privateKey: string | null = null;
    try {
      entry = await admitHandshake(socket, query?.ticket, runId);
      if (entry) privateKey = await accountPrivateKey(entry.user.id).catch(() => null);
    } finally {
      socket.off('message', bufferMessage);
      socket.off('close', markClosed);
    }
    if (!entry || closedDuringHandshake) return;
    const clientTrace = parseTraceparent(query?.traceparent);
    const sessionTrace = clientTrace ? createChildTraceContext(clientTrace) : entry.traceContext;
    new SpeechFlowSession(
      socket,
      entry.runId,
      entry.user,
      entry.provider as DirectProvider,
      sessionTrace,
      entry.fileInput
        ? { ...entry.fileInput, canContinue: () => isIssuingSessionAlive(entry) }
        : undefined,
      entry.realtime,
      privateKey,
    );
    for (const { data, isBinary } of buffered) socket.emit('message', data, isBinary);
  });
}
