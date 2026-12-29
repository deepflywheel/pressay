import { SHORTCUT_KEY_SCHEMA } from './shortcuts.js';
import { z } from 'zod';

/**
 * Floating bar prompt.
 *
 * This is the most important teaching interface of the product. Reason: Pressay usually does not have windows.
 * The sole interface between the user and the software is that pill—misusing the shortcut key, having the microphone occupied by another application.
 * Network is down, text cannot be written, these can only be mentioned here.
 * Without it, failure becomes "no response at all", and this is the most discouraging type of failure.
 *
 * The fact owner is the product behavior.
 * This file contains its projections: hierarchy, lifecycle, duration of stay, and semantic levels, all registered here with IDs.
 */

/**
 * Semantic gear. This is the only set available for the entire product.
 *
 * There were two systems: the prompt center used tip/info/warning/error, while another system used status bits such as success/info/error.
 * The cost of having two systems coexisting is not the difficulty of naming them, but the fact that the same thing is described as having different severity on two different surfaces.
 * And success exists only in one of these sets—the prompt center simply cannot say 'success'.
 * Tips and info have been merged in this version: the only difference was the opacity of 40% and 70% with a 8px dot.
 * The user cannot distinguish without a reference, which is equivalent to an additional level without any presented differences in enumeration.
 */
export const ALERT_LEVEL_SCHEMA = z.enum(['neutral', 'success', 'warning', 'danger']);
export type AlertLevel = z.infer<typeof ALERT_LEVEL_SCHEMA>;

/**
 * Concurrent level. At any given time, only one prompt is visible; those who fail are judged according to these four categories.
 *
 * `receipt` is intentionally placed above `blocking`: The reply is a response to the actions just completed by the user, temporary and inevitably disappearing.
 * The blocking state persists, allowing waiting for several seconds. Conversely, if a permanent alarm is placed, the backfill will be permanently delayed.
 * The previous version `quotaExhausted` was like this: the quota cycle was already reset, and the banners were still hanging.
 * And it permanently suppressed this receipt with 75 points, so that every time the user spoke, they would only see that old lie.
 */
export const ALERT_TIER_SCHEMA = z.enum(['receipt', 'blocking', 'ambient', 'teaching']);
export type AlertTier = z.infer<typeof ALERT_TIER_SCHEMA>;

/** Level order, with smaller levels displayed first; receipts follow a FIFO within the same level, and others follow later in the same level. */
export const ALERT_TIER_ORDER: Record<AlertTier, number> = {
  receipt: 0,
  blocking: 1,
  ambient: 2,
  teaching: 3,
};

/**
 * Lifecycle ownership. `run` will be cleared during the next oral confirmation, and `ambient` will only be cleared by its own release condition.
 *
 * Tier and scope are two dimensions: Tier answers "who shows first", while scope answers "when it disappears".
 * In the previous version, there was only 'scope', so the rendering layer used it to partially answer the third question 'prompting whether to replace the entire capsule'.
 * Press the button again to reapply the progress-based organization feature. The 1.6-second prompt for organization has been completely replaced and re-enabled.
 */
export const ALERT_SCOPE_SCHEMA = z.enum(['run', 'ambient']);
export type AlertScope = z.infer<typeof ALERT_SCOPE_SCHEMA>;

/**
 * Duration of stay. Only three levels are available; no arbitrary values can be set within these levels.
 *
 * In the previous version, there were eight magic numbers: 1.6 / 2.4 / 3 / 3.2 / 4 / 5 / 6 / 8 seconds, with no reconciliation in any of them.
 */
export const ALERT_DURATION_SCHEMA = z.enum(['glance', 'read', 'persistent']);
export type AlertDuration = z.infer<typeof ALERT_DURATION_SCHEMA>;

/**
 * The actual milliseconds for the three stages. `persistent` There is no duration—it disappears based on the removal of conditions, not based on timing.
 *
 * The timing starts from the moment the screen appears, not from the construction phase: The hint that has been suppressed has not yet been spoken, and one should not waste their own life.
 */
export const ALERT_DURATION_MS: Record<Exclude<AlertDuration, 'persistent'>, number> = {
  glance: 2_400,
  read: 5_000,
};

