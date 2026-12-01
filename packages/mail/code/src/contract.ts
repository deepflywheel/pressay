import { z } from 'zod';

const maxUtf8Bytes =
  (limit: number) =>
  (value: string): boolean =>
    new TextEncoder().encode(value).byteLength <= limit;

export const sendMailBodySchema = z
  .object({
    to: z.string().email().max(320),
    subject: z
      .string()
      .min(1)
      .max(200)
      .refine((value) => !/[\r\n]/.test(value)),
    text: z.string().min(1).refine(maxUtf8Bytes(100_000)),
    html: z.string().min(1).refine(maxUtf8Bytes(200_000)).optional(),
  })
  .strict();

export const acceptedMailResponseSchema = z
  .object({
    messageId: z.string().regex(/^dfmail_[0-9a-f]{32}$/),
    status: z.literal('accepted'),
    requestId: z.string().uuid(),
  })
  .strict();

export type SendMailBody = z.infer<typeof sendMailBodySchema>;
export type AcceptedMailResponse = z.infer<typeof acceptedMailResponseSchema>;
