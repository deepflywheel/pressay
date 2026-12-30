import { segmentedSpeechRunRepository } from '../../data-access/segmented-speech-run.repository.js';
import { discardMalformedContext, openContext } from '../../platform/context-envelope.js';
import {
  SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA,
  SPEECH_FLOW_DRAFT_BATCH_LATENCY_FACTOR,
  SPEECH_FLOW_DRAFT_DEBOUNCE_MS,
  SPEECH_FLOW_DRAFT_MAX_BATCH_FLOOR_MS,
  SPEECH_FLOW_DRAFT_MAX_BATCH_MS,
  SPEECH_FLOW_DRAFT_MIN_BATCH_FLOOR_MS,
  SPEECH_FLOW_DRAFT_SPEECH_GAP_MS,
  SPEECH_FLOW_CLOSE_CODE,
  SPEECH_FLOW_MAX_RUN_MS,
  SPEECH_FLOW_FINALIZATION_GRACE_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  SPEECH_FLOW_START_TIMEOUT_MS,
  type DictationContext,
  type SpeechFlowErrorReason,
  type SpeechFlowServerMessage,
  type SpeechRunConfig,
  type SpeechProvider,
  type SpeechFileTask,
} from '@pressay/contracts';
export interface FlowTransport {
  readonly readyState: number;
  readonly OPEN: number;
  on(event: 'message', listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: 'close' | 'error', listener: () => void): unknown;
  send(data: string, callback?: (error?: Error) => void): unknown;
  close(code?: number): unknown;
}
import type { DevlogTraceContext } from '@deepflywheel/devlog';

import {
  LlmUsageAccumulator,
  recordCosts,
  recordOperationUsage,
} from '../metering/record-usage.js';
import { findSupportedSpeechProvider } from '../speech/provider-directory.js';
import type { UserAccount } from '../../data-access/user.repository.js';
import { formatDraftRevision, makeBoundedSystem, makeFullSystem } from './draft-engine.js';
import {
  recordSpeechRunTiming,
  type SpeechRunTiming,
  type SpeechRunCallTiming,
} from '../../data-access/speech-run-timing.repository.js';
import { countWords } from '@pressay/word-count';
import { captureDictationExchange } from '../../platform/capture.js';
import { assertOutboundMessage } from '../../platform/http/service-result.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { logServerEvent, runWithServerTrace } from '../../platform/logger.js';

import {
  DraftRevisionMachine,
  type DraftRevisionSnapshot,
  type DraftRevisionMachineOptions,
} from './draft-revision-machine.js';
import { SegmentedDraftMachine } from './segmented-draft-machine.js';

/** The write callback may never be triggered on a poor connection; flush can only wait briefly, and cannot reverse the session. */
const TERMINAL_FLUSH_TIMEOUT_MS = 2_000;
/** The server watchdog accommodates additional tasks beyond the recording duration limit, including connection establishment, timer drift, and ASR finalize. */
const SERVER_RUN_FINALIZATION_GRACE_MS = SPEECH_FLOW_FINALIZATION_GRACE_MS;
/** ASR does not provide audio timestamps; in such cases, the dynamic minimum duration is used as a fallback for characters. */
const DRAFT_MIN_SEMANTIC_BATCH_CHARS = 24;
/** Final cause of the failure rate described in the calculation. */
const SERVICE_FAILURE_REASONS: ReadonlySet<SpeechFlowErrorReason> = new Set([
  'upstream_unavailable',
  'internal_error',
]);

/**
 * Server shutdown and evacuation budget.
 * The `drainBudgetMs` for deployment registration is the same value. The timeout for PM2 shutdown is derived by adding a margin to it.
 */
export const SPEECH_FLOW_SHUTDOWN_DRAIN_MS = 10_000;

/** A session within the process that has not yet completed the final state or cost settlement; shutting down and clearing up is calculated based on this session. */
const liveSessions = new Set<SpeechFlowSession>();
let draining = false;

/** During the emptying period, new handshakes must be rejected: first stop receiving new tasks, then wait for ongoing tasks to reach the final state. */
export function isSpeechFlowDraining(): boolean {
  return draining;
}

/**
 * Shutdown and evacuation (see in-transit work rules): The `stop` run has been continued, organized, and delivered to `refined`.
 * The run that has not yet been `stop` concludes with a retryable error state; after the budget is exhausted, it proceeds to the final state of delivery, without immediately disconnecting.
 */
export async function drainSpeechFlowSessions(
  budgetMs = SPEECH_FLOW_SHUTDOWN_DRAIN_MS,
): Promise<void> {
  draining = true;
  const sessions = [...liveSessions];
  logServerEvent('info', {
    eventName: 'voice.flow.shutdown_drain_started',
    attrs: { live_sessions: sessions.length, budget_ms: budgetMs },
  });
  if (sessions.length === 0) return;
  let timer: NodeJS.Timeout | null = null;
  const budgetExceeded = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), budgetMs);
  });
  const drained = Promise.all(sessions.map((session) => session.drainForShutdown())).then(
    () => 'drained' as const,
  );
  const outcome = await Promise.race([drained, budgetExceeded]);
  if (timer) clearTimeout(timer);
  if (outcome === 'timeout') {
    const remaining = sessions.filter((session) => liveSessions.has(session));
    logServerEvent('warn', {
      eventName: 'voice.flow.shutdown_drain_timeout',
      attrs: { remaining_sessions: remaining.length, budget_ms: budgetMs },
    });
    await Promise.all(remaining.map((session) => session.terminateForShutdown()));
  }
  logServerEvent('info', {
    eventName: 'voice.flow.shutdown_drain_finished',
    attrs: { outcome },
  });
}

export function __resetSpeechFlowShutdownForTests(): void {
  draining = false;
  liveSessions.clear();
}

/** Reasons for batch cutting: punctuation at the end of the sentence / real pause / forced 15s cut-off / stop emptying. */
type DraftBatchBoundaryKind = 'terminal' | 'gap' | 'max_batch' | 'stop';

/** The full text of the file task is submitted by the client and frozen at the time of ticket issuance. The client cannot add ASR events to this channel. */
export interface FileSpeechInput {
  readonly taskId: string;
  readonly text: string;
  readonly durationMs: number;
  readonly canContinue: () => Promise<boolean>;
}

/**
 * One WebSocket connection = one speech run.
 *
 * Linking the connection lifecycle with the recording lifecycle eliminates the need to maintain a run state machine in the protocol.
 * The connection is active when it is open, and it ends when it is disconnected. Exception cleanup has also evolved into a close processor.
 */
