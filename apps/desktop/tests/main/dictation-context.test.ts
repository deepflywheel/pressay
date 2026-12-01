import { describe, expect, it } from 'vitest';
import { trimContextSelection } from '../../src/main/voice/dictation-context.js';

describe('口述输入片段预算', () => {
  it('只裁剪过长选区，保留初始光标两侧，且不拆 Unicode 代理对', () => {
    const result = trimContextSelection({
      input: { before: '前文', selected: '😀汉'.repeat(12000), after: '后文' },
    });

    expect(result.input?.before).toBe('前文');
    expect(result.input?.after).toBe('后文');
    expect(result.input?.selected?.length).toBeLessThanOrEqual(6500);
    expect(result.input?.selected).toContain('...');
    expect(result.input?.selected).not.toContain('\uFFFD');
  });
  it('缺失和短选区保持原值', () => {
    expect(trimContextSelection({})).toEqual({});
    expect(trimContextSelection({ input: { selected: 'Pressay' } })).toEqual({
      input: { selected: 'Pressay' },
    });
  });
});
