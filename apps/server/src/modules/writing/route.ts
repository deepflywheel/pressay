import {
  COMMAND_ENDPOINT,
  COMMAND_EXECUTION_TIMEOUT_MS,
  COMMAND_REQUEST_SCHEMA,
  type CommandRequestBody,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { commandRequestRepository } from '../../data-access/command-request.repository.js';
import {
  RewriteInstructionUnclearError,
  RewriteUnavailableError,
  type RewriteInput,
  type RewriteOutcome,
} from './rewrite-engine.js';
import { failure, internalFailure, sendServiceResult } from '../../platform/http/service-result.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { parseBody } from '../../platform/http/validate.js';
import { logServerEvent } from '../../platform/logger.js';
import type { UserAccount } from '../../data-access/user.repository.js';
import { getRefineRuntimeIdentity } from '../../integrations/llm/refine-provider.js';
import { commandRaceRuntimes, executeCommandPriorityRace } from './command-race.js';
import { recordOperationUsage } from '../metering/record-usage.js';
import { routeOptions } from '../../platform/http/http-semantics.js';
import { commandRequestDigest } from './request-digest.js';

/**
 * In-transit merge items with the same ID and content. The model call is only one instance, and the recipient may have multiple instances (original request and its retries);
 * `upstream` Only terminates after the last recipient leaves, and individual client disconnections must not cause retries to fail when merged.
 */
interface RewriteRun {
  readonly digest: string;
  readonly result: Promise<RewriteOutcome>;
  readonly upstream: AbortController;
  subscribers: number;
}

const commandRuns = new Map<string, RewriteRun>();

/**
 * rewritten account-level guardrail.
 *
 * Each request carries up to 20,000 characters of text and 200 entries in the dictionary, enabling a complete LLM call.
 * The in-transit merge key is `userId:requestId`. Changing one requestId means a new call. Without these two,
 * A single free account can concurrently process a full amount of upstream requests—and the quota gate is a pure read without any reservation, as long as the package pool is not exhausted.
 * Token cost is only recorded in the provider cost records.
 * The cost records remain as written, and the funding party does not affect recordCostRecords.
 *
 * The rate has no perception of real usage: only a human confirmation counts as a rewrite. The concurrency limit is aimed at minimizing immediate costs.
 */
const COMMANDS_PER_MINUTE_PER_USER = 20;
const MAX_CONCURRENT_COMMANDS_PER_USER = 3;

const commandLimiter = createKeyedRateLimiter({ maxPerMinute: COMMANDS_PER_MINUTE_PER_USER });
const concurrentCommandsByUser = new Map<string, number>();

function beginCommandSlot(userId: string): boolean {
  const running = concurrentCommandsByUser.get(userId) ?? 0;
  if (running >= MAX_CONCURRENT_COMMANDS_PER_USER) return false;
  concurrentCommandsByUser.set(userId, running + 1);
  return true;
}

function endCommandSlot(userId: string): void {
  const running = (concurrentCommandsByUser.get(userId) ?? 1) - 1;
  if (running > 0) concurrentCommandsByUser.set(userId, running);
  else concurrentCommandsByUser.delete(userId);
}

/** Called only at boundaries of test cases; module-level windows and counting accumulated across test cases can cause the "number of times rejected" to depend on the order of execution. */
export function __resetCommandRateLimitForTests(): void {
  commandLimiter.reset();
  concurrentCommandsByUser.clear();
}

class RequestMismatchError extends Error {}
class RequestSpentError extends Error {}

/**
 * Command mode: Read the material → Regenrate → Return the entire text for replacement at once.
 *
 * No streaming: The separation of language guards and decorations can only be done after the full text is loaded, and no preview is displayed on the client side.
 * Therefore, a complete result is only provided after the model processing is completed. If there is a failure, an HTTP error will be returned, and no partial output will be provided.
 */
export function registerCommandRoutes(app: FastifyInstance): void {
  app.post(COMMAND_ENDPOINT.path, routeOptions(COMMAND_ENDPOINT), async (request, reply) => {
    const parsed = parseBody(COMMAND_REQUEST_SCHEMA, request.body);
    if (reply.raw.destroyed) return reply;
    if (!parsed.ok) return sendServiceResult(reply, parsed);
    const user = request.authUser!;
    const requestId = parsed.body.requestId;
    const digest = commandRequestDigest(parsed.body);
    // The retry for pending requests does not occupy new quota: It does not result in a second model call.
    const merging = commandRuns.get(`${user.id}:${requestId}`)?.digest === digest;
    if (!merging) {
      const limit = commandLimiter.consume(user.id);
      if (!limit.allowed) {
        return sendServiceResult(
          reply,
          failure('rate_limited', '改写请求过于频繁，请稍后再试', {
            retryAfterSeconds: limit.retryAfterSeconds,
          }),
        );
      }
      if (!beginCommandSlot(user.id)) {
        return sendServiceResult(
          reply,
          failure('rate_limited', '有过多改写正在进行，请稍后再试', {
            retryAfterSeconds: 5,
          }),
        );
      }
      reply.raw.on('close', () => endCommandSlot(user.id));
    }
    // The client cancels its subscription if disconnected midway; the model call stops with the upstream signal when the last recipient leaves.
    // Do not continue paying for results that are no longer in demand (runRewrite).
    const client = new AbortController();
    // The request body has been read, and the disconnection during the model waiting period is reported by the response object.
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) client.abort();
    });
    const finishAborted = (): typeof reply => {
      logServerEvent('info', {
        eventName: 'writing.rewrite.aborted',
        attrs: {},
      });
      reply.raw.end();
      return reply;
    };

    try {
      const rewriteInput = makeRewriteInput(parsed.body);
      // The merge range starts from the first database read and ends at the measurement and completion markers. Otherwise, the model will be completed first.
      // When the second request is still waiting for the database, deleting the merge item prematurely will trigger the model again.
      const outcome = await runRewrite(
        user.id,
        requestId,
        digest,
        async (signal) => {
          await authorizeRewrite(user, requestId, digest);
          // An independent instance has no access to the in-memory result. Never run a second model.
          const executionId = await commandRequestRepository.acquire(
            user.id,
            requestId,
            digest,
            COMMAND_EXECUTION_TIMEOUT_MS * 2,
          );
          if (!executionId) throw new RequestSpentError();
          try {
            signal.throwIfAborted();
            // For instructions on the command racing order, refer to the product behavior « Model Racing ».
            const runtimes = commandRaceRuntimes();
            const runtime = runtimes[0] ?? null;
            const result = await executeCommandPriorityRace({ ...rewriteInput, signal }, runtimes, {
              hardTimeoutMs: COMMAND_EXECUTION_TIMEOUT_MS,
            });
            signal.throwIfAborted();
            // User usage and cost records are managed in the same transaction; after completion, retries with the same ID are skipped entirely, and no further adjudication of quotas is required.
            // Record the diagnosis for settlement failure, but do not report the delivered items as a failure.
            try {
              await recordOperationUsage({
                userId: user.id,
                requestId: `command:${requestId}`,
                rawWordCount: 0,
                wordCount: result.wordCount,
                asrDurationMs: 0,
                detectedLanguage: null,
                feature: 'command',
                llm: [
                  result.llmUsage ?? {
                    model:
                      runtime?.identity.model ?? getRefineRuntimeIdentity()?.model ?? 'unknown',
                  },
                  ...(result.raceUsage ?? []),
                ],
              });
            } catch (error) {
              logServerEvent('error', {
                eventName: 'writing.rewrite.metering_failed',
                operationId: requestId,
                error,
              });
            }
            await commandRequestRepository.complete(user.id, requestId, digest, executionId);
            return result;
          } catch (error) {
            await commandRequestRepository.release(user.id, requestId, executionId);
            throw error;
          }
        },
        client.signal,
      );

      // The result has been taken away by another recipient (or no one is receiving it), and there are no further deliverables on this link.
      if (client.signal.aborted) return finishAborted();
      return sendServiceResult(reply, {
        ok: true,
        body: {
          requestId,
          text: outcome.text,
          wordCount: outcome.wordCount,
          ...(outcome.delivery ? { delivery: outcome.delivery } : {}),
        },
      });
    } catch (error) {
      // Client-initiated disconnection is not a failure: There is no recipient available on this connection to deliver the message.
      // Whether the model call stops is determined by the subscriber count, here it just concludes.
      if (client.signal.aborted) return finishAborted();
      if (error instanceof RequestMismatchError) {
        return sendServiceResult(reply, failure('conflict', 'requestId 已绑定另一次操作'));
      }
      if (error instanceof RequestSpentError) {
        return sendServiceResult(reply, failure('conflict', 'requestId 正在使用或已完成'));
      }
      // The inability to execute the command faithfully is not a failure: Retrying the same command will never succeed, and the client will stop at confirmation.
      // Therefore, it has its own status code and error code, which are not incorporated into upstream_unavailable.
      if (error instanceof RewriteInstructionUnclearError) {
        logServerEvent('info', {
          eventName: 'writing.rewrite.instruction_unclear',
          attrs: { input_chars: parsed.body.text.length },
        });
        return sendServiceResult(reply, failure('command_instruction_unclear', '指令不明确'));
      }
      logServerEvent('error', {
        eventName: 'writing.rewrite.failed',
        attrs: { input_chars: parsed.body.text.length },
        error,
      });
      // Failure does not degrade: Clearly inform of the failure, retain the client's previous state before execution, and never use partial output to replace the original content.
      return sendServiceResult(
        reply,
        error instanceof RewriteUnavailableError
          ? failure('upstream_unavailable', '改写暂时不可用')
          : internalFailure(),
      );
    }
  });
}

