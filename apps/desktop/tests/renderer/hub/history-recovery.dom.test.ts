// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import type { HistoryEntry, RecordingManifest } from '@pressay/local-storage';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HistoryPage } from '../../../src/renderer/hub/pages/history/history-page.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

const id = '5f1529b5-6adc-4be1-b8c6-ddbf998f025b';
let data: RecordingManifest[];
let history: HistoryEntry[];
const listeners = new Set<() => void>();
const changed = () => {
  for (const listener of listeners) listener();
};
let root: Root;
let host: HTMLDivElement;
const copy = vi.fn(async () => undefined);
const recover = vi.fn();
const remove = vi.fn(async () => {
  data = [];
  changed();
});
const removeHistory = vi.fn(async () => undefined);
const click = async (element: Element | null) =>
  act(async () => {
    if (!element) throw new Error('未找到待点击的元素');
    await userEvent.click(element);
  });
const button = (scope: Element, label: string) =>
  [...scope.querySelectorAll('button')].find(
    (item) => item.textContent === label || item.getAttribute('aria-label') === label,
  )!;

const menuItem = async (row: Element, label: string) => {
  const user = userEvent.setup(vi.isFakeTimers() ? { advanceTimers: vi.advanceTimersByTime } : {});
  await act(async () => {
    await user.keyboard('{Escape}');
    await user.click(row.querySelector('button[aria-label="更多"]')!);
  });
  return (
    [...document.body.querySelectorAll('[role="menuitem"]')].find(
      (item) => item.textContent === label,
    ) ?? null
  );
};

const rows = () => [...host.querySelectorAll('[data-testid="history-row"]')];
/** The "More" menu is rendered via React Aria on the body. */
const openMenu = async (row: Element) => {
  await click(button(row, '更多'));
  return [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
};
const menuLabels = async (row: Element) => {
  const labels = (await openMenu(row)).map((item) => item.textContent);
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });
  return labels;
};
const choose = async (row: Element, label: string) => {
  await click((await openMenu(row)).find((item) => item.textContent === label)!);
};
const actionLabels = (row: Element) =>
  [...row.querySelector('[data-testid="history-actions"]')!.querySelectorAll('button')].map(
    (item) => item.getAttribute('aria-label') ?? item.textContent,
  );