export class SpeechFlowSession {
  private stopClock: number | null = null;
  private stopTiming: SpeechRunTiming | null = null;
  private modelCalls: SpeechRunCallTiming[] = [];
  private stopWaitComplete = false;
  private timingRecorded = false;
  private started = false;
  private contextUpdated = false;
  private config: (Omit<SpeechRunConfig, 'context'> & { context?: DictationContext }) | null = null;
  private startedAt = 0;
  private recordingStoppedAt: number | undefined;
  private priorityTimer: NodeJS.Timeout | undefined;
  private readonly priorityExpired = new AbortController();
  private asrDeadlineReached = false;
  private usedPendingTranscript = false;
  private timingAnchor: Promise<number> | undefined;
  private tailStartedAt: number | undefined;
  private segmentedFinishing = false;
  private settled = false;
  private maxDurationTimer: NodeJS.Timeout | null = null;
  /** The `start` connection has been successfully upgraded, but it has not been released yet. It must be terminated, otherwise it will not be timed out or released. */
  private startDeadlineTimer: NodeJS.Timeout | null = null;
  private committedTranscript = '';
  private detectedLanguage: string | null = null;
  /** The client has confirmed that the first frame of real audio is successfully connected by the provider; if this fails, this event will be triggered. */
  private asrStarted = false;
  /** The first frame is connected by the provider and accepted by the server wall clock; the cost duration of the unfinished run starts from here. */
  private asrStartedAt: number | null = null;

  /** After the final state is sent, intermediate snapshots will no longer be published. */
  private terminalStarted = false;
  private cancelled = false;
  /** Hard batch limit for continuous speech, not reset by partial updates. */
  private draftMaxBatchTimer: NodeJS.Timeout | null = null;
  /** Unique Raw/Formatted owner; internal patches are never sent to clients. */
  private draftMachine: DraftRevisionMachine | SegmentedDraftMachine | null = null;
  /** Merge the provider's fragmented final results according to real speech pauses, maintaining the exact character order. */
  private draftRawBuffer = '';
  /** The end point of the recent stable final on the audio timeline; the event arrival clock should not replace it. */
  private lastDraftFinalEndMs: number | null = null;
  /** The first final audio start point in the current buffer; the batch with half-residuals does not have a reliable start point. */
  private draftBatchStartMs: number | null = null;
  /** The minimum dynamic duration for pauses and splits is determined based on actual measurements during limited context scenarios. The range is constrained to [2s, 5s]. */
  private draftFloorMs = SPEECH_FLOW_DRAFT_MIN_BATCH_FLOOR_MS;
  private boundedLatencyEmaMs: number | null = null;
  /** The cumulative LLM usage for each model throughout the entire run is recorded when the operation is completed. */
  private readonly llmUsage = new LlmUsageAccumulator();
  private readonly pendingModelWork = new Set<Promise<unknown>>();
  private readonly modelAbort = new AbortController();
  private costSettlement: Promise<void> | null = null;
  /** Both the final state and cost settlement are completed; then shut down and evacuate for both. */
  private resolveDisposed: () => void = () => {};
  private readonly disposed = new Promise<void>((resolve) => {
    this.resolveDisposed = resolve;
  });

  constructor(
    private readonly socket: FlowTransport,
    /** Identity issued by the server when creating a run; settlement primary key, no longer declared by the client in the start. */
    private readonly runId: string,
    private readonly user: UserAccount,
    private readonly provider: SpeechProvider | SpeechFileTask['provider'],
    private readonly traceContext: DevlogTraceContext | null = null,
    private readonly fileInput?: FileSpeechInput,
    private readonly realtime?: {
      periodStart: string;
      rootRunId: string;
      flow?: 'segmented' | undefined;
    },
    private readonly contextPrivateKey?: string | null,
  ) {
    liveSessions.add(this);
    socket.on('message', (data, isBinary) => {
      runWithServerTrace(this.traceContext, () => this.handleMessage(data as Buffer, isBinary));
    });
    socket.on('close', () =>
      runWithServerTrace(this.traceContext, () => {
        void this.handleTransportTermination();
      }),
    );
    socket.on('error', () =>
      runWithServerTrace(this.traceContext, () => {
        void this.handleTransportTermination();
      }),
    );
    this.startDeadlineTimer = setTimeout(() => {
      runWithServerTrace(this.traceContext, () => {
        if (!this.started) void this.fail('invalid_message', '未在时限内收到 start', false);
      });
    }, SPEECH_FLOW_START_TIMEOUT_MS);
  }

  private send(message: SpeechFlowServerMessage): void {
    assertOutboundMessage(SPEECH_FLOW_SERVER_MESSAGE_SCHEMA, message, `ws ${message.type}`);
    if (this.socket.readyState === this.socket.OPEN) {
      this.socket.send(JSON.stringify(message));
    }
  }

  /**
   * The last line of defense for asynchronous message processing: unexpected exceptions were previously unhandled—connections were not closed.
   * The client will never reach the final state. Here, the stack is terminated uniformly with `internal`, and errors are handled as errors, while upstream issues are handled upstream.
   */
  private guard(operation: Promise<void>): void {
    operation.catch((error: unknown) => {
      logServerEvent('error', {
        eventName: 'voice.flow.unhandled_error',
        operationId: this.runId,
        error,
      });
      if (this.segmentedFinishing && !this.terminalStarted && !this.cancelled) this.settled = false;
      void this.fail('internal_error', '服务端内部错误', true);
    });
  }

  /**
   * Shutdown and evacuation: The runs that have been `stop` have entered the settled state and continue to deliver the results; the runs that are still being transcribed do not have deliverables.
   * Organize the final state, conclude with a retryable error, and the formed text is retained by the client with a termination.
   */
  drainForShutdown(): Promise<void> {
    if (!this.settled) {
      // Termination caused by release and restart is not a failure, and does not count towards the stated failure rate.
      void this.fail('upstream_unavailable', '服务端正在重启，请重试', true, false);
    }
    return this.disposed;
  }

  /** Budget exhausted but not yet at the final state: Abandoning the sorting results, not measuring, ending with a retryable error state instead of a direct disconnection. */
  async terminateForShutdown(): Promise<void> {
    if (this.terminalStarted || !liveSessions.has(this)) return this.disposed;
    this.settled = true;
    await this.recordIncompleteCosts();
    this.cancelled = true;
    this.terminalStarted = true;
    logServerEvent('warn', {
      eventName: 'voice.flow.shutdown_terminated',
      operationId: this.runId,
    });
    await this.sendTerminal({
      type: 'error',
      reason: 'upstream_unavailable',
      message: '服务端正在重启，请重试',
      retryable: true,
    });
    this.dispose();
  }

  private async fail(
    reason: SpeechFlowErrorReason,
    message: string,
    retryable: boolean,
    countsAsFailure = true,
  ): Promise<void> {
    if (this.settled) return;
    this.settled = true;
    // Only service-side failures are counted; no voice, illegal messages, or unauthorized actions are attributed to the client or user side.
    if (countsAsFailure && SERVICE_FAILURE_REASONS.has(reason)) {
      recordAlarmMetric('VoiceFlow', { Outcome: 'failed' });
    }
    await this.recordIncompleteCosts();
    await this.sendTerminal({ type: 'error', reason, message, retryable });
    this.persistStopTiming();
    this.dispose();
  }

