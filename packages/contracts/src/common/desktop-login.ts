import { z } from 'zod';
/** Public correlation value. It cannot authenticate a request or issue a ticket. */
export const WEBSITE_LOGIN_RECEIPT_HEADER = 'x-pressay-login-receipt';
export const WEBSITE_LOGIN_RECEIPT_SCHEMA = z.string().regex(/^[a-f0-9]{64}$/u);
/** The app has three entry points on the first screen; the app sends the fragment to the website through the handover page, and the website directly accesses the corresponding steps based on this. */
export const DESKTOP_LOGIN_METHOD_SCHEMA = z.enum(['google', 'apple', 'email']);
export type DesktopLoginMethod = z.infer<typeof DESKTOP_LOGIN_METHOD_SCHEMA>;
/** Short-term handover context in the website tab, excluding verifier, tickets, or sessions. */
export const DESKTOP_LOGIN_CONTEXT_SCHEMA = z
  .object({
    flow: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
    expires: z.number().int().nonnegative(),
    /** Login method on the first screen of the app; used only once for the initial login. */
    method: DESKTOP_LOGIN_METHOD_SCHEMA.optional(),
    /** Older pages also set this on redirects. Only a matching receipt confirms the new login. */
    fresh: z.literal(true).optional(),
    loginReceipt: WEBSITE_LOGIN_RECEIPT_SCHEMA.optional(),
  })
  .strict();
export type DesktopLoginContext = z.infer<typeof DESKTOP_LOGIN_CONTEXT_SCHEMA>;
