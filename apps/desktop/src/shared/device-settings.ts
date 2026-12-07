import { DISPLAY_LOCALE_SCHEMA } from '@pressay/contracts';
import { z } from 'zod';

import { DEFAULT_VOICE_SHORTCUT, SHORTCUT_BINDING_SCHEMA } from './shortcuts.ts';

export const DEFAULT_MUTE_BACKGROUND_AUDIO = true;

/** Set device fields that are explicitly exposed for IPC. These fields are projected by the schema when reading, and only these keys are allowed when writing. */
export const DESKTOP_DEVICE_SETTINGS_SCHEMA = z.object({
  localeOverride: DISPLAY_LOCALE_SCHEMA.nullable(),
  onboardingStep: z.number().int().nonnegative(),
  onboardingOwnerId: z.string().min(1).nullable(),
  voiceShortcut: SHORTCUT_BINDING_SCHEMA,
  translationShortcut: SHORTCUT_BINDING_SCHEMA.nullable(),
  commandShortcut: SHORTCUT_BINDING_SCHEMA.nullable(),
  microphoneDeviceId: z.string().nullable(),
  interactionSounds: z.boolean(),
  muteBackgroundAudio: z.boolean(),
  launchAtLogin: z.boolean(),
  showInDock: z.boolean(),
  lastSeenProductUpdateRevision: z.string().min(1).nullable(),
});

export type DesktopDeviceSettings = z.infer<typeof DESKTOP_DEVICE_SETTINGS_SCHEMA>;

export const DEFAULT_DESKTOP_DEVICE_SETTINGS: DesktopDeviceSettings = {
  localeOverride: null,
  onboardingStep: 0,
  onboardingOwnerId: null,
  voiceShortcut: DEFAULT_VOICE_SHORTCUT,
  translationShortcut: null,
  commandShortcut: null,
  microphoneDeviceId: null,
  interactionSounds: true,
  muteBackgroundAudio: DEFAULT_MUTE_BACKGROUND_AUDIO,
  launchAtLogin: true,
  showInDock: true,
  lastSeenProductUpdateRevision: null,
};