  /** There is no return state for transport exceptions, but the audio delivered to the provider must still be closed at cost. */
  private async handleTransportTermination(): Promise<void> {
    // After the stop, it is still the responsibility of the path organizer to handle the final state and settlement; the disconnection cannot be exited prematurely, and the shutdown and evacuation of the denominator are necessary.
    if (this.settled) return;
    if (!this.config || this.cancelled) {
      this.dispose();
      return;
    }
    this.settled = true;
    const settlement = this.recordIncompleteCosts();
    this.dispose();
    await settlement;
  }

  /**
   * The final message must wait for the ws to confirm writing to the network buffer before it can be closed.
   *
   * The old implementation is executed immediately after `socket.send(); socket.close()`; when passing through Nginx and system proxies
   * Close frame has the opportunity to be observed by the client first, and the last refined state remains in a semi-closed connection.
   */
  private sendTerminal(message: SpeechFlowServerMessage): Promise<boolean> {
    assertOutboundMessage(SPEECH_FLOW_SERVER_MESSAGE_SCHEMA, message, `ws ${message.type}`);
    // This is the sole terminal-state exit. Neither draining during shutdown nor cancellation can emit another terminal event after it.
    this.terminalStarted = true;
    if (this.socket.readyState !== this.socket.OPEN) return Promise.resolve(false);

    return new Promise((resolve) => {
      let settled = false;
      const finish = (flushed: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(flushed);
      };
      const timeout = setTimeout(() => {
        logServerEvent('warn', {
          eventName: 'voice.flow.terminal_send_timeout',
          attrs: { timeout_ms: TERMINAL_FLUSH_TIMEOUT_MS },
        });
        finish(false);
      }, TERMINAL_FLUSH_TIMEOUT_MS);

      try {
        const serialized = JSON.stringify(message);
        if (message.type === 'refined' && this.stopTiming && this.stopClock !== null) {
          this.stopTiming.stopReceivedToFinalSendMs = Math.round(
            performance.now() - this.stopClock,
          );
        }
        this.socket.send(serialized, (error) => {
          if (error) {
            logServerEvent('error', { eventName: 'voice.flow.terminal_send_failed', error });
            finish(false);
            return;
          }
          finish(true);
        });
      } catch (error) {
        logServerEvent('error', { eventName: 'voice.flow.terminal_send_failed', error });
        finish(false);
      }
    });
  }

  private handleMessage(data: Buffer, isBinary: boolean): void {
    if (isBinary) {
      void this.fail('invalid_message', 'Pressay 实时通道不接收音频', false);
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(data.toString());
    } catch {
      void this.fail('invalid_message', '控制消息不是合法 JSON', false);
      return;
    }

    if (typeof parsedJson === 'object' && parsedJson !== null && 'type' in parsedJson) {
      if (parsedJson.type === 'start' && 'config' in parsedJson)
        discardMalformedContext(parsedJson.config, undefined);
      if (parsedJson.type === 'context_update') discardMalformedContext(parsedJson, {});
    }
    const parsed = SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA.safeParse(parsedJson);
    if (!parsed.success) {
      // Count once per session, independently of service failures. Never log the payload.
      if (
        !this.settled &&
        typeof parsedJson === 'object' &&
        parsedJson !== null &&
        'type' in parsedJson &&
        (parsedJson.type === 'transcript_partial' || parsedJson.type === 'transcript_final')
      ) {
        recordAlarmMetric('TranscriptRejected', {});
        logServerEvent('warn', {
          eventName: 'voice.flow.transcript_rejected',
          operationId: this.runId,
          attrs: { message_type: parsedJson.type },
        });
      }
      void this.fail('invalid_message', '控制消息不符合协议', false);
      return;
    }

    if (
      this.fileInput &&
      ['asr_started', 'transcript_partial', 'transcript_final'].includes(parsed.data.type)
    ) {
      void this.fail('invalid_message', '文件恢复通道不接收客户端转录', false);
      return;
    }

    switch (parsed.data.type) {
      case 'start':
        this.guard(this.handleStart(parsed.data.config));
        break;
      case 'context_update':
        this.handleContextUpdate(parsed.data.context);
        break;
      case 'asr_started':
        if (!this.started || !this.config) {
          void this.fail('invalid_message', 'asr_started 必须晚于 start', false);
          break;
        }
        if (!this.asrStarted) {
          this.asrStarted = true;
          this.asrStartedAt = Date.now();
        }
        break;
      case 'recording_stopped':
        this.handleRecordingStopped(parsed.data.outputLanguage, parsed.data.retargetedPrefix);
        break;
      case 'stop':
        this.guard(
          this.handleStop(
            parsed.data.outputLanguage,
            parsed.data.completion,
            parsed.data.pendingText,
          ),
        );
        break;
      case 'cancel':
        this.guard(this.handleCancel());
        break;
      case 'transcript_partial':
        this.handleTranscriptPartial(parsed.data);
        break;
      case 'transcript_final':
        this.handleTranscriptFinal(parsed.data);
        break;
    }
  }

  private handleContextUpdate(wire: NonNullable<SpeechRunConfig['context']>): void {
    if (!this.started || !this.config) {
      void this.fail('invalid_message', '上下文补充必须晚于 start', false);
      return;
    }
    if (
      this.contextUpdated ||
      this.settled ||
      this.cancelled ||
      this.terminalStarted ||
      this.config.mode !== 'dictation'
    )
      return;
    this.contextUpdated = true;
    const context = openContext(wire, this.contextPrivateKey);
    if (!context || Object.keys(context).length === 0) return;
    const initialInput = this.config.context?.input;
    this.config.context = {
      ...this.config.context,
      ...context,
      ...(initialInput ? { input: initialInput } : {}),
    };
  }

  private async handleStart(wire: SpeechRunConfig): Promise<void> {
    if (this.started) {
      void this.fail('invalid_message', '同一条连接不能重复开始', false);
      return;
    }
    if (
      (wire.flow && (this.realtime?.flow !== wire.flow || this.fileInput)) ||
      // The instructions are only fully transcribed during this session. After the recording stops, execution proceeds via HTTP instructions, without negotiating a segmented process.
      (wire.flow && wire.mode === 'command') ||
      (wire.resume && (!wire.flow || this.realtime?.rootRunId === this.runId))
    ) {
      await this.fail('invalid_message', '本次票据不支持所请求的语音流程或接续', false);
      return;
    }
    this.started = true;
    this.clearStartDeadlineTimer();
    const { context: encrypted, ...rest } = wire;
    const context = openContext(encrypted, this.contextPrivateKey);
    const config = { ...rest, ...(context ? { context } : {}) };
    this.config = config;
    this.startedAt = Date.now();
    // The result of the command mode run is a command: without organization, there is no sketch machine.
    this.draftMachine = config.mode === 'command' ? null : this.createDraftMachine(config);

    const languageHints = resolveLanguageHints(config);
    this.send({ type: 'ready' });
    if (this.fileInput) this.handleTranscriptFinal({ text: this.fileInput.text });
    if (config.mode === 'command') return this.logStarted(languageHints.length);
    this.logStarted(languageHints.length);
  }

