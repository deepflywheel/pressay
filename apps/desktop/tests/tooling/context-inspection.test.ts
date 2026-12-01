import { describe, expect, it } from 'vitest';

// @ts-expect-error The diagnostics script is executed directly as JavaScript.
import { summarizeContext } from '../../scripts/inspect-context.mjs';

describe('本地上下文读取检查', () => {
  it('只用读取到的正文匹配标记，应用和标题不冒充读取正文', () => {
    const summary = summarizeContext(
      {
        appName: 'MARK',
        windowTitle: 'MARK',
        input: { before: '隐私😀MARK', after: '' },
        visibleText: '其他正文',
      },
      'MARK',
    );

    expect(summary.matchedFields).toEqual(['input.before']);
    expect(summary.fields['input.before']).toEqual({ utf16Length: 8, markerFound: true });
    expect(summary.fields['input.after']).toEqual({ utf16Length: 0, markerFound: false });
    expect(JSON.stringify(summary)).not.toContain('隐私');
    expect(JSON.stringify(summary)).not.toContain('其他正文');
  });

  it('没有标记或没有返回上下文均不算命中', () => {
    expect(
      summarizeContext({ appName: 'MARK', visibleText: '不相关' }, 'MARK').matchedFields,
    ).toEqual([]);
    expect(summarizeContext(null, 'MARK')).toEqual({
      available: false,
      fields: {},
      matchedFields: [],
    });
    expect(() => summarizeContext({ visibleText: '文字' }, '')).toThrow();
  });
});
