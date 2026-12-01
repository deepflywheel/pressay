import {
  DICTIONARY_CANDIDATES_ENDPOINT,
  DICTIONARY_CANDIDATES_REQUEST_SCHEMA,
  LIST_DICTIONARY_ENTRIES_ENDPOINT,
  LIST_DICTIONARY_ENTRIES_REQUEST_SCHEMA,
  MERGE_DICTIONARY_ENTRIES_ENDPOINT,
  MERGE_DICTIONARY_ENTRIES_REQUEST_SCHEMA,
  type DictionaryCandidatesResponse,
  type ListDictionaryEntriesResponse,
  type MergeDictionaryEntriesResponse,
} from '@pressay/contracts';
import type { FastifyInstance } from 'fastify';

import { dictionaryRepository } from '../../data-access/dictionary.repository.js';
import { extractLexemes, LexemeUnavailableError } from './lexeme-engine.js';
import { recordCosts, LlmUsageAccumulator } from '../metering/record-usage.js';
import { failure, internalFailure, sendServiceResult } from '../../platform/http/service-result.js';
import { createKeyedRateLimiter } from '../../platform/http/keyed-rate-limit.js';
import { parseBody } from '../../platform/http/validate.js';
import { logServerEvent } from '../../platform/logger.js';
import { routeOptions } from '../../platform/http/http-semantics.js';

/**
 * Dictionary judgment does not count towards word count or quota pool, but each request is a call to the LLM.
 * "Non-measurement" is a commercial ruling, not "unlimited invocation" — there is no quota gate on this path.
 * Limit per account is the only cost guard here.
 */
const DICTIONARY_CANDIDATES_PER_MINUTE_PER_USER = 30;

/**
 * Candidate terms: After the direct writing of the observation window is completed, compare the written text with
 * The user has modified the full text of the input box, presenting the candidate for inclusion this time.
 *
 * Pure decision-making endpoints – no entries created, no dictionaries stored, no measurements taken, no side effects. Therefore, retries can be performed safely, without any additional requirements.
 * Request a deduplication table; the request body is discarded after being returned, not stored in the database or logged.
 * The entry is determined by the device, and then merged into the account via `/v1/dictionary/entries`.
 * No words available, returning an empty array instead of an error: That's the norm. Most straightforward writing doesn't have anything to learn.
 */
export function registerDictionaryRoutes(app: FastifyInstance): void {
  const candidatesLimiter = createKeyedRateLimiter({
    maxPerMinute: DICTIONARY_CANDIDATES_PER_MINUTE_PER_USER,
  });
  app.post(
    DICTIONARY_CANDIDATES_ENDPOINT.path,
    routeOptions(DICTIONARY_CANDIDATES_ENDPOINT),
    async (request, reply) => {
      const limit = candidatesLimiter.consume(request.authUser!.id);
      if (!limit.allowed) {
        return sendServiceResult(
          reply,
          failure('rate_limited', '词典判定过于频繁，请稍后再试', {
            retryAfterSeconds: limit.retryAfterSeconds,
          }),
        );
      }
      const parsed = parseBody(DICTIONARY_CANDIDATES_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      const { requestId, ...observation } = parsed.body;

      const llm = new LlmUsageAccumulator();
      try {
        let candidates: DictionaryCandidatesResponse['candidates'];
        try {
          candidates = await extractLexemes({
            ...observation,
            onUsage: (usage, model) => {
              llm.add(model, usage);
            },
          });
        } finally {
          // Call failure also results in settlement; no cost row is generated when no model call is initiated.
          if (llm.toList().length > 0) {
            await recordCosts({
              userId: request.authUser!.id,
              requestId: `dictionary:${requestId}`,
              feature: 'dictionary',
              llm: llm.toList(),
            });
          }
        }
        const body: DictionaryCandidatesResponse = { candidates };
        // The sole purpose of requestId is for serializing diagnostics: requests from the same observation window are grouped under the same operation in the devlog.
        logServerEvent('info', {
          eventName: 'dictionary.candidates.completed',
          operationId: requestId,
          attrs: { candidates: candidates.length },
        });
        return sendServiceResult(reply, { ok: true, body });
      } catch (error) {
        // Learning is a value-added path: failure only results in the loss of this learning opportunity. The client does not retry, downgrade, or receive any prompts.
        logServerEvent('error', {
          eventName: 'dictionary.candidates.failed',
          operationId: requestId,
          attrs: {
            inserted_chars: observation.insertedText.length,
            after_chars: observation.after.fullFieldContent.length,
          },
          error,
        });
        if (error instanceof LexemeUnavailableError) {
          return sendServiceResult(reply, failure('upstream_unavailable', '词典判定暂时不可用'));
        }
        return sendServiceResult(reply, internalFailure());
      }
    },
  );

  /* ------------------------- /v1/dictionary/entries ------------------------- */
  // Cross-device merging of the account dictionary: The server acts only as a convergence point, with the merging rules implemented in the same contract package as the client.
  app.get(
    LIST_DICTIONARY_ENTRIES_ENDPOINT.path,
    routeOptions(LIST_DICTIONARY_ENTRIES_ENDPOINT),
    async (request, reply) => {
      const query = LIST_DICTIONARY_ENTRIES_REQUEST_SCHEMA.shape.query.safeParse(
        request.query ?? {},
      );
      if (!query.success)
        return sendServiceResult(
          reply,
          failure('invalid_request', '查询参数不合法（sinceRevision）'),
        );
      const pull = await dictionaryRepository.pull(
        request.authUser!.id,
        query.data.sinceRevision ?? 0,
      );
      const body: ListDictionaryEntriesResponse = {
        entries: [...pull.entries],
        revision: pull.revision,
        full: pull.full,
      };
      return sendServiceResult(reply, { ok: true, body });
    },
  );

  app.patch(
    MERGE_DICTIONARY_ENTRIES_ENDPOINT.path,
    routeOptions(MERGE_DICTIONARY_ENTRIES_ENDPOINT),
    async (request, reply) => {
      const parsed = parseBody(MERGE_DICTIONARY_ENTRIES_REQUEST_SCHEMA, request.body);
      if (!parsed.ok) return sendServiceResult(reply, parsed);
      // Duplicate IDs within the same request have no definable merging order: the entire batch is rejected, not partially written.
      if (
        new Set(parsed.body.entries.map((entry) => entry.id)).size !== parsed.body.entries.length
      ) {
        return sendServiceResult(reply, failure('invalid_request', '同一请求内 id 不得重复'));
      }
      // The request body does not include revision (assigned by the server); the merge implementation takes parameters based on the local row shape, and it returns null if not synchronized.
      const incoming = parsed.body.entries.map((entry) => ({ ...entry, revision: null }));
      const body: MergeDictionaryEntriesResponse = {
        entries: await dictionaryRepository.merge(request.authUser!.id, incoming),
      };
      return sendServiceResult(reply, { ok: true, body });
    },
  );
}
