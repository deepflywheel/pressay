import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  connectSpeechStreamWithGrantOnNode as connectSpeechStreamWithGrant,
  type SpeechClientGrant,
  type SpeechStream,
} from '@deepflywheel/speech/client-node';
import { DF_DEV_TEST_ACCOUNT_EMAIL, DF_DEV_TEST_ACCOUNT_OTP } from '@deepflywheel/dev-account';
import {
  AUDIO_FORMAT,
  API_ERROR_RESPONSE_SCHEMA,
  CREATE_SPEECH_RUN_RESPONSE_SCHEMA,
  SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS,
  SPEECH_FLOW_SERVER_MESSAGE_SCHEMA,
  COMMAND_RESULT_SCHEMA,
  type SpeechRunConfig,
  type SpeechFlowServerMessage,
} from '@pressay/contracts';
import WebSocket from 'ws';

import { dictationOutputViolations } from './lib/dictation-output-quality.mjs';
import { assertProbeEncoderAvailable, createProbeEncoder } from './lib/opus-probe.mjs';

/**
 * Provider-Direct recording link probe.
 *
 * Verify both current modes using oral recording and command recording, ensuring each mode is completed thoroughly.
 *   Production login session → Pressay ticket exchange → Direct connection to ASR on the client side → Transcription event feedback to Pressay → Final state processing.
 * The original audio is only sent to the recognition provider bound to grant. Pressay WebSocket only receives text events.
 *
 * The local Pressay session is read by default; you can also explicitly pass PROBE_ACCESS_TOKEN. The script will not output anything.
 * Access token, grant credential, or the original response from the provider.
 */
const desktopVersion = process.env['PROBE_CLIENT_VERSION'];
if (!desktopVersion || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/u.test(desktopVersion)) {
  throw new Error('请用 PROBE_CLIENT_VERSION 指定要模拟的桌面客户端版本（MAJOR.MINOR.PATCH）');
}
const clientHeaders = {
  'X-DF-Client': `pressay-${process.platform === 'win32' ? 'windows' : 'macos'}/${desktopVersion}`,
};
const baseUrl = process.env['PROBE_BASE_URL'] ?? 'https://pressay.ai';
const audioPath =
  process.argv[2] ??
  fileURLToPath(
    new URL('../../../artifacts/qa/audio/cross-sentence-correction.wav', import.meta.url),
  );
const authPath =
  process.env['PROBE_AUTH_PATH'] ??
  join(homedir(), 'Library', 'Application Support', 'Pressay', 'auth.json');

const FRAME_BYTES = (AUDIO_FORMAT.sampleRateHz * 2 * 20) / 1_000;
const BOUNDARY_SILENCE = new Uint8Array(AUDIO_FORMAT.sampleRateHz * 2 * 0.2);

type ProbeMode = SpeechRunConfig['mode'];

type RefinedMessage = Extract<SpeechFlowServerMessage, { type: 'refined' }>;

interface ProbeResult {
  readonly mode: ProbeMode;
  readonly provider: string;
  readonly transcript: string;
  readonly rawFinals: readonly string[];
  readonly refinedText: string;
  readonly revisionCount: number;
  readonly latestRevision: number;
  readonly quality: 'formatted' | 'raw_recovery' | 'instruction';
  readonly elapsedMs: number;
  readonly providerReadyMs: number;
  readonly firstTextMs: number;
  readonly stopTailMs: number;
}

function log(step: string, detail = ''): void {
  console.log(`▸ ${step}${detail ? `  ${detail}` : ''}`);
}

async function accessToken(): Promise<string> {
  const explicit = process.env['PROBE_ACCESS_TOKEN'];
  if (explicit) return explicit;
  if (process.env['PROBE_DEV_FIXED_AUTH'] === '1') {
    const challengeResponse = await fetch(`${baseUrl}/api/v1/auth/email-otp/challenges`, {
      method: 'POST',
      headers: { ...clientHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ email: DF_DEV_TEST_ACCOUNT_EMAIL }),
    });
    if (!challengeResponse.ok) {
      throw new Error(`开发账号发码失败（HTTP ${challengeResponse.status}）`);
    }
    const challenge = (await challengeResponse.json()) as { challengeToken?: unknown };
    if (typeof challenge.challengeToken !== 'string') throw new Error('开发账号发码响应无效');
    const sessionResponse = await fetch(`${baseUrl}/api/v1/auth/sessions`, {
      method: 'POST',
      headers: { ...clientHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        grantType: 'email_otp',
        challengeToken: challenge.challengeToken,
        emailOtpCode: DF_DEV_TEST_ACCOUNT_OTP,
      }),
    });
    if (!sessionResponse.ok) {
      throw new Error(`开发账号登录失败（HTTP ${sessionResponse.status}）`);
    }
    const session = (await sessionResponse.json()) as {
      session?: { accessToken?: unknown };
    };
    if (typeof session.session?.accessToken !== 'string') throw new Error('开发账号会话响应无效');
    return session.session.accessToken;
  }
  const auth = JSON.parse(readFileSync(authPath, 'utf8')) as {
    session?: { accessToken?: unknown };
    accessToken?: unknown;
  };
  const token = auth.session?.accessToken ?? auth.accessToken;
  if (typeof token !== 'string' || token.length < 20) {
    throw new Error(`没有在 ${authPath} 找到可用的 Pressay 登录会话`);
  }
  return token;
}

