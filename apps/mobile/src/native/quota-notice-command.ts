import { z } from 'zod';

/**
 * The keyboard/IME will only write this command if the quota receipt is truly visible and the user has clicked "Okay".
 * The host app is the only writer of device.json; extensions cannot directly modify the read receipt status.
 */
export const MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA = z
  .object({
    action: z.literal('ack-quota-notice'),
    commandId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9-]+$/),
    ownerId: z.string().min(1),
    periodEndsAt: z.string().datetime({ offset: true }),
    level: z.enum(['low', 'exhausted']),
    hostSessionGeneration: z.number().int().nonnegative(),
    shownAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type MobileQuotaNoticeAckCommand = z.infer<typeof MOBILE_QUOTA_NOTICE_ACK_COMMAND_SCHEMA>;

/**
 * The host app will be released only after the settlement is completed and fresh `/me` has been obtained; the native layer will write the currently visible host level into the command at the moment of release.
 * The keyboard only consumes commands where both the owner and sub-owner remain equal. Hiding, switching hosts, or secure input are silently discarded.
 */
export const MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA = z
  .object({
    action: z.literal('present-quota-notice'),
    commandId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9-]+$/),
    requestId: z.string().min(1).max(128),
    ownerId: z.string().min(1),
    periodEndsAt: z.string().datetime({ offset: true }),
    level: z.enum(['low', 'exhausted']),
    hostSessionGeneration: z.number().int().nonnegative(),
    remaining: z.number().int().positive().optional(),
    createdAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type MobileQuotaNoticeCommand = z.infer<typeof MOBILE_QUOTA_NOTICE_COMMAND_SCHEMA>;