/** Only the recording, without any historical lines. */
const recordingRow = () => rows().find((row) => row.getAttribute('data-recording-id') === id)!;
const tooltipOf = async (control: HTMLElement) => {
  await act(async () => {
    await userEvent.tab();
    control.focus();
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return document.body.querySelector('[role="tooltip"]')?.textContent;
};

beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  listeners.clear();
  data = [
    {
      version: 1,
      id,
      state: 'incomplete',
      mode: 'command',
      sampleCount: 16_000,
      createdAt: '2026-10-22T00:00:00Z',
      expiresAt: '2026-10-29T00:00:00Z',
    },
  ];
  history = [
    {
      id: 'history',
      text: '正常文字',
      mode: 'dictation',
      status: 'inserted',
      appName: null,
      detectedLanguage: null,
      durationMs: 1000,
      wordCount: 4,
      createdAt: '2026-10-22T00:01:00Z',
    },
  ];
  recover.mockImplementation(async () => {
    data = data.map((row) => ({ ...row, state: 'recovered', recoveredText: 'History · 原始指令' }));
    changed();
    return { ok: true };
  });
  const settings = defaultSettingsView('darwin', 'zh-CN');
  const onChanged = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  Object.defineProperty(window, 'pressay', {
    configurable: true,
    value: {
      app: { getPlatform: () => 'darwin' },
      settings: { get: async () => settings, onChanged: () => () => undefined },
      auth: { getState: async () => ({ signedIn: true }), onStateChanged: () => () => undefined },
      history: { list: async () => history, copy, remove: removeHistory, onChanged },
      recordings: {
        list: async () => data,
        recover,
        remove,
        onChanged,
        listPlayable: async () => data.map((row) => ({ id: row.id, expiresAt: null })),
      },
    },
  });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(HistoryPage));
  });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it('录音与历史同日同卡片，每行三栏；未完成的行中间是状态文字而不是「恢复文字」按钮，右侧常显重试', async () => {
  expect(rows()).toHaveLength(2);
  expect(rows()[0]!.parentElement).toBe(rows()[1]!.parentElement);
  expect(rows()[0]!.textContent).toContain('正常文字');
  const row = recordingRow();

  expect(row.children).toHaveLength(3);
  expect(row.children[0]!.querySelector('time')?.textContent).toMatch(/^\d{2}:\d{2}$/u);
  // The status indicators are identical to those of “Audio Silence” and “Cancel”: they consist of faint-colored text, accompanied by an information icon button. There are no buttons with actual text labels.
  expect(row.children[1]!.textContent).toBe('转录尚未完成。');
  expect(row.children[1]!.querySelector('span')!.classList.contains('text-muted')).toBe(true);
  expect(
    [...row.children[1]!.querySelectorAll('button')].map(
      (item) => item.getAttribute('aria-label') ?? item.textContent,
    ),
  ).toEqual(['如何完成此转录？']);
  expect(button(host, '恢复文字')).toBeUndefined();
  expect(host.textContent).not.toContain('恢复文字');
  const buttons = [...row.children[2]!.querySelectorAll('button')];
  // Lines without text are not copied: Always show "Retry", delete in "More".
  expect(buttons.map((item) => item.getAttribute('aria-label') ?? item.textContent)).toEqual([
    '重试',
    '反馈',
    '更多',
  ]);
  expect(buttons.every((item) => item.querySelector('svg'))).toBe(true);
  expect(row.children[2]!.className).toContain('opacity-100');
  expect(await menuLabels(row)).toEqual(['删除转录']);
  expect(host.textContent).not.toContain('待恢复录音');
  expect(host.textContent).not.toContain('1 s');
});

it('未完成的说明带上不完整与指令限制；重试重新识别整段录音，结果原位替换，不自动复制', async () => {
  const row = recordingRow();
  const hint = await tooltipOf(button(row, '如何完成此转录？'));

  expect(hint).toContain('此转录尚未完成。点击右侧重试，可从录音得到文字。');
  expect(hint).toContain('录音可能不完整');
  expect(hint).toContain('不会修改原来的选区');
  // The icon is merely illustrative; clicking on it does not trigger any recovery action.
  await click(button(row, '如何完成此转录？'));

  expect(recover).not.toHaveBeenCalled();

  await click(button(row, '重试'));

  expect(recover).toHaveBeenCalledExactlyOnceWith(id, true);
  expect(copy).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(2);
  expect(rows()[1]).toBe(row);
  expect(row.querySelector('[data-user-content]')?.textContent).toBe('History · 原始指令');
  expect(row.textContent).not.toContain('转录尚未完成。');
  expect(button(row, '如何完成此转录？')).toBeUndefined();
  expect(await menuItem(row, '播放录音')).toBeNull();
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });
  await click(button(row, '复制'));

  expect(copy).toHaveBeenCalledWith('History · 原始指令');
  expect(button(row, '已复制')).toBeDefined();
});

it('完整的口述录音尚未完成时说明里没有附加限制', async () => {
  data = data.map((row) => ({ ...row, mode: 'dictation', state: 'sealed' }));
  await act(async () => changed());
  const row = recordingRow();

  expect(row.children[1]!.textContent).toBe('转录尚未完成。');
  expect(await tooltipOf(button(row, '如何完成此转录？'))).toBe(
    '此转录尚未完成。点击右侧重试，可从录音得到文字。',
  );
  expect(actionLabels(row)).toEqual(['重试', '反馈', '更多']);
});