async function issueTicket(token: string): Promise<{
  readonly ticket: string;
  readonly expiresAt: string;
  readonly channelPath: string;
  readonly providerGrant: SpeechClientGrant;
}> {
  const startedAt = Date.now();
  const response = await fetch(`${baseUrl}/api/v1/speech/runs`, {
    method: 'POST',
    headers: {
      ...clientHeaders,
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      requestId: `probe-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`创建 voice run 失败（HTTP ${response.status}）：${await response.text()}`);
  }
  const issued = CREATE_SPEECH_RUN_RESPONSE_SCHEMA.parse(await response.json());
  if (!issued.providerGrant) throw new Error('实时探测必须取得供应商直连凭据');
  const remainingMs =
    Math.min(Date.parse(issued.expiresAt), Date.parse(issued.providerGrant.expiresAt)) - Date.now();
  if (remainingMs < 9 * 60_000) throw new Error('预热票据有效期不足 9 分钟');
  log(
    'Warm ticket 已签发',
    `provider=${issued.providerGrant.provider} issue_ms=${String(Date.now() - startedAt)}`,
  );
  return { ...issued, providerGrant: issued.providerGrant };
}

function websocketUrl(path: string, ticket: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = path;
  url.search = `?ticket=${encodeURIComponent(ticket)}`;
  return url.toString();
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function sendLikeMicrophone(
  stream: SpeechStream,
  pcm: Uint8Array,
  onStarted: () => void,
): Promise<void> {
  const encoder = createProbeEncoder(stream, AUDIO_FORMAT.sampleRateHz);
  try {
    await encoder.write(BOUNDARY_SILENCE);
    onStarted();
    const pacingStartedAt = performance.now();
    let sentFrames = 0;
    for (let offset = 0; offset < pcm.byteLength; offset += FRAME_BYTES) {
      await encoder.write(pcm.subarray(offset, offset + FRAME_BYTES));
      sentFrames += 1;
      // Fixed frame-rate delays linearly accumulate event loop jitter, causing long recordings to deviate from their actual duration.
      // Simulate real audio card beats instead of timer calls by using a monotonic clock to chase absolute frame time.
      const remainingMs = pacingStartedAt + sentFrames * 20 - performance.now();
      if (remainingMs > 0) await wait(remainingMs);
    }
    await encoder.write(BOUNDARY_SILENCE);
    await encoder.finish();
  } finally {
    encoder.abort();
  }
}

function readPcmWav(filePath: string): { pcm: Uint8Array; durationMs: number } {
  const wav = readFileSync(filePath);
  if (
    wav.length < 12 ||
    wav.toString('ascii', 0, 4) !== 'RIFF' ||
    wav.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('探针只接受 PCM WAV 文件');
  }
  let offset = 12;
  let format:
    | { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number }
    | undefined;
  let pcm: Uint8Array | undefined;
  while (offset + 8 <= wav.length) {
    const id = wav.toString('ascii', offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (body + size > wav.length) throw new Error(`WAV chunk ${id} 越界`);
    if (id === 'fmt ' && size >= 16) {
      format = {
        audioFormat: wav.readUInt16LE(body),
        channels: wav.readUInt16LE(body + 2),
        sampleRate: wav.readUInt32LE(body + 4),
        bitsPerSample: wav.readUInt16LE(body + 14),
      };
    } else if (id === 'data') {
      pcm = new Uint8Array(wav.subarray(body, body + size));
    }
    offset = body + size + (size % 2);
  }
  if (!format || !pcm) throw new Error('WAV 缺少 fmt 或 data chunk');
  if (
    format.audioFormat !== 1 ||
    format.channels !== 1 ||
    format.sampleRate !== AUDIO_FORMAT.sampleRateHz ||
    format.bitsPerSample !== 16
  ) {
    throw new Error(`WAV 必须是 ${AUDIO_FORMAT.sampleRateHz}Hz mono PCM16`);
  }
  return {
    pcm,
    durationMs: Math.round((pcm.byteLength / 2 / AUDIO_FORMAT.sampleRateHz) * 1_000),
  };
}

async function runDestination(
  issued: Awaited<ReturnType<typeof issueTicket>>,
  mode: ProbeMode,
  pcm: Uint8Array,
  audioDurationMs: number,
): Promise<ProbeResult> {
  const socket = new WebSocket(websocketUrl(issued.channelPath, issued.ticket), {
    headers: clientHeaders,
  });
  const startedAt = Date.now();
  let pressayReadyResolve: (() => void) | undefined;
  let pressayReadyReject: ((error: Error) => void) | undefined;
  const pressayReady = new Promise<void>((resolve, reject) => {
    pressayReadyResolve = resolve;
    pressayReadyReject = reject;
  });
  let terminalResolve: ((message: RefinedMessage) => void) | undefined;
  let terminalReject: ((error: Error) => void) | undefined;
  const terminal = new Promise<RefinedMessage>((resolve, reject) => {
    terminalResolve = resolve;
    terminalReject = reject;
  });
  void terminal.catch(() => undefined);
  // Node uses 20ms setTimeout to simulate microphone accumulation scheduling drift; global watchdog controls 20% of playback.
  // Reserve, reset to a strict 60-second final state window after the actual stop is issued.
  let terminalTimer = setTimeout(
    () => {
      terminalReject?.(new Error(`${mode} 实时播放或整理超过探针总时限`));
      socket.terminate();
    },
    Math.ceil(audioDurationMs * 1.2) + 60_000,
  );
  let revisionCount = 0;
  let latestRevision = 0;
  let providerReadyMs = 0;
  let firstTextMs = 0;
  const rawFinals: string[] = [];

  const fail = (error: Error): void => {
    pressayReadyReject?.(error);
    terminalReject?.(error);
  };

  socket.on('open', () => {
    socket.send(
      JSON.stringify({
        type: 'start',
        config: {
          mode,
          outputLanguage: 'auto',
          spokenLanguages: ['zh'],
          vocabulary: [],
        },
      }),
    );
  });
  socket.on('message', (raw) => {
    const parsed = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(raw.toString()));
    if (!parsed.success) {
      fail(new Error(`${mode} 收到不符合契约的服务端消息`));
      return;
    }
    const message = parsed.data;
    if (message.type === 'ready') pressayReadyResolve?.();
    else if (message.type === 'draft_snapshot') {
      if (message.revision <= latestRevision) {
        fail(new Error(`${mode} 收到非单调 draft revision`));
        return;
      }
      latestRevision = message.revision;
      revisionCount += 1;
    } else if (message.type === 'refined') terminalResolve?.(message);
    else if (message.type === 'error') {
      fail(new Error(`${mode} 服务端拒绝：${message.reason} / ${message.message}`));
    }
  });
  socket.on('error', () => fail(new Error(`${mode} Pressay 文本通道连接失败`)));
  socket.on('close', () => {
    fail(new Error(`${mode} 在整理终态前关闭了 Pressay 文本通道`));
  });

  let speechFailure: Error | undefined;
  const speech = connectSpeechStreamWithGrant({
    grant: issued.providerGrant,
    sampleRateHz: AUDIO_FORMAT.sampleRateHz,
    languageHints: ['zh'],
    languageHintsStrict: false,
    context: { terms: [] },
    handlers: {
      onPartial: (event) => {
        if (!firstTextMs && event.text.trim()) firstTextMs = Date.now() - startedAt;
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'transcript_partial', ...event }));
        }
      },
      onFinal: (event) => {
        if (!firstTextMs && event.text.trim()) firstTextMs = Date.now() - startedAt;
        if (event.text) rawFinals.push(event.text);
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'transcript_final', ...event }));
        }
      },
      onError: (error) => {
        speechFailure = error;
        fail(new Error(`${mode} 识别通道失败：${error.code}`));
      },
    },
  });

  try {
    await Promise.all([pressayReady, speech.ready]);
    providerReadyMs = Date.now() - startedAt;
    log(
      mode === 'dictation' ? '口述模式已开始' : '指令模式已开始',
      `provider=${issued.providerGrant.provider}`,
    );
    await sendLikeMicrophone(speech, pcm, () =>
      socket.send(JSON.stringify({ type: 'asr_started' })),
    );
    const stopAt = Date.now();
    clearTimeout(terminalTimer);
    terminalTimer = setTimeout(() => {
      terminalReject?.(new Error(`${mode} 在停止后 60 秒内没有收到整理终态`));
      socket.terminate();
    }, 60_000);
    const finish = await speech.finish(SPEECH_FLOW_ASR_FINISH_TIMEOUT_MS);
    if (speechFailure) throw speechFailure;
    if (finish !== 'finalized') {
      throw new Error(`${mode} 识别终态为 ${finish}，不是 finalized`);
    }
    socket.send(JSON.stringify({ type: 'stop' }));
    const result = await terminal;
    // Transcript sent by this probe to the server, simply reassemble the final segment that was sent earlier.
    // The server no longer sends back a transcript—that is a fact already held by the client.
    const transcript = rawFinals.join('');
    if (!transcript.trim()) throw new Error(`${mode} 没有得到真实转录文本`);
    if (!result.refinedText.trim()) throw new Error(`${mode} 没有得到整理结果`);
    if (result.quality !== (mode === 'command' ? 'instruction' : 'formatted'))
      throw new Error(`${mode} 终态质量不符合模式`);
    if (mode === 'dictation' && latestRevision < 1) throw new Error(`${mode} 没有收到权威草稿快照`);
    return {
      mode,
      provider: issued.providerGrant.provider,
      transcript,
      rawFinals,
      refinedText: result.refinedText,
      revisionCount,
      latestRevision,
      quality: result.quality,
      elapsedMs: Date.now() - startedAt,
      providerReadyMs,
      firstTextMs,
      stopTailMs: Date.now() - stopAt,
    };
  } finally {
    clearTimeout(terminalTimer);
    speech.abort();
    socket.close();
  }
}

async function executeCommand(token: string, instruction: string): Promise<void> {
  const body = {
    requestId: `release-command-${Date.now()}`,
    text: '今天下午三点开会。',
    instruction,
    vocabulary: [],
  };
  const call = () =>
    fetch(`${baseUrl}/api/v1/commands`, {
      method: 'POST',
      headers: {
        ...clientHeaders,
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    });
  const response = await call();
  if (!response.ok) throw new Error(`指令执行失败：HTTP ${response.status}`);
  const first = COMMAND_RESULT_SCHEMA.parse(await response.json());
  if (!first.text.trim() || first.text === body.text || first.requestId !== body.requestId)
    throw new Error('语音指令未产生有效改写');
  // The requestId of the Commands API is a one-time unique key; shared results are retried only during transit, and completed requests must be rejected.
  const replay = await call();
  const error = API_ERROR_RESPONSE_SCHEMA.safeParse(await replay.json());
  if (replay.status !== 409 || !error.success || error.data.code !== 'conflict')
    throw new Error('已完成指令的重复提交没有返回 409 conflict');
  log('语音指令改写与已完成指令重复提交拒绝通过');
}

async function disconnectWithRecoverableDraft(token: string): Promise<void> {
  const ticket = await issueTicket(token);
  await new Promise<void>((resolve, reject) => {
    const socket = new WebSocket(websocketUrl(ticket.channelPath, ticket.ticket), {
      headers: clientHeaders,
    });
    let retainedDraft = false;
    const timer = setTimeout(() => {
      socket.terminate();
      reject(new Error('恢复探针没有在 30 秒内获得可保留的草稿'));
    }, 30_000);
    socket.on('open', () =>
      socket.send(
        JSON.stringify({
          type: 'start',
          config: {
            mode: 'dictation',
            outputLanguage: 'auto',
            spokenLanguages: ['zh'],
            vocabulary: [],
          },
        }),
      ),
    );
    socket.on('message', (raw) => {
      const parsed = SPEECH_FLOW_SERVER_MESSAGE_SCHEMA.safeParse(JSON.parse(raw.toString()));
      if (!parsed.success) {
        clearTimeout(timer);
        socket.terminate();
        reject(new Error('恢复探针响应不符合契约'));
        return;
      }
      const message = parsed.data;
      if (message.type === 'ready')
        socket.send(
          JSON.stringify({
            type: 'transcript_final',
            text: '发布恢复验证。',
            language: 'zh',
            startMs: 0,
            endMs: 1000,
          }),
        );
      if (message.type === 'draft_snapshot' && message.formattedText.trim()) {
        retainedDraft = true;
        socket.terminate();
      }
      if (message.type === 'error') {
        clearTimeout(timer);
        socket.terminate();
        reject(new Error(`恢复探针失败：${message.reason}`));
      }
    });
    socket.on('error', () => {
      clearTimeout(timer);
      reject(new Error('恢复探针文本通道错误'));
    });
    socket.on('close', () => {
      clearTimeout(timer);
      if (retainedDraft) resolve();
      else reject(new Error('恢复探针断连前没有可保留草稿'));
    });
  });
  log('恢复探针已取得草稿并主动断连', '随后以新 run 验证口述模式和指令模式都能重新完成');
}

function comparable(text: string): string {
  return text.toLocaleLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function printResult(result: ProbeResult): void {
  console.log('\n────────────────────────────────');
  console.log(`模式：${result.mode}`);
  console.log(`供应商：${result.provider}`);
  console.log(`转录：${result.transcript}`);
  console.log(`结果：${result.refinedText}`);
  console.log(
    `revision：${result.revisionCount}/${result.latestRevision}  quality：${result.quality}  provider ready：${result.providerReadyMs}ms  首字：${result.firstTextMs}ms  停止尾延迟：${result.stopTailMs}ms  总耗时：${result.elapsedMs}ms`,
  );
}

async function main(): Promise<void> {
  assertProbeEncoderAvailable();
  const token = await accessToken();
  if (process.env['PROBE_RECOVERY'] === '1') await disconnectWithRecoverableDraft(token);
  let { pcm, durationMs } = readPcmWav(audioPath);
  const audioLimitMs = Number(process.env['PROBE_AUDIO_LIMIT_MS'] ?? 0);
  if (Number.isFinite(audioLimitMs) && audioLimitMs > 0 && audioLimitMs < durationMs) {
    const limitedBytes =
      Math.floor((audioLimitMs * AUDIO_FORMAT.sampleRateHz * 2) / 1_000 / FRAME_BYTES) *
      FRAME_BYTES;
    pcm = pcm.subarray(0, limitedBytes);
    durationMs = Math.round((pcm.byteLength / 2 / AUDIO_FORMAT.sampleRateHz) * 1_000);
  }
  if (pcm.byteLength < AUDIO_FORMAT.sampleRateHz * 2) throw new Error('探针音频不足 1 秒');

  const matrix = (process.env['PROBE_MATRIX'] ?? 'dictation,command')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  if (matrix.length === 0 || matrix.some((value) => !['dictation', 'command'].includes(value))) {
    throw new Error('PROBE_MATRIX 只允许 dictation、command');
  }
  log('开始录音 Provider-Direct 探针', `${audioPath} duration_ms=${durationMs}`);
  const results: ProbeResult[] = [];
  const expected = (process.env['PROBE_EXPECT'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const forbidden = (process.env['PROBE_FORBID'] ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  for (const entry of matrix) {
    const input =
      entry === 'command'
        ? readPcmWav(
            process.env['PROBE_COMMAND_AUDIO'] ??
              (() => {
                throw new Error('指令模式需要 PROBE_COMMAND_AUDIO');
              })(),
          )
        : { pcm, durationMs };
    const ticket = await issueTicket(token);
    const result = await runDestination(ticket, entry as ProbeMode, input.pcm, input.durationMs);
    if (entry === 'command') await executeCommand(token, result.refinedText);
    results.push(result);
    // First print the actual Raw/end draft, then execute the semantic gatekeeping; retain evidence for manual diagnosis in case of failure.
    printResult(result);
    for (const value of entry === 'dictation' ? expected : []) {
      if (!comparable(result.refinedText).includes(comparable(value))) {
        throw new Error(`${entry} 成稿缺少语义断言「${value}」`);
      }
    }
    for (const value of entry === 'dictation' ? forbidden : []) {
      if (result.refinedText.toLocaleLowerCase().includes(value.toLocaleLowerCase())) {
        throw new Error(`${entry} 成稿仍含禁止内容「${value}」`);
      }
    }
    const qualityViolations =
      entry === 'dictation' ? dictationOutputViolations(result.transcript, result.refinedText) : [];
    if (qualityViolations.length > 0) {
      throw new Error(`${entry} 成稿表面质量失败：${qualityViolations.join('；')}`);
    }
  }
  const reportPath = process.env['PROBE_REPORT_PATH'];
  if (reportPath) {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(
      reportPath,
      `${JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          audioPath,
          audioDurationMs: durationMs,
          expected,
          forbidden,
          results,
        },
        null,
        2,
      )}\n`,
    );
    console.log(`报告：${reportPath}`);
  }

  console.log('\n✓ 完整快照、实时节奏 Provider-Direct 链路全部通过');
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error('\n探针失败：', error instanceof Error ? error.message : error);
    process.exit(1);
  },
);
