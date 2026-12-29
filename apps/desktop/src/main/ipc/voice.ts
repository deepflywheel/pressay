import { SpeechError } from '@deepflywheel/speech/client';
import {
  DICTIONARY_INJECTION_LIMIT,
  DICTIONARY_MANUAL_TERM_MAX_LENGTH,
  SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS,
  SPEECH_PROVIDER_SCHEMA,
} from '@pressay/contracts';
import { ipcMain } from 'electron';
import { z } from 'zod';

import type { SendChannel } from '../../shared/ipc-channels.js';
import type { VoiceCaptureTiming, VoiceDeviceLiveReason } from '../../shared/ipc-contract.js';
import { reportAudioInputs } from '../audio/audio-inputs.js';
import { recordingStore } from '../storage/recording-store.js';
import { shortcutEngine } from '../shortcuts/shortcut-runtime.js';
import { fileRecovery } from '../voice/file-recovery.js';
import { speechStreamHost } from '../voice/speech-stream-host.js';
import { voiceRunController } from '../voice/voice-run-controller.js';
import { windowManager } from '../windows/window-manager.js';
import type { RegisterInvokeHandler } from './register.js';

import { requireHub } from './senders.js';
import {
  VOICE_FAILURE_KIND_SCHEMA,
  VOICE_RECOVERY_SNAPSHOT_SCHEMA,
  VOICE_RUN_ID_SCHEMA,
  VOICE_RUN_RESULT_SCHEMA,
  VOICE_RUNTIME_DIAGNOSTIC_SCHEMA,
} from './voice-report-schemas.js';

const forcedStopReasonSchema = z.enum(['speech_stream_lost', 'speech_finish_failed']);