it('关联历史与录音去重，统一模式筛选；只有恢复录音时不显示空列表', async () => {
  history = [{ ...history[0]!, recordingId: id, mode: 'command' }];
  await act(async () => changed());

  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain('正常文字');
  expect(button(host, '恢复文字')).toBeUndefined();
  history = [];
  await act(async () => changed());

  expect(rows()).toHaveLength(1);
  expect(host.textContent).not.toContain('还没有记录');

  await click(host.querySelectorAll('[role="tab"]')[1]!);

  expect(rows()).toHaveLength(0);

  await click(host.querySelectorAll('[role="tab"]')[3]!);

  expect(rows()).toHaveLength(1);
});

it('无单词结果原位显示音频无声和可聚焦说明，不复制空文字；无声行仍可主动重试', async () => {
  recover.mockImplementationOnce(async () => {
    data = data.map((row) => ({ ...row, noSpeech: true }));
    changed();
    return { ok: true };
  });
  const row = recordingRow();
  await click(button(row, '重试'));

  expect(row.children[1]!.textContent).toBe('音频无声。');
  // The silent line recording still shows "Retry" when available, thus the action remains visible (User 2026-11-16 decision).
  expect(
    row.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(true);
  expect(button(row, '恢复文字')).toBeUndefined();
  expect(row.querySelector('[role="status"]')).toBeNull();
  expect(button(row, '复制')).toBeUndefined();
  expect(copy).not.toHaveBeenCalled();
  // Silent instructions are incomplete without the restrictions and directives: This line contains no retrievable text.
  expect(await tooltipOf(button(row, '为什么此转录为空？'))).toBe(
    'pressay 没有检测到口述中的任何单词，因此此转录为空。',
  );
  // No word conclusions, only automatic recovery constraints: if the user actively selects "Retry", the entire recording will be reconsidered as usual. If it fails, it can be explained on the spot, and the user can try again.
  expect(actionLabels(row)).toEqual(['重试', '反馈', '更多']);
  // The retry entry is always displayed as "Retry", and the menu does not repeat the entry for "Retry Transcription".
  expect(await menuLabels(row)).toEqual(['删除转录']);
  recover.mockClear();
  recover.mockResolvedValueOnce({ ok: false, reason: 'failed' });
  await click(button(row, '重试'));

  expect(recover).toHaveBeenCalledExactlyOnceWith(id, true);
  expect(row.textContent).toContain('音频无声。');
  expect(row.querySelector('[role="status"]')?.textContent).toContain('未能恢复文字');
  expect(button(row, '重试').disabled).toBe(false);
  recover.mockImplementationOnce(async () => {
    data = data.map((item) => ({
      ...item,
      noSpeech: false,
      state: 'recovered',
      recoveredText: '其实说了话',
    }));
    changed();
    return { ok: true };
  });
  await click(button(row, '重试'));

  expect(row.querySelector('[data-user-content]')?.textContent).toBe('其实说了话');
  expect(row.textContent).not.toContain('音频无声。');
  expect(actionLabels(row)).toEqual(['复制', '反馈', '更多']);
  data = data.map((item) => ({
    ...item,
    noSpeech: true,
    state: 'incomplete',
    recoveredText: undefined,
  }));
  history = [{ ...history[0]!, recordingId: id }];
  await act(async () => changed());

  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain('正常文字');
  expect(host.textContent).not.toContain('音频无声。');
});

it('恢复失败保留原行并允许重试，删除先确认且取消不删', async () => {
  recover.mockRejectedValueOnce(new Error('network unavailable'));
  await click(button(recordingRow(), '重试'));

  expect(host.querySelector('[role="status"]')?.textContent).toContain('未能恢复文字');
  expect(recordingRow().children[1]!.textContent).toContain('转录尚未完成。');
  expect(button(recordingRow(), '重试').disabled).toBe(false);
  expect(button(recordingRow(), '删除')).toBeUndefined();

  await click((await menuItem(recordingRow(), '删除转录'))!);

  expect(remove).not.toHaveBeenCalled();
  let dialog = document.body.querySelector('[role="dialog"]')!;

  expect(dialog.textContent).toContain('录音与恢复的文字');

  await click(button(dialog, '取消'));

  expect(remove).not.toHaveBeenCalled();
  await click((await menuItem(recordingRow(), '删除转录'))!);
  dialog = document.body.querySelector('[role="dialog"]')!;
  await click(button(dialog, '删除'));

  expect(remove).toHaveBeenCalledWith(id);
  expect(removeHistory).not.toHaveBeenCalled();
  expect(rows()).toHaveLength(1);
});

it.each([['request_rate', '恢复请求过于频繁']])(
  '[pressay-rf-2026-10-23-6] %s 显示对应限制原因，保留旧文字与重试',
  async (reason, text) => {
    history = [{ ...history[0]!, recordingId: id, status: 'closed', text: '导致' }];
    await act(async () => changed());
    const row = rows()[0]!;
    recover.mockResolvedValueOnce({ ok: false, reason });
    await click(button(row, '重试'));

    expect(
      [...row.querySelectorAll('[role="status"]')].map((item) => item.textContent).join(' '),
    ).toContain(text);
    expect(row.textContent).toContain('导致');
    expect(button(row, '重试').disabled).toBe(false);
    expect(row.textContent).not.toContain('未能恢复文字');
  },
);

it('主动取消显示说明，右侧动作常显、重试为图标加文字中性按钮；等待时防重复，成功在原行显示正文', async () => {
  data = data.map((row) => ({ ...row, cancelled: true }));
  await act(async () => changed());
  const row = rows()[1]!;

  expect(row.children[1]!.textContent).toBe('转录已被取消。');
  expect(button(row, '恢复文字')).toBeUndefined();
  const actions = row.querySelector('[data-testid="history-actions"]')!;

  expect(actions.className).toContain('opacity-100');
  expect(button(actions, '重试').textContent).toBe('重试');
  expect(button(actions, '重试').classList.contains('button--tertiary')).toBe(true);
  expect(button(actions, '重试').querySelector('svg')).not.toBeNull();
  expect(
    [...actions.querySelectorAll('button')].map(
      (item) => item.getAttribute('aria-label') ?? item.textContent,
    ),
  ).toEqual(['重试', '反馈', '更多']);
  expect(button(row, '如何恢复此转录？')).toBeUndefined();

  const hint = await tooltipOf(button(row, '如何找回此转录？'));
  // The original incomplete and restricted instructions are placed after the description.
  expect(hint).toBe(
    '此转录已被取消。点击右侧重试，可从录音得到文字。 录音可能不完整，只能恢复已保存的声音。 这里只恢复说出的指令，不会修改原来的选区。',
  );
  let finish!: () => void;
  recover.mockImplementationOnce(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finish = () => resolve({ ok: true });
      }),
  );
  await click(button(actions, '重试'));

  expect(button(actions, '正在恢复…').disabled).toBe(true);

  await click(button(actions, '正在恢复…'));

  expect(recover).toHaveBeenCalledExactlyOnceWith(id, true);

  await act(async () => {
    data = data.map((item) => ({
      ...item,
      cancelled: false,
      state: 'recovered',
      recoveredText: '恢复的文字',
    }));
    changed();
    finish();
  });

  expect(rows()).toHaveLength(2);
  expect(rows()[1]).toBe(row);
  expect(row.querySelector('[data-user-content]')?.textContent).toBe('恢复的文字');
  expect(button(row, '重试')).toBeUndefined();
  expect(button(row, '复制')).toBeDefined();
  expect(await menuItem(row, '播放录音')).toBeNull();
  expect(copy).not.toHaveBeenCalled();
});

