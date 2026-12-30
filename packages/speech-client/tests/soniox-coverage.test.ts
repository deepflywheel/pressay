import { connectSpeechStreamWithGrant } from '@deepflywheel/speech/client';
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it.each(['timed', 'untimed', 'separate', 'missing word', 'late punctuation'])(
  'installed Soniox stream with %s preserves every final until the terminal event',
  async (mode) => {
    const socket = new EventTarget();
    vi.stubGlobal(
      'WebSocket',
      class {
        readyState = 1;
        addEventListener = socket.addEventListener.bind(socket);
        send() {}
        close() {}
      },
    );
    const finals: string[] = [];
    const onEnd = vi.fn();
    const stream = connectSpeechStreamWithGrant({
      provider: 'soniox',
      model: 'stt-rt-v5',
      sampleRateHz: 16000,
      grant: {
        credentialSecret: 'temporary-secret',
        websocketUrl: 'wss://stt-rt.soniox.com/transcribe-websocket',
        expiresAt: '2099-01-01T00:00:00.000Z',
      },
      handlers: { onFinal: (e) => finals.push(e.text), onEnd },
    });
    socket.dispatchEvent(new Event('open'));
    await stream.ready;
    expect(stream.sendAudio(new Uint8Array(640))).toBe(true);
    const words = [
      { text: '会议', start_ms: 200, end_ms: 1100, is_final: true },
      { text: '结束', start_ms: 1100, end_ms: 2200, is_final: true },
    ];
    const dot = {
      text: '。',
      is_final: true,
      ...(mode === 'timed' || mode === 'late punctuation' ? { start_ms: 2200, end_ms: 2200 } : {}),
    };
    const missing = mode === 'missing word' || mode === 'late punctuation';
    if (missing) words.pop();
    const batches =
      mode === 'separate' ? [words, [dot]] : mode === 'missing word' ? [words] : [[...words, dot]];
    const finish = stream.finish(500);
    for (const tokens of [...batches, [{ text: '<fin>', is_final: true }]]) {
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ tokens }) }));
    }
    expect(await finish).toBe('finalized');
    expect(finals.join('')).toBe(
      batches
        .flat()
        .map((t) => t.text)
        .join(''),
    );
    expect(onEnd).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'finalized', audioBytes: 640, finalCount: finals.length }),
    );
  },
);
