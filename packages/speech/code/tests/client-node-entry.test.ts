import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

// Any server-side module fails to enter the client-side transfer loading closure, rather than just checking the text in the facade file.
vi.mock('../src/env.js', () => {
  throw new Error('客户端不能加载服务端环境');
});
vi.mock('../src/file/direct-grant.js', () => {
  throw new Error('客户端不能签发文件授权');
});
vi.mock('../src/providers/transcribe-grant.js', () => {
  throw new Error('客户端不能签发 grant');
});
vi.mock('../src/providers/transcribe-vocabulary.js', () => {
  throw new Error('客户端不能管理词表');
});
vi.mock('@aws-sdk/client-transcribe', () => {
  throw new Error('客户端不能加载 AWS 管理 SDK');
});
vi.mock('@aws-sdk/credential-provider-node', () => {
  throw new Error('客户端不能加载长期身份链');
});

import * as client from '../src/client-node-entry.js';
import * as browser from '../src/client-entry.js';

describe('Node 客户端窄入口', () => {
  it('两种客户端入口只暴露临时 grant 连接器和共享契约', () => {
    expect(Object.keys(client).sort()).toEqual([
      'SpeechError',
      'connectSpeechStreamWithGrantOnNode',
      'speechClientGrantSchema',
      'speechProviderSchema',
    ]);
    expect(Object.keys(browser).sort()).toEqual([
      'SpeechError',
      'connectSpeechStreamWithGrant',
      'speechClientGrantSchema',
      'speechProviderSchema',
    ]);
  });

  it('Node 入口保留建连前的 grant 拒绝行为，不取得长期凭据或打开网络', () => {
    expect(() =>
      client.connectSpeechStreamWithGrantOnNode({
        grant: {
          version: 1,
          provider: 'soniox',
          model: 'stt-rt-v5',
          region: 'us',
          credentialSecret: 'temporary-grant-only',
          websocketUrl: 'wss://untrusted.example/socket',
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          maxSessionSeconds: 60,
        },
        sampleRateHz: 16_000,
        handlers: {},
      }),
    ).toThrow(expect.objectContaining({ code: 'invalid_grant' }));
  });

  it('运行时入口只在 Node 条件可用，发布映射指向同一窄 facade', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(pkg.exports['./client-node']).toEqual({
      types: './dist/client-node-entry.d.ts',
      node: { import: './dist/client-node-entry.js', default: './dist/client-node-entry.js' },
    });
  });
});