it('取消行恢复失败保留重试，成功空白切换无声；已有正文优先于取消标记', async () => {
  data = data.map((row) => ({ ...row, cancelled: true }));
  await act(async () => changed());
  const row = rows()[1]!;
  recover.mockRejectedValueOnce(new Error('not enabled'));
  await click(button(row, '重试'));

  expect(row.children[1]!.textContent).toContain('转录已被取消。');
  expect(row.querySelector('[role="status"]')?.textContent).toContain('未能恢复文字');
  expect(button(row, '重试').disabled).toBe(false);
  recover.mockImplementationOnce(async () => {
    data = data.map((item) => ({ ...item, cancelled: false, noSpeech: true }));
    changed();
    return { ok: true };
  });
  await click(button(row, '重试'));
  // Lines without text are marked as empty: considered no words, and can still be retried.
  expect(row.textContent).toContain('音频无声。');
  expect(
    row.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(true);
  expect(button(row, '重试').disabled).toBe(false);
  expect(row.querySelector('[role="status"]')).toBeNull();
  data = data.map((item) => ({ ...item, cancelled: true, noSpeech: false }));
  history = [{ ...history[0]!, recordingId: id }];
  await act(async () => changed());

  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain('正常文字');
  expect(host.textContent).not.toContain('转录已被取消。');
  expect(button(host, '重试')).toBeUndefined();
});

it.each([
  ['取消', { cancelled: true }, '转录已被取消。'],
  ['未完成', {}, '转录尚未完成。'],
  ['无声', { noSpeech: true }, '音频无声。'],
] as const)(
  '%s行实际音频缺失或到期时保留状态文字，不显示重试，菜单只剩删除',
  async (_name, flags, text) => {
    data = data.map((row) => ({ ...row, ...flags }));
    window.pressay.recordings.listPlayable = async () => [];
    await act(async () => changed());

    expect(rows()[1]!.children[1]!.textContent).toBe(text);
    expect(button(rows()[1]!, '重试')).toBeUndefined();
    expect(button(rows()[1]!, '恢复文字')).toBeUndefined();
    expect(await menuLabels(rows()[1]!)).toEqual(['删除转录']);
  },
);

it.each([false, undefined])(
  '[pressay-rf-2026-10-23-6] ASR %s 的残片可重试，失败保留、成功原位替换且复制全文',
  async (asrComplete) => {
    history = [{ ...history[0]!, recordingId: id, status: 'closed', asrComplete, text: '城中有' }];
    data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
    await act(async () => changed());
    const row = rows()[0]!;
    const time = row.querySelector('time')!.dateTime;

    expect(rows()).toHaveLength(1);
    expect(row.textContent).toContain(
      asrComplete === undefined ? '文字可能不完整。' : '这段转写不完整。',
    );
    expect(row.querySelector('[data-testid="history-actions"]')!.className).toContain(
      'opacity-100',
    );
    expect(
      [...row.querySelector('[data-testid="history-actions"]')!.querySelectorAll('button')].map(
        (item) => item.getAttribute('aria-label') ?? item.textContent,
      ),
    ).toEqual(['重试', '复制', '反馈', '更多']);
    recover.mockRejectedValueOnce(new Error('rate limited'));
    await click(button(row, '重试'));

    expect(row.textContent).toContain('城中有');
    expect(row.textContent).toContain('未能恢复文字');
    expect(button(row, '重试').disabled).toBe(false);
    const complete = '这是语音识别过程中有短暂的网络中断。';
    let finish!: () => void;
    recover.mockImplementationOnce(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          finish = () => resolve({ ok: true });
        }),
    );
    await click(button(row, '重试'));

    expect(button(row, '正在恢复…').disabled).toBe(true);

    await act(async () => {
      data = data.map((item) => ({ ...item, state: 'recovered', recoveredText: complete }));
      changed();
      finish();
    });

    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toBe(row);
    expect(row.querySelector('time')!.dateTime).toBe(time);
    expect(row.querySelector('[data-user-content]')?.textContent).toBe(complete);
    expect(row.textContent).not.toContain('城中有');
    expect(row.textContent).not.toContain('转录尚未完成');
    expect(row.textContent).not.toContain('文字可能不完整');
    expect(button(row, '重试')).toBeUndefined();
    expect(copy).not.toHaveBeenCalled();
    await act(async () => {
      await userEvent.keyboard('{Escape}');
    });
    await click(button(row, '复制'));

    expect(copy).toHaveBeenCalledWith(complete);
  },
);

