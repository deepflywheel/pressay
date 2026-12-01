import type { SpeechProvider, SpeechRegion } from './contract.js';

export type SpeechTransport = 'product-relay' | 'direct-grant';

/** 供应商 endpoint 是包内知识；产品 env 只做部署期覆盖且生产必须留在供应商域名内。 */
export const PROVIDER_ENDPOINTS: Record<
  SpeechProvider,
  { readonly websocketUrl: string; readonly restApiBaseUrl?: string }
> = {
  soniox: {
    websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
    restApiBaseUrl: 'https://api.soniox.com',
  },
  bailian: {
    websocketUrl: 'wss://dashscope.aliyuncs.com/api-ws/v1/inference',
    restApiBaseUrl: 'https://dashscope.aliyuncs.com',
  },
};

/**
 * 产品部署期固定的语音选择（DF_SPEECH_* env 解析结果）。
 * product-relay：产品后端消费音频，需要模型与语言策略；
 * direct-grant：后端只签发短期 grant，模型与语言策略由受信任客户端常量持有。
 */
export type SpeechProfile =
  | {
      readonly transport: 'product-relay';
      readonly provider: SpeechProvider;
      readonly model: string;
      readonly languageHintsStrict: boolean;
      readonly enableEndpointDetection: boolean;
    }
  | {
      readonly transport: 'direct-grant';
      readonly provider: SpeechProvider;
      readonly model: string;
      readonly region: SpeechRegion;
      /** grant 的 max_session_duration 不得超过它。 */
      readonly maxSessionSeconds: number;
      readonly grantTtlSeconds: number;
    };

/** 判定 host 是否属于供应商自有域名；客户端与生产 endpoint 覆盖共用此边界。 */
/**
 * 从 wss URL 提取小写主机名；非 wss、带凭据或畸形 authority 返回 null。
 * 受信任客户端跨 Electron、浏览器与 React Native 运行；RN 内建 URL polyfill
 * 的 protocol/hostname getter 会直接抛错，端点校验因此使用自包含解析。
 */
export function parseWssHostname(raw: string): string | null {
  const authority = /^wss:\/\/([^/?#]+)(?:[/?#]|$)/i.exec(raw)?.[1];
  if (!authority || authority.includes('@')) return null;
  const hostname = authority.startsWith('[')
    ? authority.slice(0, authority.indexOf(']') + 1)
    : authority.split(':')[0];
  return hostname ? hostname.toLowerCase() : null;
}

export function isProviderHost(
  provider: SpeechProvider,
  hostname: string,
): boolean {
  const host = hostname.toLowerCase();
  if (provider === 'soniox') {
    return host === 'soniox.com' || host.endsWith('.soniox.com');
  }
  return host === 'dashscope.aliyuncs.com';
}