/** Actionable prompts that can be clicked. The rendering layer recognizes these identifiers, and the specific actions are executed by the main process. */
export const ALERT_ACTION_SCHEMA = z.enum([
  'open-accessibility-settings',
  'open-microphone-settings',
  'open-network-settings',
  'choose-microphone',
  'open-account',
  'open-pro-pricing',
  'sign-in',
  'install-update',
  // Failure of delivery with two levels of respective actions.
  'copy-again',
  'copy-to-clipboard',
  // Abrupt deletion of the step reachable on the acknowledgment. The deletion applies to the line frozen on this acknowledgment, not to the opened history page.
  'delete-run',
  'undo-learning',
  'retry-speech',
  'cancel-speech',
  'view-recording',
]);
export type AlertAction = z.infer<typeof ALERT_ACTION_SCHEMA>;

/**
 * Hint ID. Consolidate them all in one place, so that "what situations will trigger the action" can be easily identified.
 * The newly discovered prompts scattered everywhere will eventually conflict with each other.
 */
export const ALERT_IDS = {
  // Permission
  accessibilityRequired: 'permission.accessibility',
  microphoneRequired: 'permission.microphone',
  microphoneBusy: 'permission.microphone-busy',

  // Network and Services
  offline: 'network.offline',
  signedOut: 'auth.signed-out',
  quotaLow: 'quota.low',
  quotaExhausted: 'quota.exhausted',

  // Results within one run
  keptInHistory: 'run.kept-in-history',
  retrySpeech: 'run.retry-speech',
  failed: 'run.failed',
  // No accessibility permissions, unable to determine the input field without speaking, separate from run.failed: it is not a failure, but the product refuses to record here.
  // The rejection of the secure input field itself is silent, with no feedback.
  voiceBlocked: 'run.voice-blocked',
  finishing: 'run.finishing',
  // Cut-off vs. delivery of original words: The execution continues as usual, but the user is informed of what is missing.
  truncated: 'run.truncated',
  rawDelivered: 'run.raw-delivered',
  speechResumed: 'run.speech-resumed',
  // Provider flow disconnected for more than the threshold and still not connected: Proceed to connection, termination, or end of run.
  speechReconnecting: 'run.speech-reconnecting',
  speechFallback: 'run.speech-fallback',

  // Two-level delivery failure
  injectFallback: 'delivery.clipboard-fallback',
  deliveryBlocked: 'delivery.blocked',

  // Update
  updateReady: 'update.ready',

  // Website reminder: A confirmation receipt indicating successful redemption and the account is in the Pro tier, along with a receipt for the ticket expiration.
  proActivated: 'account.pro-activated',
  handoffExpired: 'account.handoff-expired',

  learning: 'dictionary.learned',

  // teaching
  idleTip: 'teach.idle',
  holdHint: 'teach.hold-hint',
} as const;

export type AlertId = (typeof ALERT_IDS)[keyof typeof ALERT_IDS];

/**
 * Hint: id is a closed set, not any string.
 *
 * When written in `z.string()` format, there is no machine guarantee between the registration form and this enumeration: adding a new id without registering it.
 * The runtime behavior is "the constructor is created, but it is always placed at the end and never visible" — no errors, no failures, just not appearing at all.
 * After the harvest enumeration, any unregistered items will be red during compilation.
 */
export const ALERT_ID_SCHEMA = z.enum(Object.values(ALERT_IDS) as [AlertId, ...AlertId[]]);

/**
 * Four fixed attributes for each prompt.
 *
 * These four are **identities** of prompts, not free to be called at different code paths: the same prompt can appear in different code paths.
 * Displaying with different severities and durations, the user will see two different prompts.
 * Therefore, they are registered here once by id, and `show()` does not accept these four parameters.
 */
export interface AlertSpec {
  readonly tier: AlertTier;
  readonly scope: AlertScope;
  readonly duration: AlertDuration;
  readonly level: AlertLevel;
}

/**
 * Hint registration form. `satisfies` ensures that missed registrations are compiler errors, while also retaining the literal level of each entry.
 * Enable `PersistentAlertId` to derive from this table—otherwise, the duration will be extended into a union.
 * What is "resident" can only be determined by human reading, and the release conditions cannot be enforced during compilation.
 */
