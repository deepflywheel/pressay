import { z } from 'zod';
import {
  CLIENT_EVENT_RUN_DELIVERY_BODY_SCHEMA,
  CLIENT_EVENT_RUN_DELIVERY_FAILED_BODY_SCHEMA,
  CLIENT_EVENT_RUN_OTHER_BODY_SCHEMA,
  CLIENT_EVENT_RUN_FAILED_BODY_SCHEMA,
} from '@pressay/contracts';

// Persistent pass-through future field; verification by Events API after going online, to prevent misidentifying bad requests as delivered.
const body = z.discriminatedUnion('name', [
  CLIENT_EVENT_RUN_DELIVERY_BODY_SCHEMA.passthrough(),
  CLIENT_EVENT_RUN_DELIVERY_FAILED_BODY_SCHEMA.passthrough(),
  CLIENT_EVENT_RUN_OTHER_BODY_SCHEMA.passthrough(),
  CLIENT_EVENT_RUN_FAILED_BODY_SCHEMA.passthrough(),
]);
const entry = z.object({ id: z.string().uuid(), body }).passthrough();
export const CLIENT_EVENT_OUTBOX_SCHEMA = z
  .object({
    entries: z
      .array(z.unknown())
      .default([])
      .transform((rows) =>
        rows.flatMap((row) => {
          const parsed = entry.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        }),
      ),
  })
  .passthrough();
export type ClientEventOutbox = z.infer<typeof CLIENT_EVENT_OUTBOX_SCHEMA>;