it('未完成的残片重试后整理没有成功：以识别原文补全并说明，不谎称保留了原有内容', async () => {
  history = [
    { ...history[0]!, recordingId: id, status: 'closed', asrComplete: false, text: '城中有' },
  ];
  data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
  await act(async () => changed());
  const row = rows()[0]!;
  recover.mockImplementationOnce(async () => {
    history = [
      { ...history[0]!, asrComplete: true, text: '城中有一座桥', transcript: '城中有一座桥' },
    ];
    data = data.map((item) => ({ ...item, state: 'recovered', recoveredText: '城中有一座桥' }));
    changed();
    return { ok: false, reason: 'refine_raw' };
  });
  await click(button(row, '重试'));

  expect(recover).toHaveBeenCalledExactlyOnceWith(id, true);
  expect(row.querySelector('[data-user-content]')?.textContent).toBe('城中有一座桥');
  expect(row.querySelector('[role="status"]')?.textContent).toBe(
    '已恢复识别原文，但整理没有完成。请稍后重试。',
  );
  // Still tryable: the entry can be changed to "Retry Transcription" within "More".
  expect(await menuLabels(row)).toEqual(['重试转录', '删除转录']);
});

it('已完成 ASR 的行不常显重试，也不提示未完成；主动重试转录收在「更多」里', async () => {
  history = [{ ...history[0]!, recordingId: id, status: 'closed', asrComplete: true }];
  data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
  await act(async () => changed());

  expect(rows()).toHaveLength(1);
  expect(button(rows()[0]!, '重试')).toBeUndefined();
  expect(rows()[0]!.textContent).not.toContain('转录尚未完成');
  expect(rows()[0]!.querySelector('[data-testid="history-actions"]')!.className).not.toContain(
    'opacity-100',
  );
  expect(actionLabels(rows()[0]!)).toEqual(['复制', '反馈', '更多']);
  expect(await menuLabels(rows()[0]!)).toEqual(['重试转录', '删除转录']);
});

