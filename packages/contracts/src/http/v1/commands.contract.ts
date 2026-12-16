import { z } from 'zod';
import { maxUtf16Length } from '../../common/utf16-length.js';
import { withContractFieldInvariant } from '../../common/field-semantics.js';

import {
  defineEndpointContract,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
} from '../../common/endpoint.js';
import { DISPLAY_LOCALE_SCHEMA } from '../../common/auth-session.js';
import { VOCABULARY_TERM_SCHEMA } from '../../common/dictionary.js';
import { COMMAND_LIMITS } from '../../common/run-phase.generated.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/commands — Execute confirmed command                                        */
/* -------------------------------------------------------------------------- */

export const COMMAND_ENDPOINT = {
  key: 'commands.create',
  method: 'POST',
  path: '/v1/commands',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.textWithVocabulary,
  summary: '对一段素材执行一条已确认指令，模型处理完成后一次返回整体替换文本。',
} as const satisfies EndpointMeta;

/** Maximum UTF-16 length of a trimmed instruction; a longer spoken instruction fails on the client and is never truncated. */
export const COMMAND_INSTRUCTION_MAX_LENGTH = COMMAND_LIMITS.instructionMaxLength;

/** Maximum selected text length in UTF-16 code units. */
export const COMMAND_TEXT_MAX_LENGTH = COMMAND_LIMITS.textMaxLength;

/** Client wait limit for one command request, shared by every client. */
export const COMMAND_REQUEST_TIMEOUT_MS = COMMAND_LIMITS.requestTimeoutMs;

/**
 * Command execution server hard limit: The three-way competition starts from the moment execution begins. The model is terminated upon expiration, no measurement is performed, and a service unavailability failure occurs.
 * The timeout must stay shorter than `COMMAND_REQUEST_TIMEOUT_MS` so the client receives the server's answer first.
 */
export const COMMAND_EXECUTION_TIMEOUT_MS = 25_000;

/** Adjacent text from the current field. Never include application or page metadata. */
export const COMMAND_CONTEXT_SCHEMA = z
  .object({
    before: z.string().check(maxUtf16Length(COMMAND_LIMITS.beforeMaxLength)).optional(),
    after: z.string().check(maxUtf16Length(COMMAND_LIMITS.afterMaxLength)).optional(),
  })
  .strict();

/** The unique machine projection of the document `COMMAND_BODY`. */
export const COMMAND_BODY_SCHEMA = z
  .object({
    /** Each time a user confirms an instruction, a new id is generated; retrying must reuse the original id. */
    requestId: z.string().min(1).max(64),
    /** Test case for freezing the entire selected area at a specified time. */
    text: z.string().min(0).check(maxUtf16Length(COMMAND_TEXT_MAX_LENGTH)),
    context: COMMAND_CONTEXT_SCHEMA.optional(),
    semantics: z.literal('writing').optional(),
    /** Default Chinese script for newly drafted text. */
    displayLocale: DISPLAY_LOCALE_SCHEMA.optional(),
    /** Dictionary entry; there is no misheard form, which is `heardAs: []`. */
    vocabulary: z.array(VOCABULARY_TERM_SCHEMA).max(200).default([]),
    /** Single editing instruction confirmed by the user; maintains an independent literal boundary from the main text. */
    instruction: z.string().trim().min(1).check(maxUtf16Length(COMMAND_INSTRUCTION_MAX_LENGTH)),
  })
  .strict();

export const COMMAND_REQUEST_SCHEMA = withContractFieldInvariant(
  z
    .object({ body: COMMAND_BODY_SCHEMA })
    .strict()
    .refine(({ body }) => body.semantics === 'writing' || body.text.length > 0, {
      path: ['body', 'text'],
      message: '旧指令需要非空素材',
    }),
  'command.writing-empty-source',
);

/** Response body: Text of the overall replacement material and the quantity used this time; any failure will result in an HTTP error body. */
export const COMMAND_RESULT_SCHEMA = z.object({
  requestId: z.string(),
  text: z.string(),
  wordCount: z.number().int().nonnegative(),
  delivery: z.enum(['replace', 'insert']).optional(),
});

export const commandContract = defineEndpointContract({
  meta: COMMAND_ENDPOINT,
  request: COMMAND_REQUEST_SCHEMA,
  response: COMMAND_RESULT_SCHEMA,
});

export type CommandRequestBody = InferEndpointBody<typeof commandContract>;
export type CommandResult = z.infer<typeof COMMAND_RESULT_SCHEMA>;
