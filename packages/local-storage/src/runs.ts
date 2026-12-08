import { z } from 'zod';

import { WIRE_CONTEXT_SCHEMA, RUN_PHASE_SCHEMA } from '@pressay/contracts';

/**
 * iOS Instant Run Directory: Each file under `runs/<requestId>/` has a writer.
 * The native Swift does not reference this package, but the file name and shape match the same shared file format.
 */

export const RUN_FILE = {
  // Keyboard extension
  request: 'request.json',
  commit: 'commit.json',
  stop: 'stop.json',
  cancel: 'cancel.json',
  // host app Writing
  phase: 'phase.json',
  live: 'live.json',
  result: 'result.json',
  abort: 'abort.json',
} as const;
export type RunFileKind = keyof typeof RUN_FILE;

export const RUN_KEYBOARD_FILES = [
  'request',
  'commit',
  'stop',
  'cancel',
] as const satisfies readonly RunFileKind[];
export const RUN_APP_FILES = [
  'phase',
  'live',
  'result',
  'abort',
] as const satisfies readonly RunFileKind[];

export const RUN_REQUEST_SCHEMA = z
  .object({
    requestId: z.string().min(1),
    /** The old request can be read, but it cannot be replayed when the account ownership is missing. */
    ownerId: z.string().min(1).optional(),
    /** Pushed-in entry: The microphone capsule is for dictation (translation also belongs to the dictation pipeline), the "Help me write" button is for commands; keyboard input, host app reads. */
    mode: z.enum(['dictation', 'command']).default('dictation'),
    /** Instruction material: `T_press` Text from the frozen selection area, only appears when mode=command and a non-empty selection is pressed; the user's text is protected, just like the sentence-by-sentence transcription. */
    selection: z.string().min(1).optional(),
    context: WIRE_CONTEXT_SCHEMA.optional(),
    /** Wall clock start time; based on this, determine whether the run has been abandoned. The mach ticks are not comparable across restarts. */
    startedAt: z.string().datetime(),
    timeSourceId: z.string(),
    pressedAtTicks: z.string(),
  })
  .passthrough();
export type RunRequest = z.infer<typeof RUN_REQUEST_SCHEMA>;

/** The commands "commit", "stop", "cancel", and "abort" are all represented by the same symbol: only the moment is recorded. */
export const RUN_MARK_SCHEMA = z
  .object({
    at: z.string().datetime(),
    atTicks: z.string().nullable().catch(null),
    /** It only appears in `commit.json`. The translation process is performed in the target language specified in `T_confirm`. By default, it uses normal oral narration. */
    outputLanguage: z.string().min(1).optional().catch(undefined),
    /**
     * Only in a command run's `commit.json` confirmed on a rewrite range (held "Help me write" key): the range of the
     * host field frozen at `T_confirm`, which replaces `request.json.selection` as the material, and which range it is.
     */
    selection: z.string().min(1).optional().catch(undefined),
    rewriteScope: z.enum(['all', 'paragraph']).optional().catch(undefined),
  })
  .passthrough();
export type RunMark = z.infer<typeof RUN_MARK_SCHEMA>;

export const RUN_PHASE_FILE_SCHEMA = z
  .object({
    phase: RUN_PHASE_SCHEMA,
    updatedAt: z.string().datetime(),
    /** Appears only after entering the duration warning phase; keyboard consumption for Live Activity, should not be used for seconds. */
    remainingMs: z.number().int().positive().optional(),
    serverRunId: z.guid().nullable().optional(),
  })
  .passthrough();
export type RunPhaseFile = z.infer<typeof RUN_PHASE_FILE_SCHEMA>;

/** Frozen sentences and unfrozen transcripts; `result.json` will be deleted upon writing, with a lifespan of no more than one run. */
export const RUN_LIVE_SCHEMA = z
  .object({
    liveText: z.string(),
    partialText: z.string(),
  })
  .passthrough();
export type RunLive = z.infer<typeof RUN_LIVE_SCHEMA>;

export const RUN_RESULT_SCHEMA = z
  .object({
    text: z.string(),
    error: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
  })
  .passthrough();
export type RunResult = z.infer<typeof RUN_RESULT_SCHEMA>;

/** Final states that exceed 10 minutes without being consumed, or directories created for more than 12 hours will be cleaned up by the host app. */
export const RUN_UNCONSUMED_SWEEP_MS = 10 * 60 * 1_000;
export const RUN_MAX_AGE_MS = 12 * 60 * 60 * 1_000;
