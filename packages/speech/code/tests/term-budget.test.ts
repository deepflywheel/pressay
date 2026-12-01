import { describe, expect, it } from 'vitest';

import { SonioxSession } from '../src/providers/soniox.js';
import { applyTermBudget, SONIOX_TERM_BUDGET } from '../src/providers/term-budget.js';
import type { ProviderSessionConfig } from '../src/providers/protocol.js';

function config(terms: readonly string[]): ProviderSessionConfig {
  return {
    credentialSecret: 'x'.repeat(24),
    websocketUrl: 'wss://example.test/v3/ws',
    model: 'test-model',
    sampleRateHz: 16_000,
    languageHints: [],
    context: { terms },
  } as unknown as ProviderSessionConfig;
}

describe('供应商热词预算', () => {
  it('保持调用方给定的优先级顺序，只做截断不做排序', () => {
    const result = applyTermBudget(['甲', '乙', '丙'], {
      maxTerms: 2,
      maxTermLength: 10,
      maxTotalChars: 100,
    });
    expect(result.terms).toEqual(['甲', '乙']);
    expect(result.dropped).toBe(1);
  });

  it('超长词条整条丢弃，绝不截断成一个错误拼写', () => {
    const long = 'DeepFlywheel Analytics Platform';
    const result = applyTermBudget([long, '飞轮'], {
      maxTerms: 10,
      maxTermLength: 10,
      maxTotalChars: 100,
    });
    expect(result.terms).toEqual(['飞轮']);
    expect(result.dropped).toBe(1);
  });

  it('大小写重复只保留优先级更高的那一条', () => {
    const result = applyTermBudget(['SampleProduct', 'sampleproduct'], SONIOX_TERM_BUDGET);
    expect(result.terms).toEqual(['SampleProduct']);
  });

  it('总字符预算先于条数上限生效', () => {
    const result = applyTermBudget(['abcde', 'fghij', 'k'], {
      maxTerms: 10,
      maxTermLength: 10,
      maxTotalChars: 10,
    });
    expect(result.terms).toEqual(['abcde', 'fghij']);
    expect(result.dropped).toBe(1);
  });

  /**
   * url-encoded billing stress test: A Chinese character is percent-encoded into 9 characters.
   * Charged per character will systematically underestimate by nine times. Providers must use this billing method when encoding hot words into connection addresses.
   */
  it('url-encoded 计费按编码后的真实开销记账', () => {
    const result = applyTermBudget(['中文词', 'ascii'], {
      maxTerms: 10,
      maxTermLength: 10,
      maxTotalChars: 30,
    });
    expect(result.terms).toEqual(['中文词', 'ascii']);

    const encoded = applyTermBudget(['中文词', 'ascii'], {
      maxTerms: 10,
      maxTermLength: 10,
      maxTotalChars: 30,
      measure: 'url-encoded',
    });
    expect(encoded.terms).toEqual(['中文词']);
    expect(encoded.dropped).toBe(1);
  });
});

describe('Soniox 握手', () => {
  it('context.terms 受预算约束', () => {
    const terms = Array.from({ length: 1_000 }, (_, index) => `term${String(index)}`);
    const message = JSON.parse(new SonioxSession(config(terms)).openMessages()[0] ?? '{}') as {
      context?: { terms?: string[] };
    };
    expect(message.context?.terms?.length).toBeLessThanOrEqual(SONIOX_TERM_BUDGET.maxTerms);
  });
});