  private logStarted(explicitLanguageHints: number): void {
    logServerEvent('info', {
      eventName: 'voice.flow.started',
      operationId: this.runId,
      attrs: {
        explicit_language_hints: explicitLanguageHints,
        automatic_language_detection: explicitLanguageHints === 0,
        provider: this.provider,
      },
    });

    // The maximum run duration is handled by the server: the client may never send a stop signal due to a stuck key state.
    this.maxDurationTimer = setTimeout(() => {
      // Due to client-side button freeze, the stop command never executes, not counted in the failure rate.
      void this.fail('upstream_unavailable', '语音转录未在最长时限后完成', true, false);
    }, SPEECH_FLOW_MAX_RUN_MS + SERVER_RUN_FINALIZATION_GRACE_MS);
  }

  private handleTranscriptPartial(input: {
    readonly text: string;
    readonly startMs?: number | undefined;
    readonly endMs?: number | undefined;
  }): void {
    if (!this.started || this.settled) {
      void this.fail('invalid_message', '转录事件顺序无效', false);
      return;
    }
    if (this.config?.flow) {
      void this.fail('invalid_message', '分段流程只接收稳定转录句', false);
      return;
    }
    this.send({
      type: 'transcript',
      committedText: this.committedTranscript,
      pendingText: input.text,
    });
  }

  private handleTranscriptFinal(input: {
    readonly text: string;
    readonly language?: string | undefined;
    readonly startMs?: number | undefined;
    readonly endMs?: number | undefined;
  }): void {
    if (!this.started || this.settled) {
      void this.fail('invalid_message', '转录事件顺序无效', false);
      return;
    }
    this.committedTranscript += input.text;
    if (input.language) this.detectedLanguage = input.language;
    // Reproducible evidence at the ASR layer: The original text of each final from the provider and the provider's identification (capture channel)
    // Only the development machine is turned on. "Where do the machine punctuation/near-sounding errors come from?" Only here can we provide conclusive evidence.
    captureDictationExchange({
      event: 'asr.final',
      operation_id: this.runId,
      provider: this.provider,
      text: input.text,
      ...(input.language ? { language: input.language } : {}),
      ...(input.startMs !== undefined ? { start_ms: input.startMs } : {}),
      ...(input.endMs !== undefined ? { end_ms: input.endMs } : {}),
    });
    if (this.config?.flow) {
      const durationMs = Math.max(0, (input.endMs ?? 0) - (input.startMs ?? input.endMs ?? 0));
      this.draftMachine?.append(input.text, durationMs);
      return;
    }
    this.send({
      type: 'transcript',
      committedText: this.committedTranscript,
      pendingText: '',
      ...(input.language ? { language: input.language } : {}),
    });
    if (
      this.draftRawBuffer &&
      typeof input.startMs === 'number' &&
      this.lastDraftFinalEndMs !== null &&
      input.startMs - this.lastDraftFinalEndMs >= SPEECH_FLOW_DRAFT_SPEECH_GAP_MS &&
      this.draftBatchMatured() &&
      !unstableDraftTail(this.draftRawBuffer)
    ) {
      this.drainDraftRawBuffer('gap');
    }
    const startsBatch = this.draftRawBuffer.length === 0;
    this.draftRawBuffer += input.text;
    if (typeof input.endMs === 'number') this.lastDraftFinalEndMs = input.endMs;
    if (startsBatch) {
      this.draftBatchStartMs = typeof input.startMs === 'number' ? input.startMs : null;
      this.scheduleDraftMaxBatch();
    }
    this.drainStableDraftPrefix();
  }

  private handleRecordingStopped(
    outputLanguage?: SpeechRunConfig['outputLanguage'],
    retargetedPrefix?: string,
  ): void {
    const config = this.config;
    if (
      !config?.flow ||
      !this.realtime ||
      (outputLanguage && (config.mode !== 'dictation' || config.outputLanguage === 'auto'))
    ) {
      void this.fail('invalid_message', '停止通知无效', false);
      return;
    }
    if (this.recordingStoppedAt !== undefined || this.settled) return;
    const retarget = outputLanguage && outputLanguage !== config.outputLanguage;
    if (
      retarget
        ? (retargetedPrefix?.length ?? 0) !== (config.resume?.acceptedRawChars ?? 0)
        : retargetedPrefix !== undefined
    ) {
      void this.fail('invalid_message', '翻译目标变更的原文前缀无效', false);
      return;
    }
    this.recordingStoppedAt = Date.now();
    if (retarget) {
      this.committedTranscript = (retargetedPrefix ?? '') + this.committedTranscript;
      this.draftMachine?.close();
      const { resume: _resume, ...retargeted } = config;
      this.config = { ...retargeted, outputLanguage };
      this.draftMachine = this.createDraftMachine(this.config);
      this.draftMachine.append(this.committedTranscript);
    }
    if (this.draftMachine instanceof SegmentedDraftMachine) this.draftMachine.stopRecording();
    this.timingAnchor = segmentedSpeechRunRepository.stop(
      this.user.id,
      this.realtime.rootRunId,
      this.recordingStoppedAt,
    );
    this.guard(
      this.timingAnchor.then((stoppedAt) => {
        if (this.cancelled || this.terminalStarted) return;
        this.recordingStoppedAt = stoppedAt;
        const remaining = 1500 - (Date.now() - stoppedAt);
        if (remaining <= 0) this.priorityExpired.abort();
        else {
          this.priorityTimer = setTimeout(() => this.priorityExpired.abort(), remaining);
          this.priorityTimer.unref();
        }
      }),
    );
  }

  private async handleStop(
    outputLanguage?: SpeechRunConfig['outputLanguage'],
    completion?: 'finalized' | 'deadline',
    pendingText?: string,
  ): Promise<void> {
    if (this.settled || this.segmentedFinishing) return;
    if (!this.started || !this.config) {
      await this.fail('invalid_message', 'stop 必须晚于 start', false);
      return;
    }
    if (this.config.flow) {
      if (
        this.recordingStoppedAt === undefined ||
        outputLanguage !== undefined ||
        (completion === 'deadline') !== (pendingText !== undefined)
      ) {
        await this.fail('invalid_message', '分段流程停止消息无效', false);
        return;
      }
      this.segmentedFinishing = true;
      this.asrDeadlineReached = completion === 'deadline';
      if (pendingText?.trim()) {
        this.usedPendingTranscript = true;
        this.committedTranscript += pendingText;
        this.draftMachine?.append(pendingText);
      }
      if (this.draftMachine instanceof SegmentedDraftMachine) this.draftMachine.seal();
    } else if (completion !== undefined || pendingText !== undefined) {
      await this.fail('invalid_message', '此连接未启用分段流程', false);
      return;
    }
    if (
      outputLanguage &&
      (this.config.mode !== 'dictation' || this.config.outputLanguage === 'auto' || this.fileInput)
    ) {
      await this.fail('invalid_message', '只有翻译任务允许切换目标语言', false);
      return;
    }
    if (outputLanguage && outputLanguage !== this.config.outputLanguage) {
      this.draftMachine?.close();
      this.config = { ...this.config, outputLanguage };
      this.draftMachine = this.createDraftMachine(this.config);
      // Reconstruct the entire source code, and do not use the old language draft as a prefix for the new language.
      this.draftRawBuffer = this.committedTranscript;
    }
    this.stopClock = performance.now();
    this.modelCalls = [];
    this.stopTiming = {
      runId: this.runId,
      userId: this.user.id,
      mode: this.config.mode,
      startedAt: new Date(this.startedAt).toISOString(),
      stopReceivedToFinalSendMs: null,
      tailMs: 0,
      settlementMs: 0,
      tailFullInputChars: null,
      tailFullOutputChars: null,
      calls: this.modelCalls,
    };
    await this.finishDraft();
  }

