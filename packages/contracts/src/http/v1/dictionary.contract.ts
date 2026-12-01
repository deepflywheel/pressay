import { z } from 'zod';

import {
  DICTIONARY_AUTO_TERM_MAX_LENGTH,
  DICTIONARY_ENTRY_SCHEMA,
  DICTIONARY_PUSH_ENTRY_SCHEMA,
} from '../../common/dictionary.js';
import {
  defineEndpointContract,
  REQUEST_BODY_LIMIT,
  type EndpointMeta,
  type InferEndpointBody,
  type InferEndpointResponse,
} from '../../common/endpoint.js';

/* -------------------------------------------------------------------------- */
/* POST /v1/dictionary/candidates — Term evaluation after the observation window ends                     */
/* -------------------------------------------------------------------------- */

/**
 * Candidate Entry Contract: When the observation window ends, the client writes
 * Write text, snapshot of the input box during windowing, full text of the input box at the end, and submit it to the server. The server is controlled by the model.
 * Determine which word in the written text is changed by this person, and return the correct form of the word and the misspelled form.
 *
 * Determine why the model is responsible for it on the server: Word boundaries are language knowledge, a single change
 * This document does not contain this information, while the language knowledge that can be obtained locally is only half in Chinese.
 *
 * Pure decision endpoint — no entries created, no dictionary stored, no word count counted; the request body is discarded after being returned.
 * Whether to accept or not is determined by the device. After being included in the database, it will be synchronized with the following `/v1/dictionary/entries`.
 */
export const DICTIONARY_CANDIDATES_ENDPOINT = {
  key: 'dictionary.candidates.create',
  method: 'POST',
  path: '/v1/dictionary/candidates',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.text,
  summary: '比较写入文字与用户改过的输入框局部快照，提出这次可入典的候选词条。',
} as const satisfies EndpointMeta;

/** Compatible upper limit for requesting snapshots; new clients are sampled according to dictionary learning rules, with a maximum of 15,000 symbols for three segments. */
export const OBSERVATION_FIELD_MAX_LENGTH = 20_000;
/** An observation window can observe up to three items. */
export const CANDIDATE_LIMIT = 3;

/** Snapshot of the input field at the moment of opening the window: text has been entered. */
export const OBSERVED_FIELD_BEFORE_SCHEMA = z
  .object({
    /** Partial snapshot of the input field during window opening. */
    fullFieldContent: z.string().min(1).max(OBSERVATION_FIELD_MAX_LENGTH),
  })
  .strict();

/** The input box is cleared at the moment the observation window ends; no empty snapshot is generated. Instead, the last non-empty snapshot before clearing the entire box is taken. */
export const OBSERVED_FIELD_AFTER_SCHEMA = z
  .object({
    fullFieldContent: z.string().min(1).max(OBSERVATION_FIELD_MAX_LENGTH),
  })
  .strict();

/** Current application: Files are uploaded together with those of the Typeless category. They are used only within the request itself, and neither stored in the database nor logged. */
export const OBSERVED_APPLICATION_SCHEMA = z
  .object({
    name: z.string().max(200),
    identifier: z.string().max(200),
  })
  .strict();

export const DICTIONARY_CANDIDATES_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        /** Each observation window is generated once; it is purely a determination, without any measurement side effects, and is used only for serial diagnosis. */
        requestId: z.string().min(1).max(64),
        /** The text entered in the input field by Pressay (spoken final draft). */
        insertedText: z.string().min(1).max(OBSERVATION_FIELD_MAX_LENGTH),
        before: OBSERVED_FIELD_BEFORE_SCHEMA,
        after: OBSERVED_FIELD_AFTER_SCHEMA,
        /** Platforms without an application identity (keyboard extension) do not include this field. */
        application: OBSERVED_APPLICATION_SCHEMA.optional(),
      })
      .strict(),
  })
  .strict();

export const DICTIONARY_CANDIDATE_SCHEMA = z.object({
  /** The way of entering into the dictionary; the server ensures that each word appears in `after.fullFieldContent` exactly as written, and that word form validation is performed. */
  word: z.string().min(1).max(DICTIONARY_AUTO_TERM_MAX_LENGTH),
  /** The replaced misheard form; the server ensures that it appears word for word in `insertedText`. */
  heardAs: z.string().min(1).max(80),
});

export const DICTIONARY_CANDIDATES_RESPONSE_SCHEMA = z.object({
  /** Truncated according to the frequency of appearance in the end of the text; an empty array is returned when there are no words to be included, which is not an error. */
  candidates: z.array(DICTIONARY_CANDIDATE_SCHEMA).max(CANDIDATE_LIMIT),
});

export const dictionaryCandidatesContract = defineEndpointContract({
  meta: DICTIONARY_CANDIDATES_ENDPOINT,
  request: DICTIONARY_CANDIDATES_REQUEST_SCHEMA,
  response: DICTIONARY_CANDIDATES_RESPONSE_SCHEMA,
});