export function registerVoiceHandlers(handle: RegisterInvokeHandler): void {
  handle('translation-setup:get', (event) =>
    windowManager.isTranslationSetup(event.sender)
      ? voiceRunController.translationSetup.snapshot()
      : null,
  );
  handle('translation-setup:select', (event, requestId: unknown, language: unknown) => {
    if (!windowManager.isTranslationSetup(event.sender) || typeof requestId !== 'string') {
      return { ok: false, reason: 'expired' };
    }
    return voiceRunController.translationSetup.select(requestId, language);
  });
  handle('translation-setup:cancel', (event, requestId: unknown) => {
    if (windowManager.isTranslationSetup(event.sender) && typeof requestId === 'string') {
      voiceRunController.translationSetup.cancel(requestId);
    }
  });

  handle('recordings:list', ({ sender }) => {
    requireHub(sender);
    return recordingStore.list();
  });
  handle('recordings:list-playable', (event) => {
    requireHub(event.sender);
    return recordingStore.listPlayable();
  });
  handle('recordings:recover', (_event, id: unknown, retry?: unknown) =>
    fileRecovery.recoverForHistory(z.guid().parse(id), retry === true),
  );
  handle('recordings:remove', ({ sender }, id: unknown) => {
    requireHub(sender);
    return fileRecovery.remove(z.guid().parse(id));
  });
  handle(
    'voice:recording-seal',
    (event, id: unknown, complete: unknown, frames: unknown, samples: unknown) => {
      if (!windowManager.isAudio(event.sender)) return;
      const recordingId = z.guid().parse(id);
      const discarded = recordingStore.isRetentionDisabled(recordingId);
      const manifest = recordingStore.seal(recordingId, z.boolean().parse(complete), {
        frames: z.number().int().nonnegative().parse(frames),
        samples: z.number().int().nonnegative().parse(samples),
      });
      if (complete && manifest?.state !== 'sealed' && !discarded)
        throw new Error('Recording seal failed');
    },
  );
  handle('voice:file-cancel', (event, id: unknown) => {
    if (!windowManager.isAudio(event.sender)) return;
    return voiceRunController.cancelFileRecovery(z.guid().parse(id));
  });
  handle('voice:file-prepare', (event, id: unknown) => {
    if (!windowManager.isAudio(event.sender)) return null;
    return voiceRunController.prepareFileRecovery(z.guid().parse(id));
  });
  handle(
    'voice:file-retry',
    (event, id: unknown) =>
      windowManager.isAudio(event.sender) && voiceRunController.retryFile(z.guid().parse(id)),
  );
  handle('voice:file-recover', (event, id: unknown) => {
    if (!windowManager.isAudio(event.sender)) return null;
    return voiceRunController.recoverFile(z.guid().parse(id));
  });
  handle('voice:capture-clock', (event, id: unknown) =>
    windowManager.isAudio(event.sender) && typeof id === 'string'
      ? voiceRunController.captureClock(id)
      : null,
  );
  handle('voice:recording-audio', (event, id: unknown, sequence: unknown, frame: unknown) => {
    const state = voiceRunController.getState();
    if (
      !windowManager.isAudio(event.sender) ||
      typeof id !== 'string' ||
      state.runId !== id ||
      !state.confirmed ||
      typeof sequence !== 'number' ||
      !Number.isSafeInteger(sequence) ||
      !(frame instanceof Uint8Array) ||
      frame.byteLength > 64 * 1_024
    )
      return;
    try {
      recordingStore.append(id, sequence, frame);
    } catch {
      voiceRunController.reportFailure(
        id,
        'recording persistence failed',
        false,
        'recording_failed',
      );
      throw new Error('Recording persistence failed');
    }
  });
  recordingStore.off('changed', broadcastRecordingsChanged);
  recordingStore.on('changed', broadcastRecordingsChanged);

  handle('voice:open-channel', (_event, rawAvoidProvider: unknown) =>
    voiceRunController.openChannelForRenderer(
      SPEECH_PROVIDER_SCHEMA.optional().parse(rawAvoidProvider),
    ),
  );
  handle('voice:reconnect-channel', (_event, rawRunId: unknown) =>
    voiceRunController.reconnectChannel(z.string().min(1).max(64).parse(rawRunId)),
  );
  handle('voice:speech-open', (event, rawRequest: unknown) => {
    const request = z
      .object({
        runId: z.string().min(1).max(64),
        sampleRateHz: z.number().int().min(8_000).max(48_000),
        languageHints: z.array(z.string().min(1).max(35)).max(8),
        // Upper limit direct reference injection: Hardcode a value of 200 here. The day the constant is changed will result in a validation error during runtime.
        terms: z
          .array(z.string().min(1).max(DICTIONARY_MANUAL_TERM_MAX_LENGTH))
          .max(DICTIONARY_INJECTION_LIMIT),
      })
      .strict()
      .parse(rawRequest);
    return speechStreamHost.open(event.sender, request).catch((error: unknown) => {
      if (error instanceof SpeechError) return { errorCode: error.code };
      throw error;
    });
  });
  handle('voice:speech-finish', (event, rawRunId: unknown, rawTimeoutMs: unknown) => {
    const runId = z.string().min(1).max(64).parse(rawRunId);
    const timeoutMs = z
      .number()
      .int()
      .positive()
      .max(SPEECH_FALLBACK_MAX_REALTIME_WAIT_MS)
      .parse(rawTimeoutMs);
    return speechStreamHost.finishWithReceipt(event.sender.id, runId, timeoutMs);
  });
  handle('voice:select-translation-language', (event, runId: unknown, language: unknown) => {
    if (!windowManager.isCapsule(event.sender) || typeof runId !== 'string') return false;
    return voiceRunController.selectTranslationLanguage(runId, language);
  });
  handle('voice:get-state', () => voiceRunController.getState());

  ipcMain.on('voice:speech-audio', (event, runId: string, rawFrame: unknown, offset: number) => {
    if (
      typeof runId !== 'string' ||
      runId.length < 1 ||
      runId.length > 64 ||
      !(rawFrame instanceof Uint8Array) ||
      rawFrame.byteLength < 1 ||
      rawFrame.byteLength > 64 * 1_024 ||
      rawFrame.byteLength % 2 !== 0 ||
      !Number.isSafeInteger(offset)
    )
      return;
    if (
      speechStreamHost.sendAudio(
        event.sender.id,
        runId,
        new Uint8Array(rawFrame.buffer, rawFrame.byteOffset, rawFrame.byteLength),
        offset,
      )
    ) {
      voiceRunController.reportFirstAudioFrame(runId);
    }
  });
  ipcMain.on('voice:speech-abort', (event, runId: unknown) => {
    if (typeof runId === 'string' && runId.length >= 1 && runId.length <= 64) {
      speechStreamHost.abort(runId, event.sender.id);
    }
  });

  ipcMain.on('audio:report-inputs', ({ sender }, devices: unknown) => {
    if (windowManager.isAudio(sender)) reportAudioInputs(devices);
  });

  const onRunReport = (
    channel: SendChannel,
    report: (runId: string, ...args: unknown[]) => void,
  ): void => {
    ipcMain.on(channel, ({ sender }, rawRunId: unknown, ...args: unknown[]) => {
      if (!windowManager.isAudio(sender)) return;
      const runId = VOICE_RUN_ID_SCHEMA.safeParse(rawRunId);
      if (runId.success) report(runId.data, ...args);
    });
  };
  onRunReport('voice:context-request', (runId) => void voiceRunController.supplementContext(runId));
  onRunReport('voice:report-capturing', (runId, timing) =>
    voiceRunController.reportCapturing(runId, sanitizeCaptureTiming(timing)),
  );
  onRunReport('voice:report-transcript', (runId, text) => {
    if (typeof text === 'string') voiceRunController.reportTranscript(runId, text);
  });
  onRunReport('voice:report-sentence', (runId) => voiceRunController.reportSentence(runId));
  onRunReport('voice:report-refining', (runId) => voiceRunController.reportRefining(runId));
  onRunReport('voice:report-asr-finished', (runId) => voiceRunController.reportAsrFinished(runId));
  onRunReport('voice:report-forced-stop', (runId, rawReason) => {
    const reason = forcedStopReasonSchema.safeParse(rawReason);
    if (reason.success) voiceRunController.reportForcedStop(runId, reason.data);
  });
  onRunReport('voice:report-failure', (runId, diagnostic, retryable, rawKind) => {
    const kind = VOICE_FAILURE_KIND_SCHEMA.safeParse(rawKind);
    if (kind.success && typeof diagnostic === 'string' && typeof retryable === 'boolean') {
      voiceRunController.reportFailure(runId, diagnostic, retryable, kind.data);
    }
  });
  onRunReport('voice:report-runtime', (runId, rawDiagnostic) => {
    const diagnostic = VOICE_RUNTIME_DIAGNOSTIC_SCHEMA.safeParse(rawDiagnostic);
    if (diagnostic.success) voiceRunController.reportRuntime(runId, diagnostic.data);
  });
  ipcMain.on('voice:report-recovery', ({ sender }, snapshot: unknown) => {
    if (!windowManager.isAudio(sender)) return;
    const parsed = VOICE_RECOVERY_SNAPSHOT_SCHEMA.safeParse(snapshot);
    if (parsed.success) voiceRunController.reportRecovery(parsed.data);
  });
  ipcMain.on('voice:report-result', ({ sender }, payload: unknown) => {
    if (!windowManager.isAudio(sender)) return;
    const parsed = VOICE_RUN_RESULT_SCHEMA.safeParse(payload);
    if (parsed.success) voiceRunController.reportResult(parsed.data);
  });
  ipcMain.on('voice:stop', () => {
    // The engine can only hold unconfirmed candidates; clear it first, as the stop of the run is always determined by the controller.
    if (shortcutEngine.isActive) shortcutEngine.finishFromUi();
    voiceRunController.stop();
  });
  // Explicit cancellation: When the gesture is still in progress, let the engine converge first, and the remaining semantics are attributed to abortActiveTasks.
  ipcMain.on('voice:cancel', () => {
    if (shortcutEngine.isActive) shortcutEngine.cancelFromUi();
    voiceRunController.abortActiveTasks();
  });
}