  /** Explicit cancellation does not generate user usage, but the costs incurred by the provider must be covered. */
  private async handleCancel(): Promise<void> {
    // The termination state has already started distribution, thus considered terminated: Subsequent calls to "cancel" will be ignored, and the settlement will not be rewritten.
    if (this.cancelled || this.terminalStarted) return;
    this.settled = true;
    this.cancelled = true;
    await this.recordIncompleteCosts();
    this.dispose();
  }

  /** The HTTP revocation and session invalidation of file tasks do not depend on an additional WS cancel from the client. */
  private async ensureFileContinuation(): Promise<boolean> {
    if (this.cancelled || this.modelAbort.signal.aborted) return false;
    if (!this.fileInput) return true;
    try {
      if (await this.fileInput.canContinue())
        return !this.cancelled && !this.modelAbort.signal.aborted;
    } catch {
      // If the authorization query is unavailable, stop the payment work and delivery, and the existing cancellation path will consolidate the actual costs.
    }
    await this.handleCancel();
    return false;
  }

  /** Complete Raw/Formatted revisions, precise patches, two-level model routing, and snapshots. */
  private createDraftMachine(
    config: Omit<SpeechRunConfig, 'context'> & { context?: DictationContext },
  ): DraftRevisionMachine | SegmentedDraftMachine {
    const promptContext = {
      outputLanguage: config.outputLanguage,
      displayLocale: config.displayLocale ?? this.user.preferences.locale ?? undefined,
      vocabulary: config.vocabulary,
    };
    const options: DraftRevisionMachineOptions = {
      system: makeFullSystem(promptContext),
      boundedSystem: makeBoundedSystem(promptContext),
      debounceMs: SPEECH_FLOW_DRAFT_DEBOUNCE_MS,
      operationId: this.runId,
      format: (input) => {
        const run = () => {
          const pending = formatDraftRevision({
            ...input,
            signal: input.signal
              ? AbortSignal.any([input.signal, this.modelAbort.signal])
              : this.modelAbort.signal,
            operationId: this.runId,
            ...(config.flow
              ? {
                  segmented: {
                    priorityExpired: this.priorityExpired.signal,
                    tailStartedAt: input.finalTail ? this.tailStartedAt : undefined,
                  },
                }
              : {}),
            onModelWork: (pending) => {
              this.pendingModelWork.add(pending);
              const finished = () => {
                this.pendingModelWork.delete(pending);
              };
              void pending.then(finished, finished);
            },
            onModelUsageEstimate: (model, usage) => {
              this.llmUsage.add(model, usage, true);
            },
            onModelCall: (call) => {
              this.llmUsage.add(call.model, {
                inputTokens: call.inputTokens ?? undefined,
                cacheReadInputTokens: call.cacheReadInputTokens ?? undefined,
                cacheWriteInputTokens: call.cacheWriteInputTokens ?? undefined,
                outputTokens: call.outputTokens ?? undefined,
              });
              if (this.stopClock === null || input.signal?.aborted) return;
              const { inputChars, outputChars: _outputChars, ...timing } = call;
              if (input.finalTail && call.tier === 'full' && this.stopTiming) {
                this.stopTiming.tailFullInputChars =
                  (this.stopTiming.tailFullInputChars ?? 0) + inputChars;
              }
              this.modelCalls.push({
                ...timing,
                phase: this.stopWaitComplete ? 'tail' : 'active_revision',
                startMs: call.startMs - this.stopClock,
                endMs: call.endMs - this.stopClock,
              });
            },
            onEscalation: (reason) => {
              if (input.signal?.aborted) return;
              const call = this.modelCalls.at(-1);
              if (call) call.escalation = reason;
            },
            onPatchRejected: (event) => {
              if (input.signal?.aborted) return;
              const call = event.model
                ? this.modelCalls.findLast(
                    (call) =>
                      call.model === event.model &&
                      call.attempt === event.attempt &&
                      (event.callStartMs === undefined ||
                        call.startMs === event.callStartMs - (this.stopClock ?? 0)),
                  )
                : this.modelCalls.at(-1);
              if (call) call.rejection = event.code;
            },
            punctuationStyle: this.user.preferences.punctuationStyle,
            outputLanguage: config.outputLanguage,
            vocabulary: config.vocabulary,
            ...(config.context ? { context: config.context } : {}),
          }).then((result) => {
            // The outcome metrics only include the responses of the final winning side; the late diagnosis of the losing side still counts calls and costs, and this value remains unchanged.
            if (input.finalTail && this.stopTiming && !input.signal?.aborted) {
              this.stopTiming.tailFullOutputChars = result.fullOutputChars ?? null;
            }
            return result;
          });
          this.pendingModelWork.add(pending);
          const finished = () => {
            this.pendingModelWork.delete(pending);
          };
          void pending.then(finished, finished);
          return pending;
        };
        if (!this.fileInput) return run();
        return this.ensureFileContinuation().then((allowed) => {
          if (!allowed) throw new Error('文件文字整理授权已失效');
          return run();
        });
      },
      onSnapshot: (snapshot, metrics) => {
        this.observeBoundedLatency(snapshot.quality, metrics);
        if (this.cancelled || this.terminalStarted || this.fileInput) return;
        this.sendDraftSnapshot(snapshot);
        logServerEvent('info', {
          eventName: 'voice.draft.revision',
          operationId: this.runId,
          durationMs: metrics.modelMs,
          attrs: {
            revision: snapshot.revision,
            quality: snapshot.quality,
            // Key naming is constrained by the diagnostics allowlist vocabulary: suffix "kind", prefix "is_".
            revision_kind: metrics.tier,
            is_escalated: metrics.escalated,
            raw_chars: snapshot.acceptedRawChars,
            formatted_chars: snapshot.formattedText.length,
            model_ms: metrics.modelMs,
            attempts: metrics.attempts,
            input_tokens: metrics.inputTokens,
            output_tokens: metrics.outputTokens,
            cache_read_input_tokens: metrics.cacheReadInputTokens,
            cache_write_input_tokens: metrics.cacheWriteInputTokens,
            draft_floor_ms: this.draftFloorMs,
            formatter_backlog_chars: this.draftMachine?.pendingRawChars() ?? 0,
          },
        });
      },
      onFormatFailure: (error, pendingRawChars) => {
        logServerEvent('error', {
          eventName: 'voice.draft.format_failed',
          operationId: this.runId,
          attrs: { pending_raw_chars: pendingRawChars },
          error,
        });
      },
    };
    return config.flow
      ? new SegmentedDraftMachine(options, config.resume)
      : new DraftRevisionMachine(options);
  }

