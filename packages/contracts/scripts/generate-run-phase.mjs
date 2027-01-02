import { readFile, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The only source of truth for the run phase.
 *
 * The product documentation is referenced in the generated file's factual source description below; this section provides machine-readable definitions.
 * Contract package test verification generator, `apps/mobile/tests/generated/run-phase-native.test.ts` verification of native copies.
 *
 * The reason for generating Swift and Kotlin instead of hand-written code for each platform: desktop, iOS keyboard extensions, and Android IME
 * Previously, there was a set of phase vocabulary (6 / 9 / no enumeration), with three sets of names that were not aligned with each other, and no mechanism in place.
 * It is possible to find omissions in the corrections. The generated copy makes the principle of "same semantics across all ends" a compile-time fact.
 */
const PHASES = [
  {
    name: 'idle',
    label: 'Idle',
    doc: 'No active run. The capsule and editor toolbar remain in their initial state.',
  },
  {
    name: 'preparing',
    label: 'Preparing',
    doc: 'Local capture can accept audio from `T_press`. Keep the recording surface collapsed until the first valid sample arrives.',
  },
  {
    name: 'sustained',
    label: 'Sustained dictation',
    doc: 'Recording starts at `T_speak` and stops on the next tap. The UI must show how to stop.',
  },
  {
    name: 'refining',
    label: 'Refining',
    doc: 'From `T_stop`, wait for audio to drain, full ASR, and any necessary refinement until the result is finalized. Explicit cancellation ends the run immediately.',
  },
  {
    name: 'succeeded',
    label: 'Succeeded',
    doc: 'The result has been written to the target or is available in the editor. Show a brief acknowledgment, then return to idle automatically.',
  },
  {
    name: 'failed',
    label: 'Failed',
    doc: 'The run cannot continue. Stay in this phase until the user acts or the notice dismisses itself, then return to idle.',
  },
];

/**
 * Legal migration. `preparing → idle` is a candidate silent termination; `refining → idle` is an empty final draft.
 * `sustained → idle` is an immediate settlement that is actively terminated; normal stops will always transition to `refining`.
 * Return to standby mode only when the full ASR is successful and there is no text. Historically, `listening` (stop when released) follows the semantics of long pressing.
 * Full-stack elimination and removal, with only `sustained` remaining in the recording phase.
 */
const TRANSITIONS = {
  idle: ['preparing'],
  preparing: ['sustained', 'refining', 'failed', 'idle'],
  sustained: ['refining', 'failed', 'idle'],
  refining: ['succeeded', 'failed', 'idle'],
  succeeded: ['idle'],
  failed: ['idle'],
};

/** Unique machine fact source for recording duration across terminals. */
const MAX_RUN_MS = 9 * 60_000;
/** The only place where network degradation adjustable parameters can be assigned values; all runtimes only consume the generated projections. */
const SPEECH_FALLBACK = {
  maxPendingChunks: 2,
  chunkMs: 3_000,
  baseDelayMs: 1_000,
  waitNoticeMs: 2_000,
  terminalTimeoutMs: 20_000,
  automaticAsrMs: 15_000,
  reviewNoticeMs: 5_000,
  fileGrantTimeoutMs: 10_000,
  fileRequestTimeoutMs: 40_000,
};
/**
 * Realtime ticket (POST /v1/speech/runs) budget, shared by every client.
 * One stuck request must not cost the whole run its realtime path: when no answer has arrived after
 * `hedgeDelayMs`, the client sends the same request again (same `requestId`, so the server replays or joins the
 * one issuance instead of granting twice) and takes whichever answers first. All attempts share the one
 * `timeoutMs` budget counted from the first send.
 * Raising `maxAttempts` also needs a migration widening the `client_events.realtime_grant_attempts` check
 * (server migrations, `0107_realtime_grant_wait`); the event schema and clients follow this value.
 */
const SPEECH_TICKET = {
  connectTimeoutMs: 10_000,
  sonioxPrimaryConnectTimeoutMs: 2_000,
  providerCooldownMs: 60_000,
  accountWarmMs: 15_000,
  timeoutMs: 10_000,
  hedgeDelayMs: 2_500,
  maxAttempts: 3,
};
/**
 * Continued client budget. Not a wire field, but the three values must be the same:
 * How long can it continue after stopping, how long does it take for the provider flow to become permanent, and the sequence for ticket exchange and refund.
 * The hint threshold is set after the third evasive attempt (0.5+1+2 seconds) fails: previously, it was mostly just a jitters.
 */
const SPEECH_CONTINUITY = {
  reconnectAfterStopBudgetMs: 8_000,
  streamReconnectNoticeMs: 5_000,
  reconnectBackoffMs: [500, 1_000, 2_000, 4_000, 5_000],
};
const SEGMENTED_SPEECH_TIMING = {
  SHORT_RECORDING_MS: 10_000,
  SHORT_ASR_MS: SPEECH_FALLBACK.automaticAsrMs,
  LONG_ASR_MS: SPEECH_FALLBACK.automaticAsrMs,
  REFINE_TIMEOUT_MS: 8_000,
};
const SPEECH_TIMING = {
  warningAtMs: MAX_RUN_MS - 60_000,
  urgentCountdownMs: 10_000,
  maxRunMs: MAX_RUN_MS,
};
/**
 * Command mode limits shared by every client. The instruction and selection limits are counted in UTF-16 code
 * units (the instruction after trimming); the client request timeout stays above the server execution hard limit
 * (`COMMAND_EXECUTION_TIMEOUT_MS`, 25 s) so the server answers first.
 */
const COMMAND_LIMITS = {
  beforeMaxLength: 2000,
  afterMaxLength: 1000,
  instructionMaxLength: 500,
  textMaxLength: 20_000,
  requestTimeoutMs: 30_000,
};
/** Input is 16 kHz, 16-bit mono; the output of libopusfile is fixed at 48 kHz. */
const RECORDING_LIMITS = {
  maxSamples: (MAX_RUN_MS / 1_000) * 16_000,
  maxDecodedSamples: (MAX_RUN_MS / 1_000) * 48_000,
};
const MAX_PCM_BYTES = RECORDING_LIMITS.maxSamples * 2;
const MAX_AUDIO_BYTES = MAX_PCM_BYTES + 44;

const names = PHASES.map((phase) => phase.name);
const unknown = Object.entries(TRANSITIONS)
  .flatMap(([from, to]) => [from, ...to])
  .filter((name) => !names.includes(name));
if (unknown.length > 0) throw new Error(`迁移表引用了未定义的相位：${unknown.join(', ')}`);

const BANNER = 'Generated by packages/contracts/scripts/generate-run-phase.mjs. Do not edit.';
const OWNER = 'Generated from the shared run-phase model in the contracts package.';

function swiftCase(phase) {
  return `  /// ${phase.label}: ${phase.doc.replaceAll('`', '')}\n  case ${phase.name}`;
}

function kotlinCase(phase) {
  return `  /** ${phase.label}: ${phase.doc.replaceAll('`', '')} */\n  ${phase.name.toUpperCase()}("${phase.name}"),`;
}

const typescript = `/* ${BANNER} */
/* ${OWNER} */
export const RUN_PHASES = ${JSON.stringify(names, null, 2)} as const;

export const RUN_PHASE_TRANSITIONS = ${JSON.stringify(TRANSITIONS, null, 2)} as const;

export const SPEECH_FALLBACK = ${JSON.stringify(SPEECH_FALLBACK, null, 2)} as const;

export const SPEECH_TICKET = ${JSON.stringify(SPEECH_TICKET, null, 2)} as const;

export const SPEECH_FLOW_RECONNECT_AFTER_STOP_BUDGET_MS = ${SPEECH_CONTINUITY.reconnectAfterStopBudgetMs};
export const SPEECH_FLOW_STREAM_RECONNECT_NOTICE_MS = ${SPEECH_CONTINUITY.streamReconnectNoticeMs};
export const SPEECH_FLOW_RECONNECT_BACKOFF_MS = ${JSON.stringify(SPEECH_CONTINUITY.reconnectBackoffMs)} as const;

${Object.entries(SEGMENTED_SPEECH_TIMING)
  .map(([key, value]) => `export const SPEECH_FLOW_SEGMENTED_${key} = ${value};`)
  .join('\n')}

export const SPEECH_FLOW_WARNING_AT_MS = ${SPEECH_TIMING.warningAtMs};
export const SPEECH_FLOW_URGENT_COUNTDOWN_MS = ${SPEECH_TIMING.urgentCountdownMs};
export const SPEECH_FLOW_MAX_RUN_MS = ${SPEECH_TIMING.maxRunMs};
export const SPEECH_RECORDING_MAX_SAMPLES = ${RECORDING_LIMITS.maxSamples};
export const SPEECH_RECORDING_MAX_PCM_BYTES = ${MAX_PCM_BYTES};
export const SPEECH_RECORDING_MAX_AUDIO_BYTES = ${MAX_AUDIO_BYTES};

export const COMMAND_LIMITS = ${JSON.stringify(COMMAND_LIMITS, null, 2)} as const;
`;

const swift = `/* ${BANNER} */
/* ${OWNER} */

public enum PressayWritingWindow {
  public static let before = ${COMMAND_LIMITS.beforeMaxLength}
  public static let after = ${COMMAND_LIMITS.afterMaxLength}
}

/// The user-visible run phases. Platforms may have finer-grained internal states and must map them to these six phases.
public enum PressayRunPhase: String, CaseIterable {
${PHASES.map(swiftCase).join('\n')}

  /// Allowed transitions. An invalid transition is an implementation defect.
  public func canTransition(to next: PressayRunPhase) -> Bool {
    switch self {
${Object.entries(TRANSITIONS)
  .map(
    ([from, to]) =>
      `    case .${from}: return [${to.map((name) => `.${name}`).join(', ')}].contains(next)`,
  )
  .join('\n')}
    }
  }
}

/// Network fallback parameters defined by the generator.
public enum PressaySpeechFallback {
${Object.entries(SPEECH_FALLBACK)
  .map(([key, value]) => `  public static let ${key}: Int = ${value}`)
  .join('\n')}
}

/// Realtime ticket budget: total timeout, hedged resend delay, and attempt cap.
public enum PressaySpeechTicket {
${Object.entries(SPEECH_TICKET)
  .map(([key, value]) => `  public static let ${key}: Int = ${value}`)
  .join('\n')}
}

/// Recording duration limits shared by all four clients. Use these constants in platform code.
public enum PressaySpeechTiming {
  public static let warningAtMs: Int64 = ${SPEECH_TIMING.warningAtMs}
  public static let urgentCountdownMs: Int64 = ${SPEECH_TIMING.urgentCountdownMs}
  public static let maxRunMs: Int64 = ${SPEECH_TIMING.maxRunMs}
}

/// Recording preservation and playback limits derived from the same duration.
public enum PressayRecordingLimits {
  public static let maxSamples: Int = ${RECORDING_LIMITS.maxSamples}
  public static let maxDecodedSamples: Int = ${RECORDING_LIMITS.maxDecodedSamples}
  public static let maxAudioBytes: Int = ${MAX_AUDIO_BYTES}
}
`;

const kotlin = `/* ${BANNER} */
/* ${OWNER} */
package com.deepflywheel.pressay

/** The user-visible run phases. Platforms may have finer-grained internal states and must map them to these six phases. */
enum class PressayRunPhase(val wireValue: String) {
${PHASES.map(kotlinCase).join('\n')}
  ;

  /** Allowed transitions. An invalid transition is an implementation defect. */
  fun canTransitionTo(next: PressayRunPhase): Boolean = when (this) {
${Object.entries(TRANSITIONS)
  .map(
    ([from, to]) =>
      `    ${from.toUpperCase()} -> next in setOf(${to.map((name) => name.toUpperCase()).join(', ')})`,
  )
  .join('\n')}
  }

  companion object {
    fun fromWireValue(value: String): PressayRunPhase? = entries.firstOrNull { it.wireValue == value }
  }
}

/** Network fallback parameters defined by the generator. */
object PressaySpeechFallback {
${Object.entries(SPEECH_FALLBACK)
  .map(
    ([key, value]) =>
      `  const val ${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()} = ${value}L`,
  )
  .join('\n')}
}

/** Realtime ticket budget: total timeout, hedged resend delay, and attempt cap. */
object PressaySpeechTicket {
${Object.entries(SPEECH_TICKET)
  .map(
    ([key, value]) =>
      `  const val ${key.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()} = ${value}L`,
  )
  .join('\n')}
}

/** Client-side dictation recovery budgets defined by the generator. */
object PressaySpeechContinuity {
  const val RECONNECT_AFTER_STOP_BUDGET_MS = ${SPEECH_CONTINUITY.reconnectAfterStopBudgetMs}L
  val RECONNECT_BACKOFF_MS: List<Long> = listOf(${SPEECH_CONTINUITY.reconnectBackoffMs.map((value) => `${value}L`).join(', ')})
}

object PressaySegmentedSpeechTiming {
${Object.entries(SEGMENTED_SPEECH_TIMING)
  .map(([key, value]) => `  const val ${key} = ${value}L`)
  .join('\n')}
}

/** Recording duration limits shared by all four clients. Use these constants in platform code. */
object PressaySpeechTiming {
  const val WARNING_AT_MS = ${SPEECH_TIMING.warningAtMs}L
  const val URGENT_COUNTDOWN_MS = ${SPEECH_TIMING.urgentCountdownMs}L
  const val MAX_RUN_MS = ${SPEECH_TIMING.maxRunMs}L
}

/** Recording preservation limits derived from the same duration. */
object PressayRecordingLimits {
  const val MAX_SAMPLES = ${RECORDING_LIMITS.maxSamples}L
  const val MAX_AUDIO_BYTES = ${MAX_AUDIO_BYTES}L
}

/** Command mode limits shared by every client: UTF-16 lengths (instruction after trim) and the request timeout. */
object PressayCommandLimits {
  const val BEFORE_MAX_LENGTH = ${COMMAND_LIMITS.beforeMaxLength}
  const val AFTER_MAX_LENGTH = ${COMMAND_LIMITS.afterMaxLength}
  const val INSTRUCTION_MAX_LENGTH = ${COMMAND_LIMITS.instructionMaxLength}
  const val TEXT_MAX_LENGTH = ${COMMAND_LIMITS.textMaxLength}
  const val REQUEST_TIMEOUT_MS = ${COMMAND_LIMITS.requestTimeoutMs}L
}
`;

const c = `/* ${BANNER} */
/* ${OWNER} */
#ifndef PRESSAY_RECORDING_LIMITS_GENERATED_H
#define PRESSAY_RECORDING_LIMITS_GENERATED_H
#define PRESSAY_RECORDING_MAX_DECODED_SAMPLES ${RECORDING_LIMITS.maxDecodedSamples}
#define PRESSAY_RECORDING_MAX_AUDIO_BYTES ${MAX_AUDIO_BYTES}
#endif
`;

const constObject = (value) => `${JSON.stringify(value, null, 2)} as const`;

/**
 * HarmonyOS ArkTS copy. The hvigor project cannot import the `@pressay/contracts` workspace package, so it reads
 * this generated `.ts` module instead. It has no `@ohos` imports, which keeps it loadable by the mobile vitest suite.
 */
const arkts = `/* ${BANNER} */
/* ${OWNER} */

/** The user-visible run phases. Platforms may have finer-grained internal states and must map them to these six phases. */
export type RunPhase = ${names.map((name) => `'${name}'`).join(' | ')};

export const RUN_PHASES: readonly RunPhase[] = ${JSON.stringify(names)};

/** Allowed transitions. An invalid transition is an implementation defect. */
export const RUN_PHASE_TRANSITIONS: Readonly<Record<RunPhase, readonly RunPhase[]>> = ${JSON.stringify(TRANSITIONS, null, 2)};

export function canTransition(from: RunPhase, to: RunPhase): boolean {
  return RUN_PHASE_TRANSITIONS[from].includes(to);
}

/** Network fallback parameters defined by the generator. */
export const SPEECH_FALLBACK = ${constObject(SPEECH_FALLBACK)};

/** Realtime ticket budget: total timeout, hedged resend delay, and attempt cap. */
export const SPEECH_TICKET = ${constObject(SPEECH_TICKET)};

/** Client-side dictation recovery budgets defined by the generator. */
export const SPEECH_CONTINUITY = ${constObject(SPEECH_CONTINUITY)};

/** Segmented speech flow timing. */
export const SEGMENTED_SPEECH_TIMING = ${constObject(SEGMENTED_SPEECH_TIMING)};

/** Recording duration limits shared by all clients. Use these constants in platform code. */
export const SPEECH_TIMING = ${constObject(SPEECH_TIMING)};

/** Recording preservation limits derived from the same duration. */
export const RECORDING_LIMITS = ${constObject({ ...RECORDING_LIMITS, maxAudioBytes: MAX_AUDIO_BYTES })};

/** Command mode limits shared by every client: UTF-16 lengths (instruction after trim) and the request timeout. */
export const COMMAND_LIMITS = ${constObject(COMMAND_LIMITS)};
`;

export const nativeRunPhase = { swift, kotlin, c, arkts };

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--check'))
    throw new Error('只接受 --check');

  const target = new URL('../src/common/run-phase.generated.ts', import.meta.url);
  const current = await readFile(target, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (current !== typescript) {
    if (args[0] === '--check')
      throw new Error('TypeScript 生成常量已过期，请运行 run-phase:generate');
    await writeFile(target, typescript);
  }
}
