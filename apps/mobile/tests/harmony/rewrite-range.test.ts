import { describe, expect, it } from 'vitest';

import {
  REWRITE_PREVIEW_LIMIT,
  rewritePreview,
  rewriteRange,
  rewriteScopeOf,
  rewriteSnapshot,
} from '../../harmony/entry/src/main/ets/ime/RewriteRange';

describe('HarmonyOS rewrite range (same rules as Android and iOS)', () => {
  const before = '第一行\n第二行前';
  const after = '后\r\n第三行';

  it('all takes everything around the cursor; paragraph takes the cursor line, breaks stay', () => {
    expect(rewriteRange('all', before, '', after)).toEqual({
      text: '第一行\n第二行前后\r\n第三行',
      before: before.length,
      after: after.length,
      lead: '',
      gap: '',
    });
    expect(rewriteRange('paragraph', before, '', after)).toEqual({
      text: '第二行前后',
      before: 4,
      after: 1,
      lead: '',
      gap: '',
    });
    expect(rewriteRange('paragraph', before, '选中', after)).toEqual({
      text: '第二行前选中后',
      before: 4,
      after: 1,
      lead: '',
      gap: '',
    });
    expect(rewriteRange('paragraph', '上\u2029', '', '段\n下')).toEqual({
      text: '段',
      before: 0,
      after: 1,
      lead: '',
      gap: '',
    });
  });

  it('a blank line walks back to the last line with text; the blank lines between are the gap', () => {
    expect(rewriteRange('paragraph', '上一行\n', '', '\n下一行')).toEqual({
      text: '上一行',
      before: '上一行\n'.length,
      after: 0,
      lead: '',
      gap: '\n',
    });
    expect(rewriteRange('paragraph', '第一行\n第二行  \n\n \n  ', '', '  ')).toEqual({
      text: '第二行',
      before: '第二行  \n\n \n  '.length,
      after: 0,
      lead: '',
      gap: '  \n\n \n  ',
    });
  });

  it('whitespace around the material stays in the host as lead and gap; a selection is material as a whole', () => {
    expect(rewriteRange('all', '\n正文\n\n\n', '', '\n ')).toEqual({
      text: '正文',
      before: '正文\n\n\n'.length,
      after: 0,
      lead: '',
      gap: '\n\n\n',
    });
    expect(rewriteRange('all', '  ', '', ' \n正文 ')).toEqual({
      text: '正文',
      before: 0,
      after: ' \n正文'.length,
      lead: ' \n',
      gap: '',
    });
    expect(rewriteRange('paragraph', '\n前', ' 选中 ', ' \n后')).toEqual({
      text: '前 选中 ',
      before: 1,
      after: 0,
      lead: '',
      gap: '',
    });
  });

  it('a blank range is no material', () => {
    expect(rewriteRange('paragraph', '\n \n', '', '\n下一行')).toBeNull();
    expect(rewriteRange('paragraph', '上一行\n', ' ', '\n')).toBeNull();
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

it('distinguishes blank, truncated and complete editor reads', () => {
  expect(rewriteSnapshot('all', 0, 0, '', '', '')?.range).toBeNull();
  expect(rewriteSnapshot('all', 3, 3, 'a', '', '')).toBeNull();
  expect(rewriteSnapshot('all', 0, 2, '', '', '')).toBeNull();
  expect(rewriteSnapshot('all', 0, 0, '', '', 'a'.repeat(10001))).toBeNull();
  expect(rewriteSnapshot('paragraph', 3, 3, 'a\u2028b', '', 'c\n')?.range?.text).toBe('bc');
  expect(rewriteSnapshot('paragraph', 5, 5, 'a\u2028b', '', 'c\n')?.range?.text).toBe('bc');
});
