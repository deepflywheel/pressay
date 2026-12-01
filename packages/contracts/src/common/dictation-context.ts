import { z } from 'zod';

import { maxUtf16Length } from './utf16-length.js';

/** This oral testimony is of low trustworthiness; the absence indicates that it has not been obtained. Text limits are measured in UTF-16 code units. */
export const DICTATION_CONTEXT_SCHEMA = z
  .object({
    appId: z.string().check(maxUtf16Length(512)).optional(),
    appName: z.string().check(maxUtf16Length(256)).optional(),
    windowTitle: z.string().check(maxUtf16Length(1000)).optional(),
    pageTitle: z.string().check(maxUtf16Length(1000)).optional(),
    pageUrl: z.string().check(maxUtf16Length(2048)).optional(),
    input: z
      .object({
        before: z.string().check(maxUtf16Length(10_000)).optional(),
        selected: z.string().check(maxUtf16Length(30_000)).optional(),
        after: z.string().check(maxUtf16Length(10_000)).optional(),
      })
      .strict()
      .optional(),
    relatedBefore: z.string().check(maxUtf16Length(1000)).optional(),
    relatedAfter: z.string().check(maxUtf16Length(1000)).optional(),
    visibleText: z.string().check(maxUtf16Length(10_000)).optional(),
  })
  .strict();
/** RSA-OAEP-SHA256 encapsulates a one-time AES-256 key; _data contains the GCM ciphertext and a 16-byte tag. */
export const ENCRYPTED_CONTEXT_SCHEMA = z
  .object({
    _encrypted: z.literal(true),
    _v: z.literal(1),
    _type: z.literal('json'),
    _key: z.string().length(512),
    _data: z.string().min(24).max(600_000),
  })
  .strict();
export type EncryptedContext = z.infer<typeof ENCRYPTED_CONTEXT_SCHEMA>;

/** Compatible with clients still supported within the window. New clients only send ciphertext. */
export const WIRE_CONTEXT_SCHEMA = z.union([ENCRYPTED_CONTEXT_SCHEMA, DICTATION_CONTEXT_SCHEMA]);
export type DictationContext = z.infer<typeof DICTATION_CONTEXT_SCHEMA>;
