import path from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { ConnectSpeechClientGrantOptions } from '@deepflywheel/speech/client-node';

import { describe, expect, it, vi } from 'vitest';

import {
  E2E_SPEECH_JOURNAL_ENV,
  E2E_SPEECH_TRANSCRIPTS_ENV,
  resolveSpeechStreamConnector,
} from '../../../src/main/voice/speech-stream-connector.js';

describe('SpeechStream 传输边界', () => {
  it('生产与开发构建不接受 E2E 环境变量降级', () => {
    const environment = {
      [E2E_SPEECH_JOURNAL_ENV]: path.resolve('/tmp/e2e-speech.ndjson'),
      [E2E_SPEECH_TRANSCRIPTS_ENV]: 'invalid-json',
    };

    expect(resolveSpeechStreamConnector(environment, 'production').name).toBe(
      'connectSpeechStreamWithGrantOnNode',
    );
    expect(resolveSpeechStreamConnector(environment, 'development').name).toBe(
      'connectSpeechStreamWithGrantOnNode',
    );
  });

  it('E2E journal 必须是绝对路径', () => {
    expect(() =>
      resolveSpeechStreamConnector({ [E2E_SPEECH_JOURNAL_ENV]: 'relative.ndjson' }, 'e2e'),
    ).toThrow('必须是绝对路径');
  });

  it('示例转录从供应商事件进入，每条连接精确消费一次，不靠服务端伪造', async () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'pressay-speech-fixture-'));
    try {
      const environment = {
        [E2E_SPEECH_JOURNAL_ENV]: path.join(directory, 'speech.ndjson'),
        [E2E_SPEECH_TRANSCRIPTS_ENV]: JSON.stringify(['第一句', '翻译成英文。']),
      };
      const connect = resolveSpeechStreamConnector(environment, 'e2e');
      const onPartial = vi.fn();
      const onFinal = vi.fn();
      const options: ConnectSpeechClientGrantOptions = {
        grant: {
          version: 1,
          provider: 'soniox',
          model: 'fixture',
          region: 'us',
          credentialSecret: 'fixture-secret',
          websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
          expiresAt: '2099-01-01T00:00:00Z',
          maxSessionSeconds: 60,
        },
        sampleRateHz: 16_000,
        handlers: { onPartial, onFinal },
      };
      for (const text of ['第一句', '翻译成英文。']) {
        const stream = connect(options);
        await stream.ready;
        stream.sendAudio(new Uint8Array(40), 200);
        expect(onFinal).not.toHaveBeenCalled();
        stream.sendAudio(new Uint8Array(30), 220);
        stream.sendAudio(new Uint8Array(30), 240);
        expect(onPartial).toHaveBeenCalledExactlyOnceWith({ text });
        expect(onFinal).toHaveBeenCalledExactlyOnceWith({ text, language: 'zh' });
        await stream.finish(0);
        onPartial.mockClear();
        onFinal.mockClear();
      }

      expect(() => connect(options)).toThrow('超出转录夹具');
      expect(() =>
        resolveSpeechStreamConnector(
          { ...environment, [E2E_SPEECH_TRANSCRIPTS_ENV]: '[1]' },
          'e2e',
        ),
      ).toThrow('必须是转录字符串数组');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
