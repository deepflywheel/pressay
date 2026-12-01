import { z } from 'zod';

import {
  AUTH_SESSION_SCHEMA,
  AUTH_USER_SCHEMA,
  DEFAULT_MY_PREFERENCES,
  DISPLAY_LOCALE_SCHEMA,
  MY_PREFERENCES_SCHEMA,
  UPDATE_MY_PREFERENCES_REQUEST_SCHEMA,
  type MyPreferences,
} from '@pressay/contracts';
import { VOCABULARY_TERM_SCHEMA } from '@pressay/contracts';

/**
 * Shape of local file (storage, strictly aligned).
 *
 * Persistent schema is never strict: each field in the object file is independent `.catch(defaultValue)`; if one field fails, only it defaults.
 * Unknown fields are passed through `.passthrough()`. The entire content is retained as it was originally written. This represents the current data ownership boundary for multiple writers.
 * No commitment to downgrade installation or compatibility with historical versions.
 * "Not selected" is represented as null, without a separate boolean flag.
 */

// MARK: auth.json

/** Device-level, only session and userId are stored; email, display name, and preferences are not included here. The credentials file cannot be read, so it is deleted directly. */
export const AUTH_FILE_SCHEMA = z
  .object({
    session: AUTH_SESSION_SCHEMA,
    userId: z.guid(),
  })
  .passthrough();
export type AuthFile = z.infer<typeof AUTH_FILE_SCHEMA>;

// MARK: accounts/<userId>/account.json

/**
 * Preferences in the cache are set by field by default: The wire schema cannot have a catch, so a copy is generated here.
 * The field set is the same as MY_PREFERENCES, tested and pinned by files-doc.
 * spokenLanguages retains the original array; the default behavior for an empty list is to parse only when creating recognition tasks.
 */
const CACHED_PREFERENCES_SCHEMA = z.object(
  Object.fromEntries(
    Object.entries(MY_PREFERENCES_SCHEMA.shape).map(([key, schema]) => [
      key,
      (schema as z.ZodTypeAny).catch(DEFAULT_MY_PREFERENCES[key as keyof MyPreferences]),
    ]),
  ) as { [K in keyof MyPreferences]: z.ZodCatch<z.ZodType<MyPreferences[K]>> },
);

/**
 * Local cache of account identity and preferences: `GET /v1/me` and PATCH acknowledgment are saved as is.
 * `user` Unreadable, resulting in complete corruption—caching without an identity is meaningless; `preferences` Default values are used for fields when they exist.
 * `preferences` Can be omitted: The login form only requires the identity information. Omission indicates that there is no server-side confirmation yet.
 * Readers are treated as null—it is possible to set default values, but actions such as compression and deletion must not be performed.
 */
export const ACCOUNT_FILE_SCHEMA = z
  .object({
    user: AUTH_USER_SCHEMA,
    encryptionPublicKey: z.string().optional().catch(undefined),
    preferences: CACHED_PREFERENCES_SCHEMA.optional(),
    /**
     * Local modifications not yet confirmed by the server: Write these local changes here and they will take effect immediately. Once the PATCH is successful, they will be cleared.
     * The pending status remains covering the receipt when it arrives. The entire invalid shape is rolled back to empty—it is just in the pending queue.
     */
    pendingPatch: UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.shape.body.strip().catch({}).optional(),
  })
  .passthrough();
export type AccountFile = z.infer<typeof ACCOUNT_FILE_SCHEMA>;

// MARK: device.json

/** Manually selected interface language on the local machine; null means following the system (the localization rules). */
export const LOCALE_OVERRIDE_SCHEMA = DISPLAY_LOCALE_SCHEMA.nullable().catch(null);