  /** Limited context round test shows delayed driving of the cut-off lower limit: EMA × safety factor, constrained between [2s, 5s]. */
  private observeBoundedLatency(
    quality: DraftRevisionSnapshot['quality'],
    metrics: { readonly modelMs: number; readonly tier?: string; readonly escalated?: boolean },
  ): void {
    if (quality !== 'formatted' || metrics.tier !== 'bounded' || metrics.escalated) return;
    this.boundedLatencyEmaMs =
      this.boundedLatencyEmaMs === null
        ? metrics.modelMs
        : Math.round(this.boundedLatencyEmaMs * 0.7 + metrics.modelMs * 0.3);
    this.draftFloorMs = Math.min(
      SPEECH_FLOW_DRAFT_MAX_BATCH_FLOOR_MS,
      Math.max(
        SPEECH_FLOW_DRAFT_MIN_BATCH_FLOOR_MS,
        Math.round(this.boundedLatencyEmaMs * SPEECH_FLOW_DRAFT_BATCH_LATENCY_FACTOR),
      ),
    );
  }

  /** Minimum batch size for pause segmentation: With audio timestamps, it follows the dynamic duration lower limit; otherwise, it defaults to characters. */
  private draftBatchMatured(): boolean {
    if (this.draftBatchStartMs !== null && this.lastDraftFinalEndMs !== null) {
      return this.lastDraftFinalEndMs - this.draftBatchStartMs >= this.draftFloorMs;
    }
    return this.draftRawBuffer.length >= DRAFT_MIN_SEMANTIC_BATCH_CHARS;
  }

  private sendDraftSnapshot(snapshot: DraftRevisionSnapshot): void {
    this.send({
      type: 'draft_snapshot',
      revision: snapshot.revision,
      formattedText: snapshot.formattedText,
      acceptedRawChars: snapshot.acceptedRawChars,
      ...(snapshot.rest !== undefined ? { rest: snapshot.rest } : {}),
      quality: snapshot.quality,
    });
  }

  private async finishDraft(): Promise<void> {
    if (this.settled || !this.config) return;
    this.settled = true;
    this.clearMaxDurationTimer();
    this.clearDraftMaxBatchTimer();
    const stopAt = this.timingAnchor
      ? await this.timingAnchor
      : (this.recordingStoppedAt ?? Date.now());
    if (this.cancelled) return;
    const transcript = this.committedTranscript;
    const detectedLanguage = this.detectedLanguage;

    logServerEvent('info', {
      eventName: 'voice.flow.asr_finalized',
      operationId: this.runId,
      attrs: {
        result: this.asrDeadlineReached ? 'timeout' : 'finalized',
        final_chars: transcript.length,
        detected_language: detectedLanguage,
      },
    });
    if (!transcript.trim() && !this.draftMachine?.current().formattedText.trim()) {
      await this.recordIncompleteCosts();
      await this.sendTerminal({
        type: 'error',
        reason: this.asrDeadlineReached ? 'upstream_unavailable' : 'no_speech_detected',
        message: this.asrDeadlineReached ? '转录未在时限内完成' : '没有听到内容',
        retryable: false,
      });
      this.persistStopTiming();
      this.dispose();
      return;
    }

    if (this.config.mode === 'command') {
      await this.finishInstruction(transcript, detectedLanguage, stopAt);
      return;
    }
    if (!this.draftMachine) return;

    this.send({ type: 'refining' });
    this.drainDraftRawBuffer('stop');
    if (this.config.flow && this.realtime) {
      this.tailStartedAt = await segmentedSpeechRunRepository.startTail(
        this.user.id,
        this.realtime.rootRunId,
      );
      if (this.cancelled) return;
    }
    const flushStarted = performance.now();
    let waitRevisionMs = 0;
    const snapshot = await this.draftMachine.flush({
      recoverRaw: true,
      onWaitComplete: (ms) => {
        waitRevisionMs = ms;
        this.stopWaitComplete = true;
      },
    });
    if (this.stopTiming) this.stopTiming.tailMs = performance.now() - flushStarted - waitRevisionMs;
    // Cancel arrived during sorting: Discard sorting results, no word count or distribution for refined.
    // A disconnected connection does not equal cancel—stop is a clear request. After organization, the settlement will still proceed in the server's run state.
    // At this point, refined just cannot be written (sendTerminal returns false).
    if (this.cancelled || (this.fileInput && !(await this.ensureFileContinuation()))) {
      logServerEvent('info', {
        eventName: 'voice.flow.cancelled_during_refine',
        operationId: this.runId,
        durationMs: Date.now() - this.startedAt,
        attrs: { raw_chars: transcript.length },
      });
      this.persistStopTiming();
      return;
    }
    this.terminalStarted = true;
    this.draftMachine.close();
    // The shared contract for `refined` prohibits blank successes; if the model only returns blank results, it should be restored to the confirmed ASR text.
    const finalText = snapshot.formattedText.trim() ? snapshot.formattedText : transcript;
    captureDictationExchange({
      event: 'run.final',
      operation_id: this.runId,
      provider: this.provider,
      base_revision: snapshot.revision,
      quality: snapshot.quality,
      raw_history: snapshot.rawHistory,
      applied_text: snapshot.formattedText,
      final_text: finalText,
    });
    const rawWordCount = countWords(this.config.flow ? transcript : snapshot.rawHistory);
    const wordCount = countWords(finalText);
    const asrDurationMs = this.asrDurationMs(stopAt);
    const settlementStarted = performance.now();
    await this.settleSpeechOperation(
      'dictate',
      rawWordCount,
      wordCount,
      asrDurationMs,
      detectedLanguage,
    );
    if (this.stopTiming) this.stopTiming.settlementMs = performance.now() - settlementStarted;

    const terminalFlushed = await this.sendTerminal({
      type: 'refined',
      refinedText: finalText,
      detectedLanguage,
      wordCount,
      quality: snapshot.quality,
    });
    logServerEvent('info', {
      eventName: 'voice.flow.completed',
      operationId: this.runId,
      durationMs: Date.now() - this.startedAt,
      attrs: {
        quality: snapshot.quality,
        duration_ms: asrDurationMs,
        word_count: wordCount,
        revision: snapshot.revision,
        raw_chars: transcript.length,
        formatted_chars: finalText.length,
        final_ready_ms: Date.now() - stopAt,
        total_ms: Date.now() - this.startedAt,
        is_terminal_flushed: terminalFlushed,
      },
    });
    // The model failed to produce results, and users only received the original text. This is considered a degradation.
    recordAlarmMetric('VoiceFlow', {
      Outcome:
        snapshot.quality === 'raw_recovery' || this.usedPendingTranscript
          ? 'degraded'
          : 'completed',
    });
    this.persistStopTiming();
    this.dispose();
  }