it('已完成口述行「重试转录」：处理中禁用并就地说明，成功原位替换正文，行身份与时间不变', async () => {
  history = [{ ...history[0]!, recordingId: id, transcript: '正常文字原话' }];
  data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
  await act(async () => changed());
  const row = rows()[0]!;
  const time = row.querySelector('time')!.dateTime;
  let finish!: () => void;
  recover.mockImplementationOnce(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finish = () => resolve({ ok: true });
      }),
  );
  await choose(row, '重试转录');
  // Re-identify the entire recording; submit only the recording identity for the page, replacing it with the data from the main process that has been moved to the historical row.
  expect(recover).toHaveBeenCalledExactlyOnceWith(id, true);
  expect(row.querySelector('[role="status"]')?.textContent).toBe('正在恢复…');
  expect(row.querySelector('[data-testid="history-actions"]')!.className).toContain('opacity-100');
  expect(row.querySelector('[data-user-content]')?.textContent).toBe('正常文字');
  // The menu item being processed is not selectable; double-clicking will not trigger a second request.
  const items = await openMenu(row);

  expect(items.map((item) => item.textContent)).toEqual(['重试转录', '删除转录']);
  expect(items[0]!.getAttribute('aria-disabled')).toBe('true');
  await click(items[0]!);
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(recover).toHaveBeenCalledTimes(1);

  await act(async () => {
    // The main process re-identifies and reorganizes the content before writing it back into the final draft; the recording list retains the original text, which is not displayed within the lines.
    history = [
      { ...history[0]!, text: '重新整理出来的成稿。', transcript: '嗯重新识别出来的原话' },
    ];
    data = data.map((item) => ({
      ...item,
      state: 'recovered',
      recoveredText: '嗯重新识别出来的原话',
    }));
    changed();
    finish();
  });

  expect(rows()).toHaveLength(1);
  expect(rows()[0]).toBe(row);
  expect(row.querySelector('time')!.dateTime).toBe(time);
  expect(row.querySelector('[data-user-content]')?.textContent).toBe('重新整理出来的成稿。');
  expect(row.textContent).not.toContain('嗯重新识别出来的原话');
  expect(row.querySelector('[role="status"]')).toBeNull();
  expect(copy).not.toHaveBeenCalled();
  expect(actionLabels(row)).toEqual(['复制', '反馈', '更多']);
});

