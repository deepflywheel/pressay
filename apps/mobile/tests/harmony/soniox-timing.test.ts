import { expect, it, vi } from 'vitest';
const path = '../../harmony/entry/src/main/ets/ime/ProviderAdapters';

vi.mock('@ohos.util', () => ({ default: {} }));

it.each([true, false])(
  'Soniox keeps spoken timing across punctuation, isFinal=%s',
  async (isFinal) => {
    const { createProviderAdapter } = await import(path);
    const adapter = createProviderAdapter('soniox')!;
    const tokens = [
      { text: ' “' },
      { text: 'word', start_ms: 200, end_ms: 1100 },
      { text: '!”', end_ms: 5200 },
      { text: ' ' },
    ].map((token) => ({ ...token, is_final: isFinal }));
    expect(adapter.decode({ tokens })).toEqual([
      { kind: 'transcript', text: ' “word!” ', language: null, isFinal, startMs: 200, endMs: 1100 },
    ]);
  },
);
