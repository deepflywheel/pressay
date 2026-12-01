import { isProviderHost, parseWssHostname } from './profile.js';
import {
  legacySpeechClientGrantSchema,
  SpeechError,
  speechClientGrantSchema,
  type LegacySpeechClientGrant,
  type SpeechClientGrant,
  type SpeechProvider,
  type SpeechRecognitionContext,
  type SpeechStream,
  type SpeechStreamHandlers,
} from './contract.js';
import { createProviderSession } from './providers/factory.js';
import { InternalSpeechStream, validateStreamOptions } from './stream.js';
import { createBrowserSocket } from './transport/browser-socket.js';
import {
  createReactNativeSocket,
  isReactNativeRuntime,
} from './transport/react-native-socket.js';
import type { SpeechSocketFactory } from './transport/socket.js';

const CLOCK_SKEW_TOLERANCE_MS = 30_000;

interface CommonConnectOptions {
  readonly languageHintsStrict?: boolean;
  readonly enableEndpointDetection?: boolean;
  readonly sampleRateHz: number;
  readonly languageHints?: readonly string[];
  readonly context?: SpeechRecognitionContext;
  readonly handlers: SpeechStreamHandlers;
  readonly maxPendingFrames?: number;
  readonly connectTimeoutMs?: number;
}

export type ConnectSpeechClientGrantOptions = CommonConnectOptions & (
  | { readonly grant: SpeechClientGrant; readonly provider?: never; readonly model?: never }
  | {
      /** 旧版调用方迁移期兼容面；新调用方必须使用自描述 grant。 */
      readonly grant: LegacySpeechClientGrant;
      readonly provider: SpeechProvider;
      readonly model: string;
    }
);

/**
 * direct-grant 产品的受信任客户端 runtime 入口：
 * 用产品后端签发的自描述短期 grant 直连供应商。provider、模型、区域与 endpoint
 * 均由 grant 绑定；业务调用只提供本次识别的语言和显式上下文。
 */
export function connectSpeechStreamWithGrant(
  options: ConnectSpeechClientGrantOptions,
): SpeechStream {
  // RN 的 WebSocket 支持连接期 header，可承载需要 Authorization 的供应商；
  // 浏览器 runtime 没有 header，只走供应商声明的子协议列表，两者皆无时 fail-fast。
  return connectSpeechStreamWithGrantUsingSocket(
    options,
    isReactNativeRuntime() ? createReactNativeSocket : createBrowserSocket,
  );
}

/** 共享校验与协议入口；平台 runtime 只注入自己的 WebSocket transport。 */
export function connectSpeechStreamWithGrantUsingSocket(
  options: ConnectSpeechClientGrantOptions,
  socketFactory: SpeechSocketFactory,
): SpeechStream {
  const fullGrant = speechClientGrantSchema.safeParse(options.grant);
  const legacyGrant = legacySpeechClientGrantSchema.safeParse(options.grant);
  let grant: SpeechClientGrant | LegacySpeechClientGrant;
  let provider: SpeechProvider | undefined;
  let model: string | undefined;
  if (fullGrant.success) {
    grant = fullGrant.data;
    provider = fullGrant.data.provider;
    model = fullGrant.data.model;
  } else if (legacyGrant.success) {
    grant = legacyGrant.data;
    provider = options.provider;
    model = options.model;
  } else {
    throw new SpeechError('invalid_grant', '语音连接授权无效', false);
  }
  // 本地时钟只做粗筛并容忍偏差；供应商是过期判定的最终权威。
  if (Date.parse(grant.expiresAt) <= Date.now() - CLOCK_SKEW_TOLERANCE_MS) {
    throw new SpeechError('invalid_grant', '语音连接授权已过期', false);
  }
  // 音频只允许流向声明供应商的自有域名；被篡改或签发错误的 grant 在建连前拒绝。
  // 端点解析不使用 WHATWG URL：RN 的 URL polyfill 属性 getter 会直接抛错。
  const websocketHost = parseWssHostname(grant.websocketUrl);
  if (
    !provider ||
    !model ||
    !websocketHost ||
    !isProviderHost(provider, websocketHost)
  ) {
    throw new SpeechError(
      'invalid_grant',
      '语音连接授权的 endpoint 不属于声明的供应商',
      false,
    );
  }
  validateStreamOptions(options);
  return new InternalSpeechStream({
    session: createProviderSession({
        provider,
      model,
      ...(options.languageHintsStrict !== undefined
        ? { languageHintsStrict: options.languageHintsStrict }
        : {}),
      ...(options.enableEndpointDetection !== undefined
        ? { enableEndpointDetection: options.enableEndpointDetection }
        : {}),
      credentialSecret: grant.credentialSecret,
      websocketUrl: grant.websocketUrl,
      sampleRateHz: options.sampleRateHz,
      languageHints: options.languageHints ?? [],
      ...(options.context ? { context: options.context } : {}),
    }),
    handlers: options.handlers,
    ...(options.maxPendingFrames !== undefined
      ? { maxPendingFrames: options.maxPendingFrames }
      : {}),
    ...(options.connectTimeoutMs !== undefined
      ? { connectTimeoutMs: options.connectTimeoutMs }
      : {}),
    socketFactory,
  });
}