export const ALERT_SPECS = {
  // —— Blockage: The product is currently unavailable, requiring state recovery to resolve. ——
  [ALERT_IDS.accessibilityRequired]: {
    tier: 'blocking',
    scope: 'ambient',
    duration: 'persistent',
    level: 'danger',
  },
  [ALERT_IDS.microphoneRequired]: {
    tier: 'blocking',
    scope: 'ambient',
    duration: 'persistent',
    level: 'danger',
  },
  [ALERT_IDS.signedOut]: {
    tier: 'blocking',
    scope: 'ambient',
    duration: 'persistent',
    level: 'warning',
  },
  [ALERT_IDS.offline]: {
    tier: 'blocking',
    scope: 'run',
    duration: 'persistent',
    level: 'warning',
  },
  [ALERT_IDS.speechFallback]: {
    tier: 'blocking',
    scope: 'run',
    duration: 'persistent',
    level: 'neutral',
  },
  [ALERT_IDS.speechReconnecting]: {
    tier: 'blocking',
    scope: 'run',
    duration: 'persistent',
    level: 'warning',
  },
  [ALERT_IDS.quotaExhausted]: {
    tier: 'blocking',
    scope: 'ambient',
    duration: 'persistent',
    level: 'warning',
  },

  // —— This reply: response to the user's just-completed action ——
  [ALERT_IDS.learning]: { tier: 'receipt', scope: 'ambient', duration: 'read', level: 'success' },
  [ALERT_IDS.injectFallback]: {
    // Resident: Users need to switch windows to find the cursor, and it's entirely possible to lose the clipboard in the process. "Recopy" must always be available.
    tier: 'receipt',
    scope: 'run',
    duration: 'persistent',
    level: 'warning',
  },
  [ALERT_IDS.deliveryBlocked]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'persistent',
    level: 'danger',
  },
  [ALERT_IDS.keptInHistory]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'neutral',
  },
  [ALERT_IDS.retrySpeech]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'persistent',
    level: 'warning',
  },
  [ALERT_IDS.failed]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'danger',
  },
  [ALERT_IDS.microphoneBusy]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'danger',
  },
  [ALERT_IDS.voiceBlocked]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'warning',
  },
  [ALERT_IDS.finishing]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'glance',
    level: 'neutral',
  },
  [ALERT_IDS.truncated]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'warning',
  },
  [ALERT_IDS.rawDelivered]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'warning',
  },
  [ALERT_IDS.speechResumed]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'warning',
  },
  // Two receipts summoned from the website: One for reading, no actions.
  [ALERT_IDS.proActivated]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'success',
  },
  [ALERT_IDS.handoffExpired]: {
    tier: 'receipt',
    scope: 'run',
    duration: 'read',
    level: 'warning',
  },

  // —— Environment status: Not blocking, but users should be aware of it ——
  [ALERT_IDS.quotaLow]: {
    tier: 'ambient',
    scope: 'ambient',
    duration: 'read',
    level: 'warning',
  },
  [ALERT_IDS.updateReady]: {
    tier: 'ambient',
    scope: 'ambient',
    duration: 'persistent',
    level: 'neutral',
  },

  // —— Teaching: Can be discarded at any time ——
  [ALERT_IDS.idleTip]: {
    tier: 'teaching',
    scope: 'ambient',
    duration: 'read',
    level: 'neutral',
  },
  // Long-press prompt: During the instructional file reading, lifting the binding key will cancel the action in advance.
  [ALERT_IDS.holdHint]: {
    tier: 'teaching',
    scope: 'ambient',
    duration: 'read',
    level: 'neutral',
  },
} satisfies Record<AlertId, AlertSpec>;

/** In the registration form, the IDs with a duration of `persistent` are derived from this form rather than manually maintaining a second list. */
export type PersistentAlertId = {
  [K in AlertId]: (typeof ALERT_SPECS)[K]['duration'] extends 'persistent' ? K : never;
}[AlertId];

/** Trigger for removing persistent prompts. Language-neutral and closed set: it is a criterion, not a description for humans to read. */
export type AlertDismissalTrigger =
  /** Reported facts are automatically restored (permission granted, online recovery, quota reset). */
  | 'state-recovered'
  /** User clicks "Yes". */
  | 'user-dismissed'
  /** Next T_confirm run scope clearance. */
  | 'run-scope-cleared'
  /** Account owner change, the status of the old account is no longer valid. */
  | 'owner-changed'
  /** Users accepted the actions suggested by the prompt (installing updates, switching to clipboard). */
  | 'action-accepted';

