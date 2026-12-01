import { z } from 'zod';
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
    /** Login was successfully completed during this process. Now, you can return to the transfer page and sign in to the app directly, without having to wait for “Pressay” to open. */
    fresh: z.literal(true).optional(),
  })
  .strict();
export type DesktopLoginContext = z.infer<typeof DESKTOP_LOGIN_CONTEXT_SCHEMA>;
