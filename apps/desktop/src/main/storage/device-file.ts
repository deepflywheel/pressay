import { z } from 'zod';
import { LOCALE_OVERRIDE_SCHEMA, QUOTA_NOTICE_ACKNOWLEDGMENT_SCHEMA } from '@pressay/local-storage';
import { DEFAULT_MUTE_BACKGROUND_AUDIO } from '../../shared/device-settings.js';
import { DEFAULT_VOICE_SHORTCUT, SHORTCUT_BINDING_SCHEMA } from '../../shared/shortcuts.js';

/** Desktop device-level preferences: Only hardware and system integration remain. */
export const DESKTOP_DEVICE_FILE_SCHEMA = z
  .object({
    localeOverride: LOCALE_OVERRIDE_SCHEMA,
    quotaNoticeAcknowledgment: QUOTA_NOTICE_ACKNOWLEDGMENT_SCHEMA,
    /** The boot progress on this device; the boot includes actions such as granting permissions, so it is at the device level. */
    onboardingStep: z.number().int().nonnegative().catch(0),
    /** Which account is the progress for: changed account (recreated with the same email after deleting the old one), not using someone else's progress. null indicates that the old version has no assigned progress. */
    onboardingOwnerId: z.string().min(1).nullable().catch(null),
    onboardingFlowVersion: z.number().int().nonnegative().catch(0),
    /** Unique global binding for oral input; platform validation is performed by the desktop during reading. Invalidations are returned to the platform's default settings. Only the shape is guaranteed here. */
    voiceShortcut: SHORTCUT_BINDING_SCHEMA.catch(DEFAULT_VOICE_SHORTCUT),
    translationShortcut: SHORTCUT_BINDING_SCHEMA.nullable().catch(null),
    commandShortcut: SHORTCUT_BINDING_SCHEMA.nullable().catch(null),
    /** Specify the deviceId of the microphone; null indicates following the system default. */
    microphoneDeviceId: z.string().nullable().catch(null),
    interactionSounds: z.boolean().catch(true),
    muteBackgroundAudio: z.boolean().catch(DEFAULT_MUTE_BACKGROUND_AUDIO),
    launchAtLogin: z.boolean().catch(true),
    showInDock: z.boolean().catch(true),
    alwaysShowFloatingBar: z.boolean().catch(true),
    /** Readed product update major version; only stored as major.minor. */
    lastSeenProductUpdateRevision: z.string().min(1).nullable().catch(null),
    lastSeenProductUpdate: z
      .string()
      .regex(/^\d+\.\d+$/u)
      .nullable()
      .catch(null),
  })
  .passthrough();
export type DesktopDeviceFile = z.infer<typeof DESKTOP_DEVICE_FILE_SCHEMA>;
export const DEFAULT_DESKTOP_DEVICE_FILE: DesktopDeviceFile = DESKTOP_DEVICE_FILE_SCHEMA.parse({});