it.each([
  ['failed', '未能恢复文字'],
  ['empty', '这次没有识别到文字，已保留原有内容。'],
  ['request_rate', '恢复请求过于频繁'],
  // Re-identification succeeded, but organization failed: This is two separate statements, not just "no text detected". The sentence about continuing with the global approach is not merged into a general failure.
  ['refine_failed', '已重新识别，但整理没有完成，已保留原有内容。请稍后重试。'],
  ['quota_exhausted', '本周额度已用完'],
])(
  '已完成口述行「重试转录」结果为 %s：保留原正文与原状态并就地说明，不改成音频无声，可再试',
  async (reason, text) => {
    history = [{ ...history[0]!, recordingId: id }];
    data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
    await act(async () => changed());
    const row = rows()[0]!;
    recover.mockResolvedValueOnce({ ok: false, reason });
    await choose(row, '重试转录');

    expect(row.querySelector('[data-user-content]')?.textContent).toBe('正常文字');
    expect(row.querySelector('[role="status"]')?.textContent).toContain(text);
    expect(row.textContent).not.toContain('音频无声。');
    expect(button(row, '复制')).toBeDefined();
    recover.mockResolvedValueOnce({ ok: true });
    await choose(row, '重试转录');

    expect(recover).toHaveBeenCalledTimes(2);
    expect(row.querySelector('[role="status"]')).toBeNull();
  },
);

it('翻译记录的「更多」里没有重试转录：正文是译文，重新识别会把它换成识别原文', async () => {
  history = [
    {
      ...history[0]!,
      recordingId: id,
      mode: 'dictation',
      inputMode: 'translation',
      text: 'See you tomorrow.',
    },
  ];
  data = data.map((item) => ({ ...item, mode: 'dictation', state: 'sealed' }));
  await act(async () => changed());
  const row = rows()[0]!;

  expect(button(row, '重试')).toBeUndefined();
  expect(actionLabels(row)).toEqual(['复制', '反馈', '更多']);
  expect(await menuLabels(row)).toEqual(['删除转录']);
  expect(recover).not.toHaveBeenCalled();
});

it('指令记录的「更多」里没有重试转录：正文是模型结果，重新识别替换不了它', async () => {
  history = [
    {
      ...history[0]!,
      recordingId: id,
      mode: 'command',
      text: 'The meeting is at four.',
      command: { original: '会议四点开始。', instruction: '翻译成英文' },
    },
  ];
  data = data.map((item) => ({ ...item, state: 'sealed' }));
  await act(async () => changed());
  const row = rows()[0]!;

  expect(actionLabels(row)).toEqual(['详情', '复制结果', '反馈', '更多']);
  expect(await menuLabels(row)).toEqual(['删除转录']);

  await choose(row, '删除转录');

  expect(removeHistory).not.toHaveBeenCalled();
  const dialog = document.body.querySelector('[role="dialog"]')!;
  await click(button(dialog, '删除'));

  expect(removeHistory).toHaveBeenCalledExactlyOnceWith('history');
  expect(recover).not.toHaveBeenCalled();
});
