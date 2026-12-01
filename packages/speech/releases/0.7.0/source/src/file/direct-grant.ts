import { SpeechFileError } from './error.js';
import {
  BAILIAN_FILE_MODEL,
  FILE_ENDPOINTS,
  FILE_GRANT_TTL_SECONDS,
  speechFileGrantSchema,
  ELEVENLABS_FILE_MODEL,
  ELEVENLABS_FILE_GRANT_TTL_SECONDS,
  type SpeechFileGrant,
} from './direct-contract.js';

export function getDirectFileSpeechFromEnv(
  options: {
    env?: Record<string, string | undefined>;
    fetch?: typeof globalThis.fetch;
  } = {},
) {
  const env = options.env ?? process.env;
  const apiKey = env['DF_SPEECH_FILE_API_KEY']?.trim();
  if (env['DF_SPEECH_FILE_PROVIDER'] === 'elevenlabs') {
    const model = env['DF_SPEECH_FILE_MODEL'] ?? ELEVENLABS_FILE_MODEL;
    const region = env['DF_SPEECH_FILE_REGION'] ?? 'us';
    if (!apiKey || model !== ELEVENLABS_FILE_MODEL || region !== 'us') {
      throw new SpeechFileError('invalid_config', 'ElevenLabs 文件直传配置无效', false);
    }
    return {
      provider: 'elevenlabs' as const,
      model,
      region,
      async issueGrant(): Promise<SpeechFileGrant> {
        const startedAt = Date.now();
        let response: Response;
        try {
          response = await (options.fetch ?? globalThis.fetch)(
            'https://api.elevenlabs.io/v1/single-use-token/batch_scribe',
            {
              method: 'POST',
              headers: { 'xi-api-key': apiKey },
              signal: AbortSignal.timeout(10_000),
              redirect: 'error',
            },
          );
        } catch {
          throw new SpeechFileError('unavailable', '文件授权请求失败', false);
        }
        if (!response.ok)
          throw new SpeechFileError(
            response.status === 429 ? 'rate_limited' : 'unauthorized',
            '文件授权被拒绝',
            false,
          );
        const payload = (await response.json().catch(() => null)) as { token?: unknown } | null;
        const parsed = speechFileGrantSchema.safeParse({
          version: 1,
          provider: 'elevenlabs',
          model,
          region,
          credentialSecret: payload?.token,
          expiresAt: new Date(startedAt + ELEVENLABS_FILE_GRANT_TTL_SECONDS * 1000).toISOString(),
        });
        if (!parsed.success)
          throw new SpeechFileError('invalid_response', '文件授权响应无效', false);
        return parsed.data;
      },
    };
  }
  const region = env['DF_SPEECH_FILE_REGION'] ?? 'cn';
  const model = env['DF_SPEECH_FILE_MODEL'] ?? BAILIAN_FILE_MODEL;
  if (
    env['DF_SPEECH_FILE_PROVIDER'] !== 'bailian' ||
    !apiKey ||
    model !== BAILIAN_FILE_MODEL ||
    (region !== 'cn' && region !== 'intl')
  ) {
    throw new SpeechFileError('invalid_config', '百炼文件直传配置无效', false);
  }
  const endpoint = FILE_ENDPOINTS[region];
  return {
    provider: 'bailian' as const,
    model,
    region,
    async issueGrant(): Promise<SpeechFileGrant> {
      let response: Response;
      try {
        response = await (options.fetch ?? globalThis.fetch)(
          `${new URL(endpoint).origin}/api/v1/tokens?expire_in_seconds=${FILE_GRANT_TTL_SECONDS}`,
          {
            method: 'POST',
            headers: { authorization: `Bearer ${apiKey}` },
            signal: AbortSignal.timeout(10_000),
            redirect: 'error',
          },
        );
      } catch {
        throw new SpeechFileError('unavailable', '文件授权请求失败', false);
      }
      if (!response.ok)
        throw new SpeechFileError(
          response.status === 429 ? 'rate_limited' : 'unauthorized',
          '文件授权被拒绝',
          false,
        );
      const payload = (await response.json().catch(() => null)) as {
        token?: unknown;
        expires_at?: unknown;
      } | null;
      const expires = typeof payload?.expires_at === 'number' ? payload.expires_at * 1000 : NaN;
      if (
        !Number.isFinite(expires) ||
        expires <= Date.now() ||
        expires > Date.now() + (FILE_GRANT_TTL_SECONDS + 5) * 1000
      ) {
        throw new SpeechFileError('invalid_response', '文件授权有效期无效', false);
      }
      const parsed = speechFileGrantSchema.safeParse({
        version: 1,
        provider: 'bailian',
        model,
        region,
        credentialSecret: payload?.token,
        expiresAt: new Date(expires).toISOString(),
      });
      if (!parsed.success) throw new SpeechFileError('invalid_response', '文件授权响应无效', false);
      return parsed.data;
    },
  };
}