/**
 * Trigger for releasing each persistent prompt.
 *
 * The registration is for the answer to the question "Who will revoke it?" If you cannot answer, it means it will be restored to its original state even before any action is taken.
 * Continue lying and keep occupying the visible space. `Record<PersistentAlertId, …>` Add a permanent entry.
 * Hinting without registering triggers results in a compilation error—previously this was only handled through comments and manual review.
 *
 * The value represents a closed set enumeration, rather than plain text. Plain text cannot be asserted as such, and will be treated as text waiting to be translated by the local translation system.
 * The enumeration can directly determine that "each one contains user-dismissed", that is, all the feedback "persistent prompts can be closed by the user".
 */
export const PERSISTENT_ALERT_DISMISSAL: Record<
  PersistentAlertId,
  readonly AlertDismissalTrigger[]
> = {
  [ALERT_IDS.accessibilityRequired]: ['state-recovered', 'user-dismissed'],
  [ALERT_IDS.microphoneRequired]: ['state-recovered', 'user-dismissed'],
  [ALERT_IDS.signedOut]: ['state-recovered', 'user-dismissed'],
  [ALERT_IDS.offline]: ['state-recovered', 'run-scope-cleared', 'user-dismissed'],
  [ALERT_IDS.speechReconnecting]: ['state-recovered', 'run-scope-cleared', 'user-dismissed'],
  [ALERT_IDS.speechFallback]: ['state-recovered', 'run-scope-cleared', 'user-dismissed'],
  [ALERT_IDS.quotaExhausted]: ['state-recovered', 'owner-changed', 'user-dismissed'],
  [ALERT_IDS.retrySpeech]: ['run-scope-cleared', 'action-accepted', 'user-dismissed'],
  [ALERT_IDS.injectFallback]: ['run-scope-cleared', 'user-dismissed'],
  [ALERT_IDS.deliveryBlocked]: ['run-scope-cleared', 'action-accepted', 'user-dismissed'],
  [ALERT_IDS.updateReady]: ['state-recovered', 'action-accepted', 'user-dismissed'],
};

/**
 * The copy parameters must also remain language-neutral.
 *
 * Ordinary strings only carry non-translatable facts such as product names and version numbers; dates, lists, and shortcut keys retain their structure.
 * Formatted by the rendering process in the current interface language. If the main process converts them to "August 25th" first.
 * "Flywheel, Prise" or "Right Alt" - Natural language still only changes a field through the IPC.
 */
export const ALERT_MESSAGE_VALUE_SCHEMA = z.union([
  z.string(),
  z.number(),
  z.object({ kind: z.literal('date-time'), value: z.string().datetime() }).strict(),
  z.object({ kind: z.literal('list'), items: z.array(z.string()) }).strict(),
  z.object({ kind: z.literal('shortcut'), keys: z.array(SHORTCUT_KEY_SCHEMA).min(1) }).strict(),
]);
export type AlertMessageValue = z.infer<typeof ALERT_MESSAGE_VALUE_SCHEMA>;

/** The semantic key must contain at least one namespace. This check ensures that natural language is not disguised as `key`. */
export const ALERT_MESSAGE_KEY_SCHEMA = z
  .string()
  .regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/u);

export const ALERT_MESSAGE_SCHEMA = z
  .object({
    key: ALERT_MESSAGE_KEY_SCHEMA,
    values: z.record(z.string(), ALERT_MESSAGE_VALUE_SCHEMA).optional(),
  })
  .strict();
export type AlertMessage = z.infer<typeof ALERT_MESSAGE_SCHEMA>;

