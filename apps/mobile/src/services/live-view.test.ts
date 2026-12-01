import { describe, expect, it } from 'vitest';

import {
  emptyLiveView,
  frozenLiveText,
  unfrozenPartialText,
  withSentence,
  withDraftSnapshot,
  withTranscript,
} from './live-view';

describe('live-view 逐句装配', () => {
  it('无冻结句时全部转录都是次色未冻结内容', () => {
    const view = withTranscript(emptyLiveView(), '今天开会', '改到下午');

    expect(frozenLiveText(view)).toBe('');
    expect(unfrozenPartialText(view)).toBe('今天开会改到下午');
  });

  it('冻结句按 rawText 长度从 running 全文中裁掉，剩余部分保持次色', () => {
    let view = withTranscript(emptyLiveView(), '嗯今天开会。', '然后我们再定时间');
    view = withSentence(view, {
      index: 0,
      rawText: '嗯今天开会。',
      liveText: '今天开会。',
      polished: true,
    });

    expect(frozenLiveText(view)).toBe('今天开会。');
    expect(unfrozenPartialText(view)).toBe('然后我们再定时间');
  });

  it('committedText 与 pendingText 不重叠，客户端只拼接不切片', () => {
    const view = withTranscript(emptyLiveView(), '第一句。', '第二句还没说完');

    expect(unfrozenPartialText(view)).toBe('第一句。第二句还没说完');
  });

  it('冻结句长度超过已定稿时，未定稿尾巴仍保持次色不被吃掉', () => {
    // The normalization of server-side punctuation may cause the cumulative length of rawText to be inconsistent with that of committedText.
    // The half sentence being spoken must remain visible; otherwise, the editing area will appear entirely in the main text color.
    let view = withTranscript(emptyLiveView(), '今天开会。', '还在说');
    view = withSentence(view, {
      index: 0,
      rawText: '嗯，今天开会。',
      liveText: '今天开会。',
      polished: true,
    });

    expect(unfrozenPartialText(view)).toBe('还在说');
  });

  it('乱序到达按 index 排序，重复 index 忽略', () => {
    let view = emptyLiveView();
    view = withSentence(view, { index: 1, rawText: 'b', liveText: 'B', polished: true });
    view = withSentence(view, { index: 0, rawText: 'a', liveText: 'A', polished: false });
    view = withSentence(view, { index: 1, rawText: 'x', liveText: 'X', polished: true });

    expect(frozenLiveText(view)).toBe('AB');
    expect(view.sentences.map((sentence) => sentence.rawText)).toEqual(['a', 'b']);
  });

  it('running 全文比冻结句短时未冻结部分不为负', () => {
    let view = withTranscript(emptyLiveView(), '短', '');
    view = withSentence(view, {
      index: 0,
      rawText: '这句比 committed 长',
      liveText: '整理后',
      polished: true,
    });

    expect(unfrozenPartialText(view)).toBe('');
  });

  it('v6 用完整成稿快照替换主文本，只保留未被 revision 接受的 raw 尾巴', () => {
    let view = withTranscript(emptyLiveView(), '原始一原始二', '还在说');
    view = withDraftSnapshot(view, {
      revision: 2,
      formattedText: '整理后的一。',
      acceptedRawChars: 3,
      quality: 'formatted',
    });

    expect(frozenLiveText(view)).toBe('整理后的一。');
    expect(unfrozenPartialText(view)).toBe('原始二还在说');
  });

  it('v6 忽略迟到或重复的 snapshot', () => {
    const current = withDraftSnapshot(emptyLiveView(), {
      revision: 2,
      formattedText: '新',
      acceptedRawChars: 2,
      quality: 'formatted',
    });

    expect(
      withDraftSnapshot(current, {
        revision: 1,
        formattedText: '旧',
        acceptedRawChars: 1,
        quality: 'raw_recovery',
      }),
    ).toBe(current);
  });
});
