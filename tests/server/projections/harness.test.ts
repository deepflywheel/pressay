import { describe, expect, it } from 'vitest';

import {
  scanErrorCodeLiterals,
  scanMessageTypeLiterals,
  scanPathLiterals,
  websocketFiles,
  type SourceFile,
} from '../../../packages/contracts/testing/client-projection.js';

function sourceFile(source: string): SourceFile {
  return { path: 'apps/server/fixture.ts', source, lines: source.split(/\r?\n/u) };
}

describe('投影扫描器语法覆盖', () => {
  it('同一行多个路径与跨行模板路径都被发现，注释中的假路径不计', () => {
    const file = sourceFile(`
      // '/v1/comment-only'
      const paths = ['/v1/first', '/api/v1/second'];
      const channel = \`/ws/speech/runs/\${runId}\`;
    `);

    expect(scanPathLiterals([file]).map((finding) => finding.path)).toEqual([
      '/api/v1/first',
      '/api/v1/second',
      '/ws/speech/runs/',
    ]);
  });

  it('TSX 文案与 Astro HTML/注释不会被误认成脚本字面量', () => {
    const tsx: SourceFile = {
      path: 'fixture.tsx',
      source: `const endpoint = '/v1/real'; export const View = () => <p>don't scan /v1/text</p>;`,
      lines: [],
    };
    const astro: SourceFile = {
      path: 'fixture.astro',
      source: `---\nconst endpoint = '/v1/frontmatter';\n---\n<!-- /v1/comment -->\n<p>don't scan /v1/html</p>\n<script>const runtime = '/v1/runtime';</script>`,
      lines: [],
    };

    expect(scanPathLiterals([tsx, astro]).map((finding) => finding.path)).toEqual([
      '/api/v1/real',
      '/api/v1/frontmatter',
      '/api/v1/runtime',
    ]);
  });

  it('跨行、计算属性与反向比较中的错误码均被发现，注释不计', () => {
    const file = sourceFile(`
      // const ignored = { code: 'comment_only' };
      const response = {
        ['code']:
          'quota_exhausted',
      };
      if ('unauthorized' === response.code) throw new Error();
    `);

    expect(
      scanErrorCodeLiterals([file], new Set(['unauthorized'])).map((finding) => finding.value),
    ).toEqual(['quota_exhausted', 'unauthorized']);
  });

  it('只按真实 SpeechErrorCode 类型放行语音域，HTTP 与未绑定的同名错误仍阻断', () => {
    const file = sourceFile(`
      import {SpeechError} from '@deepflywheel/speech/client';
      declare const speech: SpeechError;
      if (speech.code === 'audio_encoding_failed') recover();
      if ('unauthorized' === speech.code) reconnect();
      const response = {code: 'audio_encoding_failed'};
      if (response.code === 'audio_encoding_failed') recover();
      if (response.code === 'unauthorized') login();
      type SpeechErrorCode = 'audio_encoding_failed';
      declare const spoof: {code: SpeechErrorCode};
      if (spoof.code === 'audio_encoding_failed') recover();
    `);

    expect(
      scanErrorCodeLiterals([file], new Set(['unauthorized'])).map((finding) => finding.value),
    ).toEqual([
      'audio_encoding_failed',
      'audio_encoding_failed',
      'unauthorized',
      'audio_encoding_failed',
    ]);
  });

  it('候选类型经其他源码转出时仍解析真实声明，并阻断跨文件的同名伪造', () => {
    const types: SourceFile = {
      ...sourceFile(`
        import type {SpeechErrorCode as ActualCode} from '@deepflywheel/speech/client';
        export interface ProviderFailure {code: ActualCode}
        type SpeechErrorCode = 'audio_encoding_failed';
        export interface FakeFailure {code: SpeechErrorCode}
      `),
      path: 'apps/server/projection-types.ts',
    };
    const file = sourceFile(`
      import type {ProviderFailure, FakeFailure} from './projection-types.js';
      declare const provider: ProviderFailure;
      declare const fake: FakeFailure;
      if (provider.code === 'audio_encoding_failed') recover();
      if (fake.code === 'audio_encoding_failed') recover();
      const contextual: ProviderFailure = {code: 'audio_encoding_failed'};
    `);

    expect(scanErrorCodeLiterals([types, file], new Set()).map((finding) => finding.value)).toEqual(
      ['audio_encoding_failed'],
    );
  });

  it('无候选的全局声明与模块扩充仍参与类型解析', () => {
    const global: SourceFile = {
      ...sourceFile(
        `interface AmbientFailure {code: import('@deepflywheel/speech/client').SpeechErrorCode}`,
      ),
      path: 'apps/server/projection-global.ts',
    };
    const augmentation: SourceFile = {
      ...sourceFile(`
        export {};
        declare global {
          interface AugmentedFailure {code: import('@deepflywheel/speech/client').SpeechErrorCode}
        }
      `),
      path: 'apps/server/projection-augmentation.ts',
    };
    const file = sourceFile(`
      export {};
      declare const ambient: AmbientFailure;
      declare const augmented: AugmentedFailure;
      if (ambient.code === 'audio_encoding_failed') recover();
      if (augmented.code === 'audio_encoding_failed') recover();
      const http = {code: 'unauthorized'};
    `);

    expect(scanErrorCodeLiterals([file, global, augmentation], new Set(['unauthorized']))).toEqual([
      { file: file.path, line: 7, value: 'unauthorized' },
    ]);
  });

  it('识别 ws 默认别名构造器，并从 AST 收集消息类型', () => {
    const holder = sourceFile(`
      import Socket from 'ws';
      import type { SpeechFlowServerMessage } from '@pressay/contracts';
      // new WebSocket('comment-only');
      const socket = new Socket(url);
      socket.send(JSON.stringify({ ['type']: 'start' }));
      const message = {} as SpeechFlowServerMessage;
      switch (message.type) { case 'ready': break; }
    `);

    expect(websocketFiles([holder])).toEqual([holder]);
    expect(scanMessageTypeLiterals([holder]).map((finding) => finding.value)).toEqual([
      'start',
      'ready',
    ]);
  });

  it('同文件非 wire event.type 不会混入消息集合', () => {
    const holder = sourceFile(`
      import type { SpeechFlowServerMessage } from '@pressay/contracts';
      const socket = new WebSocket(url);
      socket.send(JSON.stringify({type: 'start'}));
      const message = {} as SpeechFlowServerMessage;
      if (message.type === 'ready') consume(message);
      if (event.type === 'partial') consume(event);
    `);

    expect(scanMessageTypeLiterals([holder]).map((finding) => finding.value)).toEqual([
      'start',
      'ready',
    ]);
  });

  it('wire payload 改名、schema 别名与计算 type 属性都不能隐藏新事件', () => {
    const holder = sourceFile(`
      import {
        SPEECH_FLOW_SERVER_MESSAGE_SCHEMA as wireSchema,
        type SpeechFlowServerMessage as WirePayload,
      } from '@pressay/contracts';
      const socket = new WebSocket(url);
      const payload = wireSchema.parse(raw);
      if (payload.type === 'payload_event') consume(payload);
      function consumeTyped(packet: WirePayload) {
        switch (packet['type']) { case 'typed_event': break; }
      }
      const kind = payload['type'];
      if (kind === 'aliased_event') consume(kind);
      if (event.type === 'local_event') consume(event);
    `);

    expect(scanMessageTypeLiterals([holder]).map((finding) => finding.value)).toEqual([
      'payload_event',
      'typed_event',
      'aliased_event',
    ]);
  });
});
