import type {
  VoiceChannelTicket,
  VoiceQuotaBackupStart,
  VoiceFailureKind,
  VoicePrepareRequest,
} from '../../shared/ipc-contract.js';
import { bridge } from '../shared/bridge.js';
import { getFeedbackSoundPlayer } from './feedback-sound.js';

import { AudioChannel } from './audio-channel.js';
import { startAudioInputReporting } from './audio-input-report.js';
import { emptyRunTextView, voiceRecoverySnapshot, type RunTextView } from './run-text.js';

/**
 * Sound rendering engine: Permanent, invisible, does not own product data.
 *
 * It is the host of the microphone, provider channel, and organized pipelines: the main process announces "prerecord", "start", "stop", "cancel".
 * Follow the steps and report each fact to the main process; the final state text is handed over to the main process for application delivery.
 * Here, the text is never determined where it goes. The same process also handles auditory acknowledgments and a list of audio input devices.
 * They already require an audio context that remains persistent with the process.
 *
 * Without React, without DOM: This window will never display.
 */

interface ActiveRun {
  readonly runId: string;
  channel: AudioChannel | null;
  /** Pre-recording has been initiated; connection preparation and microphone activation are proceeding simultaneously. Once confirmed, audio will be allowed to proceed. */
  preparation: Promise<AudioChannel | null>;
  connection?: Promise<void>;
  view: RunTextView;
  stopPending: boolean;
}

let active: ActiveRun | null = null;
let level = 0;
let activity = 0;
let capturing = false;

function reportCapture(nextLevel: number, nextCapturing: boolean, nextActivity = nextLevel): void {
  if (nextLevel === level && nextCapturing === capturing && nextActivity === activity) return;
  level = nextLevel;
  activity = nextActivity;
  capturing = nextCapturing;
  bridge().capsule.reportCapture({ level, activity, capturing });
}

function closeChannel(): void {
  active?.channel?.dispose();
  active = null;
  reportCapture(0, false);
}

/** `message` Only log entries are accepted (voice.reportFailure contract); the screen text is derived from the main process according to `kind`. */
function describeMicrophoneError(error: unknown): { message: string; kind: VoiceFailureKind } {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError')
    return { message: 'microphone permission denied', kind: 'microphone_denied' };
  if (name === 'NotFoundError')
    return { message: 'no microphone available', kind: 'microphone_missing' };
  if (name === 'NotReadableError') return { message: 'microphone busy', kind: 'microphone_busy' };
  return { message: 'capture failed', kind: 'capture_failed' };
}

/** Whenever the visible text on the local machine changes, freeze the latest version of the renderer first: when the renderer itself is the source of the problem, the main process still holds the text. */
function freezeRecovery(run: ActiveRun, channel: AudioChannel): void {
  bridge().voice.reportRecovery(
    voiceRecoverySnapshot(run.runId, channel.serverRunId, run.view, channel.durationMs),
  );
}

