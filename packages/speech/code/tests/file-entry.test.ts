import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@aws-sdk/client-transcribe', () => {
  throw new Error('文件直传不能加载 AWS 管理 SDK');
});
vi.mock('@aws-sdk/credential-provider-node', () => {
  throw new Error('文件直传不能加载 AWS 身份链');
});

import * as grants from '../src/file-server-entry.js';
import * as client from '../src/file-client-node-entry.js';

describe('独立文件入口', () => {
  it('移除异步文件导出和对象引用探测，只保留 Node 授权与直传入口', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    for (const removed of ['./file', './file-grant', './file-client']) {
      expect(pkg.exports).not.toHaveProperty(removed);
    }
    expect(pkg.scripts).not.toHaveProperty('probe:file');
    for (const entry of ['./file-server', './file-client-node']) {
      expect(Object.keys(pkg.exports[entry])).toEqual(['types', 'node']);
    }
    expect(Object.keys(grants).sort()).toEqual(['SpeechFileError', 'getDirectFileSpeechFromEnv']);
    expect(Object.keys(client).sort()).toEqual([
      'SpeechFileError',
      'inspectOggOpus',
      'speechFileGrantSchema',
      'transcribeFileWithGrant',
    ]);
    expect(client.SpeechFileError).toBe(grants.SpeechFileError);
    expect(readFileSync(new URL('../src/client-entry.ts', import.meta.url), 'utf8')).not.toContain(
      'file',
    );
  });

  it('文件配置不读取实时长期 key、模型或 provider', () => {
    expect(() =>
      grants.getDirectFileSpeechFromEnv({
        env: {
          DF_SPEECH_PROVIDER: 'soniox',
          DF_SPEECH_PROVIDER_API_KEY: 'realtime-only',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    const runtime = grants.getDirectFileSpeechFromEnv({
      env: {
        DF_SPEECH_FILE_PROVIDER: 'bailian',
        DF_SPEECH_FILE_API_KEY: 'file-only',
        DF_SPEECH_MODEL: 'not-a-file-model',
      },
    });
    expect(runtime.provider).toBe('bailian');
  });

  it.each(['soniox', 'aws-transcribe'])('拒绝已移除的文件供应商 %s，不调用上游', (provider) => {
    const fetch = vi.fn();
    expect(() =>
      grants.getDirectFileSpeechFromEnv({
        fetch,
        env: {
          DF_SPEECH_FILE_PROVIDER: provider,
          DF_SPEECH_FILE_API_KEY: 'old-file-key',
        },
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_config' }));
    expect(fetch).not.toHaveBeenCalled();
    expect(
      client.speechFileGrantSchema.safeParse({
        version: 1,
        provider,
        model: 'retired-file-model',
        region: 'us',
        credentialSecret: 'old-file-key',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }).success,
    ).toBe(false);
  });
});

it.each([
  ['stereo-48k-cbr-96k', 2, 48_000],
  ['mono-24k-vbr-48k', 1, 24_000],
  ['three-channel-48k-vbr-128k', 3, 48_000],
] as const)(
  'Ogg解析返回原始元数据和独立于输入采样率的时长：%s',
  (fixture, channels, inputSampleRate) => {
    const audio = readFileSync(new URL(`./fixtures/ogg-opus/${fixture}.ogg`, import.meta.url));
    expect(client.inspectOggOpus(audio)).toMatchObject({
      durationSamples48k: 48_000,
      channels,
      inputSampleRate,
      byteLength: audio.length,
      sealed: true,
    });
  },
);