  /**
   * The result of the command mode run is a command: the transcription draft is delivered as is.
   * No organization; this run independently records the number of words in the instructions, the ASR duration, and the actual model calls.
   * Subsequent `/commands` will settle using another request id, never incorporated here. Stopping to only handle the final ASR tasks in the last few milliseconds before delivery.
   */
  private async finishInstruction(
    transcript: string,
    detectedLanguage: string | null,
    stopAt: number,
  ): Promise<void> {
    if (this.cancelled || (this.fileInput && !(await this.ensureFileContinuation()))) return;
    this.terminalStarted = true;
    const wordCount = countWords(transcript);
    const asrDurationMs = this.asrDurationMs(stopAt);
    const settlementStarted = performance.now();
    await this.settleSpeechOperation(
      'command',
      wordCount,
      wordCount,
      asrDurationMs,
      detectedLanguage,
    );
    if (this.stopTiming) this.stopTiming.settlementMs = performance.now() - settlementStarted;
    const terminalFlushed = await this.sendTerminal({
      type: 'refined',
      refinedText: transcript,
      detectedLanguage,
      wordCount,
      quality: 'instruction',
    });
    logServerEvent('info', {
      eventName: 'voice.flow.completed',
      operationId: this.runId,
      durationMs: Date.now() - this.startedAt,
      attrs: {
        quality: 'instruction',
        duration_ms: asrDurationMs,
        word_count: wordCount,
        revision: 0,
        raw_chars: transcript.length,
        formatted_chars: transcript.length,
        final_ready_ms: Date.now() - stopAt,
        total_ms: Date.now() - this.startedAt,
        is_terminal_flushed: terminalFlushed,
      },
    });
    recordAlarmMetric('VoiceFlow', { Outcome: 'completed' });
    this.persistStopTiming();
    this.dispose();
  }

  private persistStopTiming(): void {
    if (!this.stopTiming || this.timingRecorded) return;
    this.timingRecorded = true;
    void recordSpeechRunTiming(this.stopTiming).catch(() => {
      logServerEvent('warn', {
        eventName: 'voice.flow.timing_write_failed',
        operationId: this.runId,
      });
    });
  }

  /** The same speech run only collects vendor calls within this conversation; subsequent HTTP requests have their own settlement identities. */
  private async settleSpeechOperation(
    feature: 'dictate' | 'command',
    rawWordCount: number,
    wordCount: number,
    asrDurationMs: number,
    detectedLanguage: string | null,
  ): Promise<void> {
    await this.settleAfterModelCalls(async () => {
      try {
        await recordOperationUsage({
          userId: this.user.id,
          requestId: `speech:${this.runId}`,
          rawWordCount,
          wordCount,
          realtimePeriodStart: this.fileInput ? undefined : this.realtime?.periodStart,
          realtimeRunId: this.fileInput ? undefined : this.realtime?.rootRunId,
          asrDurationMs,
          detectedLanguage,
          feature,
          llm: this.llmUsage.toList(),
          asr: this.fileInput
            ? undefined
            : {
                model: findSupportedSpeechProvider(this.provider)?.model ?? this.provider,
                asrDurationMs,
              },
        });
      } catch (error) {
        logServerEvent('error', {
          eventName: 'voice.flow.metering_failed',
          operationId: this.runId,
          error,
        });
      }
    });
  }

  /** Uncompleted run settlement of incurred provider calls; failures and explicit cancellations do not generate user usage. */
  private async recordIncompleteCosts(): Promise<void> {
    this.draftMachine?.close();
    this.modelAbort.abort();
    if (!this.config) return;
    const feature = this.config.mode === 'command' ? 'command' : 'dictate';
    const asr =
      this.asrStarted && this.asrStartedAt !== null
        ? {
            model: findSupportedSpeechProvider(this.provider)?.model ?? this.provider,
            asrDurationMs: this.incompleteAsrDurationMs(Date.now()),
          }
        : undefined;
    if (!asr && this.pendingModelWork.size === 0 && this.llmUsage.toList().length === 0) return;
    await this.settleAfterModelCalls(async () => {
      try {
        await recordCosts({
          userId: this.user.id,
          requestId: `speech:${this.runId}`,
          feature,
          llm: this.llmUsage.toList(),
          asr,
        });
      } catch (error) {
        logServerEvent('error', {
          eventName: 'voice.flow.metering_failed',
          operationId: this.runId,
          error,
        });
      }
    });
  }

  /** The calls replaced by stop do not block the final draft; the same transaction is settled once after the actual calls are completed. */
  private settleAfterModelCalls(record: () => Promise<void>): Promise<void> {
    if (this.costSettlement) return Promise.resolve();
    const pending = [...this.pendingModelWork];
    this.costSettlement = pending.length > 0 ? Promise.allSettled(pending).then(record) : record();
    return pending.length > 0 ? Promise.resolve() : this.costSettlement;
  }

  /** The run is not completed, and there is no stop. The upper boundary record of the wall clock received at the first frame has been terminated, indicating the incurred provider costs. */
  private incompleteAsrDurationMs(endedAt: number): number {
    if (this.asrStartedAt === null) return 0;
    return Math.min(Math.max(0, endedAt - this.asrStartedAt), SPEECH_FLOW_MAX_RUN_MS);
  }

  /** The ASR session parameters are controlled by the server: the time range from ready to stop is managed by the server, and the values reported by the client are only for diagnostic purposes. */
  private asrDurationMs(stopAt: number): number {
    if (this.fileInput) return this.fileInput.durationMs;
    return Math.min(Math.max(0, stopAt - this.startedAt), SPEECH_FLOW_MAX_RUN_MS);
  }

  private drainDraftRawBuffer(boundaryKind: DraftBatchBoundaryKind): void {
    if (!this.draftRawBuffer) return;
    this.drainDraftRawPrefix(this.draftRawBuffer.length, boundaryKind);
  }

  /** Explicitly submit the complete semantic prefix at the end of the sentence; the remaining part of the sentence is left in the buffer word for word. */
  private drainStableDraftPrefix(): void {
    const boundary = stableDraftBoundary(this.draftRawBuffer);
    // "Item N + Topic" contains only the structural shell, no body text; immediate sending of the model will cause the model to repeatedly decide on line breaks.
    // Even submit a bad boundary that cannot be changed in the future. Keep it as a gray raw tail, to be combined with the next piece of content later.
    if (boundary === this.draftRawBuffer.length && isBareNumberedItemHeading(this.draftRawBuffer)) {
      return;
    }
    if (boundary > 0) this.drainDraftRawPrefix(boundary, 'terminal');
  }