function makeRewriteInput(body: CommandRequestBody): RewriteInput {
  return {
    ...(body.semantics ? { semantics: body.semantics } : {}),
    ...(body.displayLocale ? { displayLocale: body.displayLocale } : {}),
    ...(body.semantics === 'writing' && body.context ? { context: body.context } : {}),
    text: body.text,
    instruction: body.instruction,
    vocabulary: body.vocabulary,
  };
}

/**
 * Same content as requests with the same ID are merged into the same model call. `execute` Receives upstream data shared by the merged items.
 * Signal; `client` is the connection signal for this request.
 */
function runRewrite(
  userId: string,
  requestId: string,
  digest: string,
  execute: (signal: AbortSignal) => Promise<RewriteOutcome>,
  client: AbortSignal,
): Promise<RewriteOutcome> {
  const key = `${userId}:${requestId}`;
  const existing = commandRuns.get(key);
  if (existing) {
    if (existing.digest !== digest) return Promise.reject(new RequestMismatchError());
    subscribe(existing, client);
    return existing.result;
  }
  const upstream = new AbortController();
  const result = execute(upstream.signal);
  const run: RewriteRun = { digest, result, upstream, subscribers: 0 };
  commandRuns.set(key, run);
  subscribe(run, client);
  void result.finally(() => commandRuns.delete(key)).catch(() => undefined);
  return result;
}