export const FLOATING_BAR_ALERT_SCHEMA = z
  .object({
    /** Each post generates a new instance; actions and close requests must return this token. */
    instanceId: z.string().min(1),
    id: ALERT_ID_SCHEMA,
    title: ALERT_MESSAGE_SCHEMA,
    description: ALERT_MESSAGE_SCHEMA.optional(),
    /**
     * At most one active case. The close function in the upper right corner is provided unconditionally by the rendering layer and does not occupy this slot.
     * In the previous version, the close button was bound to `actions.length > 0`, resulting in the only permanent prompt for zero actions.
     * It has become the only non-interactive bubble in the entire product.
     */
    actions: z
      .array(z.object({ labelKey: ALERT_MESSAGE_KEY_SCHEMA, action: ALERT_ACTION_SCHEMA }).strict())
      .max(1)
      .default([]),
    /**
     * User content text: When the command mode cannot be saved, the result is something that the user has never seen before.
     * The content must be fully visible in the notification. It is a parameter, not text, and is sent to the notification window via typed IPC.
     * No logging, diagnostics, or product events; the upper limits and contract revisions share the same text limits.
     */
    body: z.string().min(1).max(20_000).optional(),
    /**
     * Presentation Form: `result` is a notification that carries the results of the command pattern.
     * Left mark on the top bar, close to the right; middle text; one "Copy" mark on the bottom right. No title or description text.
     * Default derived status card or light receipt from content: icon, title, description, actions, and close button in the top right corner.
     */
    presentation: z.enum(['result']).optional(),
    /**
     * "Result notification: 'Copy' completed: The button itself has become a ticked 'Copied'. There isn't much on the interface."
     * After a short time, the entire notification disappeared on its own.
     */
    copied: z.boolean().optional(),
    /** This instance replication failed. The original card provided feedback and allows for retrying. */
    copyFailed: z.boolean().optional(),
    /** This instance action failed; only semantic key was passed. */
    actionError: ALERT_MESSAGE_SCHEMA.optional(),
  })
  .strict();

export type FloatingBarAlert = z.infer<typeof FLOATING_BAR_ALERT_SCHEMA>;

/** Take the registration item from this hint. id is a closed set, so it will not return undefined here. */
export function alertSpec(id: AlertId): AlertSpec {
  return ALERT_SPECS[id];
}

/** Should this prompt disappear over time? The persistent ones are triggered by conditions being met, not by timing. */
export function alertDurationMs(id: AlertId): number | null {
  const { duration } = ALERT_SPECS[id];
  return duration === 'persistent' ? null : ALERT_DURATION_MS[duration];
}

/** Desktop failure notifications use operational context to avoid reusing common API errors or fictional content that is not retained. */
export const RUN_FAILURE_COPY = {
  'error.dev_speech_not_configured': {
    title: 'error.dev_speech_not_configured',
    description: 'alert.dev_speech_config_body',
  },
  'alert.mic_busy_title': {
    title: 'alert.failure_mic_busy_title',
    description: 'alert.failure_mic_busy_body',
  },
  'alert.microphone_title': {
    title: 'alert.failure_microphone_title',
    description: 'alert.failure_microphone_body',
  },
  'alert.microphone_missing_title': {
    title: 'alert.failure_microphone_missing_title',
    description: 'alert.failure_microphone_missing_body',
  },
  'alert.capture_failed_title': {
    title: 'alert.failure_capture_failed_title',
    description: 'alert.failure_capture_failed_body',
  },
  'alert.recording_failed_title': {
    title: 'alert.failure_recording_failed_title',
    description: 'alert.failure_recording_failed_body',
  },
  'error.network': {
    title: 'alert.failure_network_title',
    description: 'alert.failure_network_body',
  },
  'error.quota_exhausted': {
    title: 'alert.failure_quota_exhausted_title',
    description: 'alert.failure_quota_exhausted_body',
  },
  'error.unauthorized': {
    title: 'alert.failure_unauthorized_title',
    description: 'alert.failure_unauthorized_body',
  },
  'error.rate_limited': {
    title: 'alert.failure_rate_limited_title',
    description: 'alert.failure_rate_limited_body',
  },
  'error.unavailable': {
    title: 'alert.failure_unavailable_title',
    description: 'alert.failure_unavailable_body',
  },
  'error.command_instruction_unclear': {
    title: 'alert.failure_command_instruction_unclear_title',
    description: 'alert.failure_command_instruction_unclear_body',
  },
  'error.invalid_request': {
    title: 'alert.failure_invalid_request_title',
    description: 'alert.failure_invalid_request_body',
  },
  'error.speech_unavailable': {
    title: 'alert.failure_speech_unavailable_title',
    description: 'alert.failure_speech_unavailable_body',
  },
} as const;