export type DictionaryCandidate = z.infer<typeof DICTIONARY_CANDIDATE_SCHEMA>;
export type DictionaryCandidatesRequestBody = InferEndpointBody<
  typeof dictionaryCandidatesContract
>;
export type DictionaryCandidatesResponse = InferEndpointResponse<
  typeof dictionaryCandidatesContract
>;

/* -------------------------------------------------------------------------- */
/* /v1/dictionary/entries — Cross-device merging of the account dictionary              */
/* -------------------------------------------------------------------------- */

/** Maximum number of pushes: 500 full entries, approximately 350 KB, within the `textWithVocabulary` file size. */
export const DICTIONARY_SYNC_BATCH_LIMIT = 500;

export const LIST_DICTIONARY_ENTRIES_ENDPOINT = {
  key: 'dictionary.entries.list',
  method: 'GET',
  path: '/v1/dictionary/entries',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.none,
  summary: '返回当前账户的全部词条，含墓碑。',
} as const satisfies EndpointMeta;

export const LIST_DICTIONARY_ENTRIES_REQUEST_SCHEMA = z
  .object({
    query: z
      .object({
        /** Last pull-up account number; default or 0 indicates full data. The query string is a string when it arrives, which is converted into a number here. */
        sinceRevision: z.coerce.number().int().nonnegative().optional(),
      })
      .strict(),
  })
  .strict();

/** Response side is not strict (contract-oriented guard): The client strips and ignores unknown fields. */
const DICTIONARY_ENTRY_RESPONSE_ITEM_SCHEMA = DICTIONARY_ENTRY_SCHEMA.strip();

export const LIST_DICTIONARY_ENTRIES_RESPONSE_SCHEMA = z.object({
  /** When `full` is true, all entries of the account (including tombstones) are included; otherwise, only entries where `revision` is greater than `sinceRevision` are included. The order is not guaranteed. */
  entries: z.array(DICTIONARY_ENTRY_RESPONSE_ITEM_SCHEMA),
  /** Current account number, used as `sinceRevision` for the next retrieval. */
  revision: z.number().int().nonnegative(),
  /** `sinceRevision` Returns true when the default value is 0 or lower than the tombstone recycling line, and the client performs a full reconciliation accordingly. */
  full: z.boolean(),
});

export const listDictionaryEntriesContract = defineEndpointContract({
  meta: LIST_DICTIONARY_ENTRIES_ENDPOINT,
  request: LIST_DICTIONARY_ENTRIES_REQUEST_SCHEMA,
  response: LIST_DICTIONARY_ENTRIES_RESPONSE_SCHEMA,
});

export const MERGE_DICTIONARY_ENTRIES_ENDPOINT = {
  key: 'dictionary.entries.merge',
  method: 'PATCH',
  path: '/v1/dictionary/entries',
  auth: 'bearer-session',
  idempotent: true,
  maxBodyBytes: REQUEST_BODY_LIMIT.textWithVocabulary,
  summary: '把一批本地条目合并进账户，返回这些条目合并后的服务端表示。',
} as const satisfies EndpointMeta;

export const MERGE_DICTIONARY_ENTRIES_REQUEST_SCHEMA = z
  .object({
    body: z
      .object({
        /** Local entry; no `revision` (server-assigned), IDs must not be repeated within the same request, client submissions are processed in batches. */
        entries: z.array(DICTIONARY_PUSH_ENTRY_SCHEMA).min(1).max(DICTIONARY_SYNC_BATCH_LIMIT),
      })
      .strict(),
  })
  .strict();

export const MERGE_DICTIONARY_ENTRIES_RESPONSE_SCHEMA = z.object({
  /** The server representation of the merged id included in the request is used by the client, which overrides the local row with the same id. */
  entries: z.array(DICTIONARY_ENTRY_RESPONSE_ITEM_SCHEMA),
});

export const mergeDictionaryEntriesContract = defineEndpointContract({
  meta: MERGE_DICTIONARY_ENTRIES_ENDPOINT,
  request: MERGE_DICTIONARY_ENTRIES_REQUEST_SCHEMA,
  response: MERGE_DICTIONARY_ENTRIES_RESPONSE_SCHEMA,
});

export type ListDictionaryEntriesQuery = z.infer<
  typeof LIST_DICTIONARY_ENTRIES_REQUEST_SCHEMA
>['query'];
export type ListDictionaryEntriesResponse = InferEndpointResponse<
  typeof listDictionaryEntriesContract
>;
export type MergeDictionaryEntriesBody = InferEndpointBody<typeof mergeDictionaryEntriesContract>;
export type MergeDictionaryEntriesResponse = InferEndpointResponse<
  typeof mergeDictionaryEntriesContract
>;
