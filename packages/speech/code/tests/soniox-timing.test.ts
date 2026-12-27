import { expect, it } from 'vitest';
import { SonioxSession } from '../src/providers/soniox.js';

const session = () =>
  new SonioxSession({
    provider: 'soniox',
    model: 'test',
    languageHints: [],
    sampleRateHz: 16000,
    credentialSecret: 'test',
    websocketUrl: 'wss://example.test',
  });

for (const type of ['partial', 'final'] as const) {
  it.each([{}, { start_ms: 0, end_ms: 0 }, { start_ms: 5000, end_ms: 5200 }])(
    `${type} keeps punctuation and spaces without using their timestamps %j`,
    (time) => {
      const tokens = [
        { text: ' “', ...time },
        { text: '会议', start_ms: 200, end_ms: 1100 },
        { text: ' 2', start_ms: 1100, end_ms: 2200 },
        { text: '。” ', ...time },
      ].map((token) => ({ ...token, is_final: type === 'final' }));
      expect(session().decode({ tokens })).toEqual([
        { type, text: ' “会议 2。” ', startMs: 200, endMs: 2200 },
      ]);
    },
  );
}
