import { z } from 'zod';

/** Cross-process shared permissions and update status for the desktop interface. */
/** Permission status. The desktop version displays it as a first-level status, rather than waiting for a user to fail a button press before indicating an issue. */
export const PERMISSION_STATE_SCHEMA = z
  .object({
    accessibility: z.boolean(),
    microphone: z.enum(['granted', 'denied', 'restricted', 'not-determined']),
    keyMonitorRunning: z.boolean(),
  })
  .strict();
export type PermissionState = z.infer<typeof PERMISSION_STATE_SCHEMA>;

/** Update status. The desktop and setup interfaces share the same shape. */
export const UPDATE_STATE_SCHEMA = z
  .object({
    status: z.enum([
      'idle',
      'checking',
      'available',
      'downloading',
      'downloaded',
      'installing',
      'up-to-date',
      'error',
    ]),
    currentVersion: z.string(),
    latestVersion: z.string().nullable(),
    percent: z.number().int().min(0).max(100),
    message: z.string().nullable(),
  })
  .strict();
export type UpdateState = z.infer<typeof UPDATE_STATE_SCHEMA>;
