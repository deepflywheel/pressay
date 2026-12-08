import { describe, expect, it } from 'vitest';

import {
  REWRITE_PREVIEW_LIMIT,
  rewritePreview,
  rewriteRange,
  rewriteScopeOf,
} from '../../harmony/entry/src/main/ets/ime/RewriteRange';

describe('HarmonyOS rewrite range (same rules as Android and iOS)', () => {
  const before = '第一行\n第二行前';
  const after = '后\r\n第三行';

  it('all takes everything around the cursor; paragraph takes the cursor line, breaks stay', () => {
    expect(rewriteRange('all', before, '', after)).toEqual({
      text: '第一行\n第二行前后\r\n第三行',
      before: before.length,
      after: after.length,
    });
    expect(rewriteRange('paragraph', before, '', after)).toEqual({
      text: '第二行前后',
      before: 4,
      after: 1,
    });
    expect(rewriteRange('paragraph', before, '选中', after)).toEqual({
      text: '第二行前选中后',
      before: 4,
      after: 1,
    });
    expect(rewriteRange('paragraph', '上\u2029', '', '段\n下')).toEqual({
      text: '段',
      before: 0,
      after: 1,
    });
  });

  it('a blank range is no material', () => {
    expect(rewriteRange('paragraph', '上一行\n', '', '\n下一行')).toBeNull();
    expect(rewriteRange('all', ' \n', '', ' ')).toBeNull();
  });

  it('the edit layout preview keeps the head of the material without splitting a surrogate pair', () => {
    expect(rewritePreview('短')).toBe('短');
    const long = 'a'.repeat(REWRITE_PREVIEW_LIMIT - 1) + '😀tail';
    expect(rewritePreview(long)).toBe('a'.repeat(REWRITE_PREVIEW_LIMIT - 1));
  });

  it('only the two picker scopes are accepted', () => {
    expect(rewriteScopeOf('all')).toBe('all');
    expect(rewriteScopeOf('paragraph')).toBe('paragraph');
    expect(rewriteScopeOf('selection')).toBeNull();
  });
});