/** The rendering layer's segmentation duration only accepts finite non-negative values; abnormal inputs are treated as missing. */
const DEVICE_LIVE_REASONS: ReadonlySet<unknown> = new Set<VoiceDeviceLiveReason>([
  'startup_mute',
  'immediate',
  'real_signal',
  'timeout',
  'stopped',
]);

function sanitizeCaptureTiming(value: unknown): VoiceCaptureTiming | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { micOpenMs, firstSampleMs, deviceLiveMs, liveReason, trimmedMs } = value as Record<
    string,
    unknown
  >;
  const ms = (raw: unknown): number | undefined =>
    typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : undefined;
  const open = ms(micOpenMs),
    first = ms(firstSampleMs);
  if (open === undefined || first === undefined) return undefined;
  const live = ms(deviceLiveMs),
    trimmed = ms(trimmedMs);
  return {
    micOpenMs: open,
    firstSampleMs: first,
    ...(live !== undefined && trimmed !== undefined && DEVICE_LIVE_REASONS.has(liveReason)
      ? { deviceLiveMs: live, liveReason: liveReason as VoiceDeviceLiveReason, trimmedMs: trimmed }
      : {}),
  };
}

function broadcastRecordingsChanged(): void {
  windowManager.broadcast('recordings:changed');
}