  private drainDraftRawPrefix(end: number, boundaryKind: DraftBatchBoundaryKind): void {
    if (end <= 0 || end > this.draftRawBuffer.length) return;
    this.clearDraftMaxBatchTimer();
    const raw = this.draftRawBuffer.slice(0, end);
    const batchDurationMs =
      this.draftBatchStartMs !== null && this.lastDraftFinalEndMs !== null
        ? this.lastDraftFinalEndMs - this.draftBatchStartMs
        : null;
    this.draftRawBuffer = this.draftRawBuffer.slice(end);
    // The newly started batch still lacks a reliable audio source; the mature judgment has been reverted to character-based fallback.
    this.draftBatchStartMs = null;
    // The segmentation decision is key to diagnosing the quality of the final draft: why the batches are split here, and only from this perspective can we understand it later.
    logServerEvent('info', {
      eventName: 'voice.draft.batch',
      operationId: this.runId,
      attrs: {
        boundary_kind: boundaryKind,
        batch_chars: raw.length,
        remainder_chars: this.draftRawBuffer.length,
        draft_floor_ms: this.draftFloorMs,
        ...(batchDurationMs !== null ? { batch_duration_ms: batchDurationMs } : {}),
      },
    });
    captureDictationExchange({
      event: 'session.batch_cut',
      operation_id: this.runId,
      boundary_kind: boundaryKind,
      raw,
      remainder: this.draftRawBuffer,
      draft_floor_ms: this.draftFloorMs,
    });
    this.draftMachine?.append(raw);
    if (this.draftRawBuffer) this.scheduleDraftMaxBatch();
  }

  private scheduleDraftMaxBatch(): void {
    this.clearDraftMaxBatchTimer();
    this.draftMaxBatchTimer = setTimeout(() => {
      this.draftMaxBatchTimer = null;
      if (this.settled || this.cancelled) return;
      if (
        this.draftRawBuffer.length < DRAFT_MIN_SEMANTIC_BATCH_CHARS ||
        unstableDraftTail(this.draftRawBuffer)
      ) {
        this.scheduleDraftMaxBatch();
        return;
      }
      this.drainDraftRawBuffer('max_batch');
    }, SPEECH_FLOW_DRAFT_MAX_BATCH_MS);
  }

  private clearDraftMaxBatchTimer(): void {
    if (this.draftMaxBatchTimer) clearTimeout(this.draftMaxBatchTimer);
    this.draftMaxBatchTimer = null;
  }

  private clearMaxDurationTimer(): void {
    if (this.maxDurationTimer) clearTimeout(this.maxDurationTimer);
    this.maxDurationTimer = null;
  }

  private clearStartDeadlineTimer(): void {
    if (this.startDeadlineTimer) clearTimeout(this.startDeadlineTimer);
    this.startDeadlineTimer = null;
  }

  private dispose(): void {
    const settled = () => {
      liveSessions.delete(this);
      this.resolveDisposed();
    };
    if (this.costSettlement) void this.costSettlement.then(settled);
    else settled();
    this.clearStartDeadlineTimer();
    this.clearMaxDurationTimer();
    this.clearDraftMaxBatchTimer();
    clearTimeout(this.priorityTimer);
    this.draftMachine?.close();
    if (this.config) {
      delete this.config.context;
    }
    if (this.socket.readyState === this.socket.OPEN) this.socket.close(SPEECH_FLOW_CLOSE_CODE);
  }
}

/** Termination punctuation white list for text systems: CJK, ASCII, Full Width Characters, Arabic, Urdu, Devanagari. */
const DRAFT_IMMEDIATE_TERMINALS = new Set([
  '。',
  '！',
  '？',
  '；',
  '!',
  '?',
  ';',
  '\n',
  '．',
  '｡',
  '؟',
  '۔',
  '।',
  '॥',
  '…',
]);
const DRAFT_TRAILING_CLOSERS = new Set([
  '」',
  '』',
  '”',
  '’',
  '"',
  "'",
  '）',
  ')',
  '】',
  ']',
  '》',
  '>',
]);

/** Return the UTF-16 offset after the last reliable sentence end; decimals and unclosed English periods are left for pause determination. */
function stableDraftBoundary(text: string): number {
  let boundary = 0;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index] as string;
    if (DRAFT_IMMEDIATE_TERMINALS.has(character)) {
      boundary = absorbDraftClosers(text, index + 1);
      continue;
    }
    if (character !== '.') continue;
    const previous = text[index - 1];
    const next = text[index + 1];
    if (next === undefined || (isAsciiDigit(previous) && isAsciiDigit(next))) continue;
    if (/\s/u.test(next)) boundary = absorbDraftClosers(text, index + 1);
  }
  return boundary;
}

function absorbDraftClosers(text: string, start: number): number {
  let end = start;
  while (end < text.length && DRAFT_TRAILING_CLOSERS.has(text[end] as string)) end += 1;
  return end;
}

function isAsciiDigit(character: string | undefined): boolean {
  return character !== undefined && character >= '0' && character <= '9';
}

/** Ending conjunctions in various languages: Ending with them indicates that the semantics are not closed, waiting for subsequent text. */
function unstableDraftTail(text: string): boolean {
  const tail = text.trimEnd();
  if (
    /(?:不|没|无|未|非|但|但是|而且|如果|除非|因为|所以|然后|改成|不是|不要|不能|不会|不一定|必须|需要|要)$/u.test(
      tail,
    )
  ) {
    return true;
  }
  return /(?:\b(?:and|but|or|so|because|if|unless|then|to|of|the|a|an|is|are|was|not|with|for)|,|，|、)$/iu.test(
    tail,
  );
}

function isBareNumberedItemHeading(text: string): boolean {
  return /^\s*第\s*(?:\d{1,3}|[零〇一二三四五六七八九十百两]{1,5})\s*项(?:\s*(?:是|为|[:：]))?\s*[^。！？.!?；;\n]{1,32}[。！？.!?；;]?\s*$/u.test(
    text,
  );
}

/**
 * The client has frozen and sent the language prompt to the ASR; the server only records non-content statistics using the same config.
 *
 * Use "spoken language", not the output language: When the English result is required, use English.
 * Hint recognizer `en` will attempt to translate Chinese into English. This error is quite subtle.
 * The result is not an error report, but the transcription quality has inexplicably deteriorated.
 *
 * Return an empty array when the user has not set it, allowing the recognizer to make a more accurate judgment than guessing randomly.
 * Excessive hints will dilute the weight, hence an upper limit of three.
 */
function resolveLanguageHints(config: SpeechRunConfig): string[] {
  return config.spokenLanguages
    .map((language) => language.split('-')[0] as string)
    .filter((language, index, all) => all.indexOf(language) === index)
    .slice(0, 3);
}
