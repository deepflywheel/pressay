import {
  SpeechError,
  type SpeechClientGrant,
  type SpeechStream,
  type SpeechStreamSummary,
} from '@deepflywheel/speech/client-node';
import type { WebContents } from 'electron';
import { createPcmSpeechStream } from '@pressay/speech-client';

import type { SpeechHostEvent } from '../../shared/ipc-contract.js';
import { recordSpeechConnectFailed } from '../telemetry/activity-events.js';
import { createRecordingEncoder } from '../audio/recording-audio.js';
import {
  resolveSpeechStreamConnector,
  type SpeechStreamConnector,
} from './speech-stream-connector.js';

import { startAttempt, type SpeechAttempt } from '../diagnostics/speech-trace.js';

interface ActiveStream {
  readonly receipt: {
    summary?: SpeechStreamSummary;
    partialCount: number;
    acceptedBytes: number;
    gap: boolean;
  };
  readonly attempt?: SpeechAttempt;
  readonly ownerId: number;
  readonly owner: WebContents;
  readonly onOwnerDestroyed: () => void;
  readonly stream: SpeechStream;
}

/**
 * Real-time connection failed: The stream terminated abnormally, and the provider did not return any identification or progress messages.
 * Neither readiness nor the first frame is a clear boundary: the connection sends cached audio as soon as it is opened.redentials, balance, and concurrent requests often arrive later than the first frame.
 * Active termination (cancelation, switching, clearing, owner destruction), normal conclusion, timeout during conclusion, and local encoding failures are not reasons for disconnection from the provider.
 */
function isConnectFailure(summary: SpeechStreamSummary, providerResponded: boolean): boolean {
  if (providerResponded) return false;
  if (summary.reason !== 'error' && summary.reason !== 'closed') return false;
  return summary.errorCode !== 'audio_encoding_failed';
}

interface StagedGrant {
  readonly grant: SpeechClientGrant;
  readonly expiryTimer: NodeJS.Timeout;
}

/** Electron Main is the only provider of connections to the host on the Desktop; it does not persistently store grants, audio, or text. */
export class SpeechStreamHost {
  private readonly stagedGrants = new Map<string, StagedGrant>();
  private readonly activeStreams = new Map<string, ActiveStream>();

  constructor(private readonly connect: SpeechStreamConnector = resolveSpeechStreamConnector()) {}

  stageGrant(runId: string, grant: SpeechClientGrant): void {
    const previous = this.stagedGrants.get(runId);
    if (previous) clearTimeout(previous.expiryTimer);
    const delay = Math.min(0x7fffffff, Math.max(0, Date.parse(grant.expiresAt) - Date.now()));
    const expiryTimer = setTimeout(() => this.stagedGrants.delete(runId), delay);
    expiryTimer.unref();
    this.stagedGrants.set(runId, { grant, expiryTimer });
  }

  async open(
    owner: WebContents,
    request: {
      readonly runId: string;
      readonly sampleRateHz: number;
      readonly languageHints: readonly string[];
      readonly terms: readonly string[];
    },
  ): Promise<{ supportsAudioProgress: boolean }> {
    const staged = this.stagedGrants.get(request.runId);
    if (!staged || Date.parse(staged.grant.expiresAt) <= Date.now()) {
      if (staged) {
        clearTimeout(staged.expiryTimer);
        this.stagedGrants.delete(request.runId);
      }
      throw new SpeechError('invalid_grant', '语音连接授权不存在、已过期或已消费', false);
    }
    this.stagedGrants.delete(request.runId);
    clearTimeout(staged.expiryTimer);
    const grant = staged.grant;
    const attempt = startAttempt(request.runId, 'realtime', grant.provider);
    this.abort(request.runId);

    const onOwnerDestroyed = (): void => this.abort(request.runId, owner.id);
    const emit = (event: SpeechHostEvent): void => {
      if (
        this.activeStreams.get(request.runId)?.onOwnerDestroyed === onOwnerDestroyed &&
        !owner.isDestroyed()
      )
        owner.send('voice:speech-event', event);
    };
    // Has the connection attempt received any identification or progress messages from the provider? Subsequent failures are due to disconnection, not inability to connect.
    let providerResponded = false;
    const receipt: ActiveStream['receipt'] = { partialCount: 0, acceptedBytes: 0, gap: false };
    let sequence = 0;
    const emitFromProvider = (event: SpeechHostEvent): void => {
      if (attempt && !providerResponded) attempt.mark({ firstResponseMs: attempt.ms() });
      if (attempt && event.type === 'audio_progress')
        attempt.mark({
          lastProgressMs: attempt.ms(),
          processedMs: Math.max(0, Math.round(event.processedAudioMs)),
        });
      if (event.type === 'partial') receipt.partialCount++;
      providerResponded = true;
      emit(event);
    };
    const stream: SpeechStream = createPcmSpeechStream(
      {
        grant,
        sampleRateHz: request.sampleRateHz,
        languageHints: request.languageHints,
        languageHintsStrict: false,
        context: { terms: request.terms },
        handlers: {
          onAudioProgress: (event) =>
            emitFromProvider({ runId: request.runId, type: 'audio_progress', ...event }),
          onPartial: (event) =>
            emitFromProvider({
              runId: request.runId,
              type: 'partial',
              ...event,
              sequence: ++sequence,
            }),
          onFinal: (event) =>
            emitFromProvider({
              runId: request.runId,
              type: 'final',
              ...event,
              sequence: ++sequence,
            }),
          onError: (error) =>
            emit({
              runId: request.runId,
              type: 'error',
              code: error.code,
              retryable: error.retryable,
            }),
          onEnd: (summary) => {
            receipt.summary = summary;
            if (summary.errorCode) attempt?.failed({ code: summary.errorCode });
            attempt?.end(
              summary.reason === 'finalized'
                ? undefined
                : summary.reason === 'finish_timeout'
                  ? 'timeout'
                  : summary.reason === 'aborted'
                    ? 'cancelled'
                    : 'closed',
            );
            emit({
              runId: request.runId,
              type: 'end',
              summary: {
                event: 'speech_end',
                ...(summary.errorCode ? { errorCode: summary.errorCode } : {}),
                reason: summary.reason,
                durationMs: summary.durationMs,
                audioBytes: summary.audioBytes,
                finalCount: summary.finalCount,
              },
            });
            // onEnd: Each stream is processed exactly once, so each connection attempt handles at most one stream; no waiting is involved, and retries by the backup provider are not delayed.
            if (isConnectFailure(summary, providerResponded))
              void recordSpeechConnectFailed(grant.provider, summary.errorCode);
            if (this.activeStreams.get(request.runId)?.stream === stream) {
              owner.removeListener('destroyed', onOwnerDestroyed);
              this.activeStreams.delete(request.runId);
            }
          },
        },
      },
      (options) => (attempt ? attempt.run(() => this.connect(options)) : this.connect(options)),
      () => createRecordingEncoder({ realtime: true }),
    );
    owner.once('destroyed', onOwnerDestroyed);
    this.activeStreams.set(request.runId, {
      attempt,
      receipt,
      ownerId: owner.id,
      owner,
      onOwnerDestroyed,
      stream,
    });
    try {
      await stream.ready;
      attempt?.mark({ readyMs: attempt.ms(), stage: 'stream' });
      return { supportsAudioProgress: stream.supportsAudioProgress };
    } catch (error) {
      attempt?.failed(error);
      attempt?.end('unknown');
      if (this.activeStreams.get(request.runId)?.stream === stream) {
        owner.removeListener('destroyed', onOwnerDestroyed);
        this.activeStreams.delete(request.runId);
      }
      stream.abort();
      throw error;
    }
  }