function prepareChannel(request: VoicePrepareRequest): Promise<AudioChannel | null> {
  const { runId, microphoneDeviceId } = request;
  if (active?.runId === runId) return active.preparation;

  // The stop can arrive before the asynchronous focus check ends. It is necessary to retain this opportunity when establishing a delayed sampling channel.
  // stopRequested, cannot be accidentally deleted by the regular cleanup of closeChannel.
  const stopWasRequested = active?.stopPending ?? false;
  closeChannel();
  const api = bridge();

  const run: ActiveRun = {
    runId,
    channel: null,
    preparation: Promise.resolve(null),
    view: emptyRunTextView(),
    stopPending: stopWasRequested,
  };
  // Placeholder first, then initiate: The isCurrent in the callback is subject to `active === run`. Late events that occur during the pre-recording period will be handled accordingly.
  // Separate from the events of the next run.
  active = run;
  const isCurrent = (): boolean => active === run;

  const preparation = (async (): Promise<AudioChannel | null> => {
    const channel = new AudioChannel(null, {
      onRecordingFrame: (sequence, frame) => api.voice.appendRecording(runId, sequence, frame),
      onRecordingSeal: (complete, frames, samples) =>
        api.voice.sealRecording(runId, complete, frames, samples),
      onFileRecovery: () => api.voice.recoverFile(runId),
      onFileRecoverySelected: () => api.voice.prepareFileRecovery(runId),
      onFileRecoveryCancelled: () => {
        void api.voice.cancelFileRecovery(runId);
      },
      onTranscript: (transcript) => {
        if (!isCurrent()) return;
        api.voice.reportTranscript(runId, transcript);
      },
      onStableTranscript: (transcript) => {
        if (!isCurrent()) return;
        run.view = { ...run.view, runningRaw: transcript };
        // "stable final" ensures preservation upon arrival, without relying on server-side responses; "partial" is only used for immediate transcription observation.
        freezeRecovery(run, channel);
      },
      onDraft: (snapshot) => {
        if (!isCurrent()) return;
        if (snapshot.revision > run.view.revision) {
          run.view = {
            ...run.view,
            revision: snapshot.revision,
            formattedSnapshot: snapshot.formattedText,
            acceptedRawChars: snapshot.acceptedRawChars,
            quality: snapshot.quality,
          };
          freezeRecovery(run, channel);
        }
        api.voice.reportSentence(runId);
      },
      onRefining: () => {
        api.voice.reportRefining(runId);
        reportCapture(0, capturing);
      },
      onCapturing: (timing) => {
        if (!isCurrent()) return;
        reportCapture(level, true);
        api.voice.reportCapturing(runId, timing);
      },
      onContextReady: () => api.voice.requestContextSupplement(runId),
      onRuntime: (diagnostic) => api.voice.reportRuntime(runId, diagnostic),
      onAsrFinished: () => {
        if (isCurrent()) api.voice.reportAsrFinished(runId);
      },
      onResult: (message) => {
        if (!isCurrent()) return;
        const refinedText = message.refinedText;
        // An empty final does not mean "automatically delivering raw data as a sorted result": First, freeze the existing text on the local machine.
        // Main will recover from failures; it ends silently without even generating a transcript.
        const recoverySnapshot = refinedText.trim()
          ? null
          : voiceRecoverySnapshot(runId, channel.serverRunId, run.view, channel.durationMs);
        const hasRecovery = Boolean(recoverySnapshot && recoverySnapshot.runText.trim());
        if (recoverySnapshot && hasRecovery) api.voice.reportRecovery(recoverySnapshot);
        api.voice.reportResult({
          // The reconciliation key uses the current process gesture ID; the server issues identities along with the tickets for historical tracking.
          runId,
          serverRunId: channel.serverRunId,
          transcript: run.view.runningRaw,
          refinedText,
          durationMs: channel.durationMs,
          stopSentToFinalReceivedMs: message.stopSentToFinalReceivedMs ?? null,
          stopSentAt: message.stopSentAt ?? null,
          asrFinishedAt: message.asrFinishedAt ?? null,
          finalReceivedAt: message.finalReceivedAt ?? null,
          detectedLanguage: message.detectedLanguage,
          wordCount: message.wordCount,
          quality: message.quality,
          purpose: 'dictation',
          ...(recoverySnapshot && hasRecovery ? { recoverySnapshot } : {}),
        });
        closeChannel();
      },
      onAlternateGrant: (provider) => api.voice.openChannel(provider),
      onReconnectTicket: () => api.voice.reconnectChannel(runId),
      onForcedStop: (reason) => {
        if (!isCurrent()) return;
        run.stopPending = true;
        api.voice.reportForcedStop(runId, reason);
      },
      onChannelReconnected: () => {
        if (!isCurrent()) return;
        // The newly run snapshot revision is re-counted from 1: Clear the snapshot view.
        // Leave the original text on this machine until the snapshot of the new run arrives.
        run.view = { ...emptyRunTextView(), runningRaw: run.view.runningRaw };
        freezeRecovery(run, channel);
      },
      onError: (message, retryable, kind) => {
        if (!isCurrent()) return;
        freezeRecovery(run, channel);
        api.voice.reportFailure(runId, message, retryable, kind);
        closeChannel();
      },
      onLevel: (nextLevel, nextActivity) => {
        if (isCurrent()) reportCapture(nextLevel, capturing, nextActivity);
      },
    });

    run.channel = channel;
    try {
      await channel.prepare(microphoneDeviceId);
      if (isCurrent() && run.stopPending) channel.stop();
      return channel;
    } catch (error) {
      if (isCurrent()) {
        const microphoneFailure = describeMicrophoneError(error);
        freezeRecovery(run, channel);
        api.voice.reportFailure(runId, microphoneFailure.message, false, microphoneFailure.kind);
        closeChannel();
      }
      return null;
    }
  })();

  run.preparation = preparation;
  active = run;
  return preparation;
}

async function startChannel(ticket: VoiceChannelTicket | VoiceQuotaBackupStart): Promise<void> {
  const pending = prepareChannel({
    runId: ticket.runId,
    microphoneDeviceId: ticket.microphoneDeviceId,
  });
  // prepareChannel synchronously creates a channel; executed in parallel with getUserMedia, no waiting for the first frame is allowed.
  const run = active;
  const channel = run?.channel;
  if (!channel || run.runId !== ticket.runId) return;
  if ('quotaBackup' in ticket) {
    channel.startQuotaBackup();
    return;
  }
  if (run.connection) {
    if (!ticket.preparing) channel.confirmUpload(ticket);
    return;
  }
  run.connection = channel.connect(ticket).catch(() => {
    // AudioChannel self-converges; once the candidate is discarded, it cannot be re-prepared or reconnection cannot be established.
  });
  void pending;
  await run.connection;
}

function main(): void {
  const api = bridge();
  const feedbackSoundPlayer = getFeedbackSoundPlayer();
  api.feedback.onSound((sound) => feedbackSoundPlayer.play(sound));
  api.voice.onPrepareRequested((request) => void prepareChannel(request));
  api.voice.onTranslationLanguageUpdated(({ runId, language }) => {
    if (active?.runId === runId && !active.stopPending)
      active.channel?.updateTranslationLanguage(language);
  });
  api.voice.onContextUpdated(({ runId, context }) => {
    if (active?.runId === runId && !active.stopPending) active.channel?.updateContext(context);
  });
  api.voice.onRecordingConfirmed((runId) => {
    if (active?.runId === runId) active.channel?.confirmRecording();
  });
  api.voice.onStartRequested((ticket) => void startChannel(ticket));
  api.voice.onStopRequested(() => {
    if (!active) return;
    active.stopPending = true;
    active.channel?.stop();
  });
  api.voice.onCancelRequested(() => {
    active?.channel?.cancel();
    closeChannel();
  });
  startAudioInputReporting();
}

main();