/** The client only retires their own subscription; the model call is aborted after the last recipient leaves. */
function subscribe(run: RewriteRun, client: AbortSignal): void {
  if (client.aborted) {
    if (run.subscribers === 0) run.upstream.abort();
    return;
  }
  run.subscribers += 1;
  client.addEventListener(
    'abort',
    () => {
      run.subscribers -= 1;
      if (run.subscribers === 0) run.upstream.abort();
    },
    { once: true },
  );
}

async function authorizeRewrite(
  user: UserAccount,
  requestId: string,
  digest: string,
): Promise<void> {
  const requestState = await commandRequestRepository.lookup(user.id, requestId, digest);
  if (requestState.kind === 'mismatch') throw new RequestMismatchError();
  // requestId is a one-time unique key: once used, it becomes exhausted. Allowing replay means not only passing through the gate but also consuming resources.
  // Pay-per-id, idempotent and cost-free calls—accounts with exhausted quotas can use an old id to get unlimited free access.
  // The client rewrites a new id each time (voice-run-controller.rewrite), without a legitimate path for replay.
  if (requestState.kind === 'known' && requestState.completed) throw new RequestSpentError();
  if (requestState.kind !== 'missing') return;
  const claim = await commandRequestRepository.claim(user.id, requestId, digest);
  if (claim.kind === 'mismatch') throw new RequestMismatchError();
}