  sendAudio(ownerId: number, runId: string, frame: Uint8Array, offset?: number): boolean {
    const active = this.activeStreams.get(runId);
    if (active?.ownerId !== ownerId) return false;
    if (offset !== undefined && offset !== active.receipt.acceptedBytes) {
      active.receipt.gap = true;
      return false;
    }
    const sent = active.stream.sendAudio(frame);
    if (sent) active.receipt.acceptedBytes += frame.byteLength;
    else active.receipt.gap = true;
    if (sent && active.attempt && active.attempt.row.firstAudioMs === undefined)
      active.attempt.mark({ firstAudioMs: active.attempt.ms() });
    return sent;
  }

  // onEnd removes the active stream before finish resolves. Keep its per-stream
  // receipt across that boundary, including the actual accepted PCM byte count.
  async finishWithReceipt(ownerId: number, runId: string, timeoutMs: number) {
    const active = this.activeStreams.get(runId);
    if (!active || active.ownerId !== ownerId) return 'closed' as const;
    const result = await this.finish(ownerId, runId, timeoutMs);
    if (result === 'closed') return result;
    if (active.receipt.gap) return 'incomplete' as const;
    const { summary, partialCount } = active.receipt;
    if (summary?.reason !== (result === 'timeout' ? 'finish_timeout' : 'finalized'))
      return 'incomplete' as const;
    return { result, audioBytes: summary.audioBytes, finalCount: summary.finalCount, partialCount };
  }

  finish(ownerId: number, runId: string, timeoutMs: number) {
    const active = this.activeStreams.get(runId);
    if (!active || active.ownerId !== ownerId) return Promise.resolve('closed' as const);
    active.attempt?.mark({ finishMs: active.attempt.ms(), stage: 'finish' });
    return active.stream.finish(timeoutMs);
  }

  /**
   * auth Unbinding with overall cleanup: Here, the owner is WebContents, not the account.
   * Aborting item by item won't stop the situation where "the window is still alive and the account has been changed" — all channel and temporary authorization are invalidated.
   */
  abortAll(): void {
    for (const [runId, staged] of [...this.stagedGrants]) {
      clearTimeout(staged.expiryTimer);
      this.stagedGrants.delete(runId);
    }
    for (const runId of [...this.activeStreams.keys()]) this.abort(runId);
  }

  abort(runId: string, ownerId?: number): void {
    // Main: The clearance must also revoke any unconsummated authorizations to prevent late IPC reconnection.
    if (ownerId === undefined) {
      const staged = this.stagedGrants.get(runId);
      if (staged) clearTimeout(staged.expiryTimer);
      this.stagedGrants.delete(runId);
    }
    const active = this.activeStreams.get(runId);
    if (!active || (ownerId !== undefined && active.ownerId !== ownerId)) return;
    this.activeStreams.delete(runId);
    active.owner.removeListener('destroyed', active.onOwnerDestroyed);
    active.attempt?.end('cancelled');
    active.stream.abort();
  }
}

export const speechStreamHost = new SpeechStreamHost();