/** The latest confirmation of the current quota period by the same device; higher levels can still appear. */
export const QUOTA_NOTICE_ACKNOWLEDGMENT_SCHEMA = z
  .object({
    /** device.json: Retained across logouts; it is necessary to include the owner to prevent A from overwriting B's read status within the same UTC period. */
    ownerId: z.string().min(1),
    periodEndsAt: z.string().datetime(),
    level: z.enum(['low', 'exhausted']),
  })
  .nullable()
  .catch(null);

/** Mobile device-level preferences. `keyboards` Parsed line by line to the mobile directory module. It is guaranteed to be an array here. */
export const MOBILE_DEVICE_FILE_SCHEMA = z
  .object({
    localeOverride: LOCALE_OVERRIDE_SCHEMA,
    quotaNoticeAcknowledgment: QUOTA_NOTICE_ACKNOWLEDGMENT_SCHEMA,
    /** The boot progress on this device; the boot includes enabling device actions such as the keyboard, so it is at the device level. */
    onboardingStep: z.number().int().nonnegative().catch(0),
    /** Which account is the progress for: changed account (recreated with the same email after deleting the old one), not using someone else's progress. null indicates that the old version has no assigned progress. */
    onboardingOwnerId: z.string().min(1).nullable().catch(null),
    /** Accounts that have agreed to data transmission on this device; if the current account is not among them, the consent page will be displayed first. When the quota is full, the earliest account will be removed. */
    consentOwnerIds: z.array(z.string()).max(64).catch([]),
    /** Only the most recently agreed account is recorded in the old version: read-only compatibility is treated as already in `consentOwnerIds`. The new version no longer records it. */
    consentOwnerId: z.string().nullable().catch(null),
    keyboardHaptics: z.boolean().catch(true),
    keyboards: z.array(z.unknown()).catch([]),
    keyboardsOptedOut: z.array(z.string()).max(24).catch([]),
    knownKeyboardIds: z.array(z.string()).max(64).catch([]),
    desktopBannerDismissed: z.boolean().catch(false),
  })
  .passthrough();
export type MobileDeviceFile = z.infer<typeof MOBILE_DEVICE_FILE_SCHEMA>;
export const DEFAULT_MOBILE_DEVICE_FILE: MobileDeviceFile = MOBILE_DEVICE_FILE_SCHEMA.parse({});

// MARK: keyboard.json (Only for mobile devices, keyboard extension / IME input)

export const KEYBOARD_FILE_SCHEMA = z
  .object({
    selectedKeyboardId: z.string().nullable().catch(null),
    voiceKeyHintSeen: z.boolean().catch(false),
    /** Extend the fully accessible state seen last time; null indicates that the extension has not occurred yet. */
    fullAccessGranted: z.boolean().nullable().catch(null),
    lastSeenAt: z.string().datetime().nullable().catch(null),
  })
  .passthrough();
export type KeyboardFile = z.infer<typeof KEYBOARD_FILE_SCHEMA>;
export const DEFAULT_KEYBOARD_FILE: KeyboardFile = KEYBOARD_FILE_SCHEMA.parse({});

// MARK: accounts/<userId>/vocabulary.json (only for mobile app derivatives)

export const VOCABULARY_FILE_SCHEMA = z
  .object({
    /**
     * The host app uses an injection table written by `selectVocabularyInjection`. The keyboard only serves as a read-only interface for this table.
     * The shape matches the `VOCABULARY_TERM` on the wire—the same dictionary is consumed by two paths (HTTP and local file).
     * Making them different shapes means providing a separate parsing solution for the keyboard and the host app.
     * Line-by-line analysis, bad lines discarded: The entire `.catch([])` will change "there is one bad line" to "there is not a single word".
     * The keyboard side's performance was simply a failure of the dictionary, with no error messages indicating the true cause.
     */
    vocabulary: z.array(z.unknown()).transform((rows) =>
      rows.flatMap((row) => {
        const parsed = VOCABULARY_TERM_SCHEMA.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      }),
    ),
  })
  .passthrough();
export type VocabularyFile = z.infer<typeof VOCABULARY_FILE_SCHEMA>;
