import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Generate protocol consistency fixtures from TS implementation (dist build product);
// The TS adapter is the sole source of truth for the protocol. The mirrored implementation (Android IME Kotlin) must align with each item individually.
// Run: pnpm build && node scripts/generate-provider-conformance.mjs
const { createProviderSession } = await import('../dist/providers/factory.js');
const { isProviderHost } = await import('../dist/profile.js');

const FIXTURE_INPUT = {
  sampleRateHz: 16_000,
  credentialSecret: 'fixture-secret-0123456789abcdef',
  terms: ['SampleProduct', 'DeepFlywheel', '语音输入'],
  languageHints: ['zh', 'en'],
};

const PROVIDERS = {
  soniox: {
    model: 'stt-rt-v5',
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    networkFrameBytes: 640,
    hostCases: [
      'stt-rt.soniox.com',
      'soniox.com',
      'attacker-soniox.com',
      'soniox.com.attacker.invalid',
    ],
  },
  bailian: {
    model: 'qwen-audio-3.0-asr-flash-streaming',
    websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    networkFrameBytes: 640,
    hostCases: [
      'dashscope.aliyuncs.com',
      'aliyuncs.com',
      'attacker-dashscope.aliyuncs.com',
      'dashscope.aliyuncs.com.attacker.invalid',
    ],
  },
};

const DECODE_CASES = {
  soniox: [
    { name: 'processed-empty-tokens', message: { tokens: [], total_audio_proc_ms: 240 } },
    {
      name: 'processed-with-finalized',
      message: {
        tokens: [{ text: '尾句', is_final: true }],
        total_audio_proc_ms: 320,
        finished: true,
      },
    },
    {
      name: 'final+partial 与语言权重',
      message: {
        tokens: [
          { text: '你好', is_final: true, language: 'zh', start_ms: 0, end_ms: 400 },
          { text: '，', is_final: true, language: 'zh', start_ms: 400, end_ms: 400 },
          { text: ' wor', is_final: false, language: 'en', start_ms: 400, end_ms: 700 },
        ],
      },
    },
    {
      name: '控制 token 被过滤',
      message: {
        tokens: [
          { text: '<end>', is_final: true },
          { text: 'done', is_final: true, language: 'en', start_ms: 0, end_ms: 100 },
        ],
      },
    },
    { name: 'finished 终态', message: { finished: true, tokens: [] } },
    { name: 'fin token 终态', message: { tokens: [{ text: '<fin>', is_final: true }] } },
    { name: '凭据错误不可重试', message: { error_code: 401, error_message: 'unauthorized' } },
    { name: '服务错误可重试', message: { error_code: 500, error_message: 'oops' } },
  ],
  bailian: [
    { name: 'task-started 就绪', message: { header: { event: 'task-started', task_id: 'x' } } },
    {
      name: 'result partial',
      message: {
        header: { event: 'result-generated' },
        payload: { output: { sentence: { text: '你好', sentence_end: false, begin_time: 0 } } },
      },
    },
    {
      name: 'result final 带语言',
      message: {
        header: { event: 'result-generated' },
        payload: {
          output: {
            sentence: {
              text: '你好，世界',
              sentence_end: true,
              begin_time: 0,
              end_time: 900,
              language: 'zh',
            },
          },
        },
      },
    },
    {
      name: '空文本忽略',
      message: {
        header: { event: 'result-generated' },
        payload: { output: { sentence: { text: '  ', sentence_end: false } } },
      },
    },
    { name: 'task-finished 终态', message: { header: { event: 'task-finished' } } },
    {
      name: '凭据错误不可重试',
      message: { header: { event: 'task-failed', error_code: 'InvalidApiKey' } },
    },
    {
      name: '限流可重试',
      message: { header: { event: 'task-failed', error_code: 'Throttling.RateQuota' } },
    },
  ],
};

function projectEvent(event) {
  if (event.type === 'ready') return { kind: 'ready' };
  if (event.type === 'audio_progress')
    return { kind: 'audio_progress', processedAudioMs: event.processedAudioMs };
  if (event.type === 'partial') return { kind: 'partial', text: event.text };
  if (event.type === 'final') {
    return {
      kind: 'final',
      text: event.text,
      ...(event.language ? { language: event.language } : {}),
    };
  }
  if (event.type === 'finalized') return { kind: 'finalized' };
  if (event.type === 'error') return { kind: 'error', retryable: event.retryable };
  throw new Error(`未知事件类型 ${event.type}`);
}

function normalizeTaskId(rawMessage) {
  const message = JSON.parse(rawMessage);
  if (message?.header?.task_id) message.header.task_id = '<TASK_ID>';
  return message;
}

function buildProviderFixture(provider) {
  const session = createProviderSession({
    provider,
    model: PROVIDERS[provider].model,
    credentialSecret: FIXTURE_INPUT.credentialSecret,
    websocketUrl: PROVIDERS[provider].websocketUrl,
    sampleRateHz: FIXTURE_INPUT.sampleRateHz,
    languageHints: FIXTURE_INPUT.languageHints,
    context: { terms: FIXTURE_INPUT.terms },
  });
  const decodeSession = createProviderSession({
    provider,
    model: PROVIDERS[provider].model,
    credentialSecret: FIXTURE_INPUT.credentialSecret,
    websocketUrl: PROVIDERS[provider].websocketUrl,
    sampleRateHz: FIXTURE_INPUT.sampleRateHz,
    languageHints: FIXTURE_INPUT.languageHints,
    context: { terms: FIXTURE_INPUT.terms },
  });
  return {
    model: PROVIDERS[provider].model,
    websocketUrl: PROVIDERS[provider].websocketUrl,
    networkFrameBytes: PROVIDERS[provider].networkFrameBytes,
    hostCases: PROVIDERS[provider].hostCases.map((host) => ({
      host,
      trusted: isProviderHost(provider, host),
    })),
    url: session.buildUrl().toString(),
    headers: session.headers() ?? {},
    readyOnOpen: session.readyOnOpen(),
    openMessages: session.openMessages().map(normalizeTaskId),
    finishMessages: session.finishMessages().map(normalizeTaskId),
    // decode uses independent sessions: internal state such as language weights evolves in the order of actual messages.
    decodeCases: DECODE_CASES[provider].map((testCase) => ({
      name: testCase.name,
      message: testCase.message,
      events: decodeSession.decode(testCase.message).map(projectEvent),
    })),
  };
}

const fixture = {
  comment:
    '由 scripts/generate-provider-conformance.mjs 从 TS 实现生成；TS 与镜像实现共同的回放门禁，不得手改。',
  input: FIXTURE_INPUT,
  providers: Object.fromEntries(
    Object.keys(PROVIDERS).map((provider) => [provider, buildProviderFixture(provider)]),
  ),
};

const outputDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
mkdirSync(outputDir, { recursive: true });
writeFileSync(
  path.join(outputDir, 'provider-conformance.json'),
  `${JSON.stringify(fixture, null, 2)}\n`,
);
console.log('fixtures/provider-conformance.json 已生成');
