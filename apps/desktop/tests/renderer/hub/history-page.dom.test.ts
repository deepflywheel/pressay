// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { HistoryEntry } from '@pressay/local-storage';

import { HistoryPage } from '../../../src/renderer/hub/pages/history/history-page.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { PlayableRecording, DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import { DESKTOP_CATALOGS } from '../../../src/shared/i18n.js';

/**
 * Historical Row (Time, Text, Action; Exit label outside the user content block);
 * The hover or focus effect for that row only occurs at the end of the line. The copy receipt will be displayed whenever it is active.
 * Copy the main process clipboard and instantly replace it with "Copied". Delete after confirmation before execution.
 */
const ENTRIES: HistoryEntry[] = [
  {
    id: 'a',
    mode: 'dictation',
    status: 'inserted',
    text: '把周报的第三段改短一点。',
    appName: 'Notion',
    detectedLanguage: 'zh-CN',
    durationMs: 4_000,
    wordCount: 12,
    createdAt: new Date().toISOString(),
  },
  {
    id: 'b',
    status: 'closed',
    text: '今天先到这里。',
    appName: '飞书',
    detectedLanguage: 'zh-CN',
    durationMs: 3_000,
    wordCount: 6,
    createdAt: new Date(Date.now() - 60_000).toISOString(),
  },
];
const COMMAND_DETAIL = { original: '会议四点开始。', instruction: '翻译成英文' };
const COMMAND: HistoryEntry = {
  ...ENTRIES[0]!,
  id: 'c',
  mode: 'command',
  text: 'The meeting is at four.',
  command: COMMAND_DETAIL,
  createdAt: ENTRIES[1]!.createdAt,
};
let data: HistoryEntry[];
let playable: PlayableRecording[];
const recordingListeners = new Set<() => void>();
const recover = vi.fn();
const recordingId = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
const recordingId2 = 'a6bbd828-d4af-44b3-b54e-2c769705ecad';
const refreshRecordings = () => {
  for (const listener of recordingListeners) listener();
};
let refresh: () => void;
const copy = vi.fn();
const remove = vi.fn();
let root: Root;
let host: HTMLDivElement;
const rows = () => [...host.querySelectorAll('[data-testid="history-row"]')];
const actionLabels = (row: Element) =>
  [...row.querySelectorAll('[data-testid="history-actions"] button')].map((item) =>
    item.getAttribute('aria-label'),
  );
const click = async (element: Element | null) =>
  act(async () => {
    if (!element) throw new Error('未找到待点击的元素');
    await userEvent.click(element);
  });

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
/** Open "More" on this line, read out the names of each item, then close the menu. */
const menuLabels = async (row: Element) => {
  await menuItem(row, '');
  const labels = [...document.body.querySelectorAll('[role="menuitem"]')].map(
    (item) => item.textContent,
  );
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });
  return labels;
};

const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** First read to land (skeleton screen exit): When the machine is busy, one macro task may not be enough. It will wait up to 50 rounds, and if it still does not land, subsequent assertions will fail as expected. */
const settle = async () => {
  for (
    let round = 0;
    round < 50 && host.querySelector('[data-testid="history-skeleton"]');
    round += 1
  )
    await flush();
};

beforeEach(async () => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  data = [...ENTRIES, COMMAND];
  playable = [];
  recordingListeners.clear();
  copy.mockResolvedValue(undefined);
  remove.mockResolvedValue(undefined);
  const defaults = defaultSettingsView('darwin', 'zh-CN');
  const settings = { ...defaults, preferences: { ...defaults.preferences } };
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: {
      get: async () => settings,
      onChanged: () => () => undefined,
      update: async () => undefined,
    },
    recordings: {
      listPlayable: async () => playable,
      recover,
      list: async () => [],
      onChanged: (listener: () => void) => {
        recordingListeners.add(listener);
        return () => {
          recordingListeners.delete(listener);
        };
      },
    },
    history: {
      list: async () => data,
      onChanged: (listener: () => void) => {
        refresh = listener;
        return () => undefined;
      },
      copy,
      remove,
    },
    // Absence of feedback capability: The history does not contain any occurrences of "feedback" (for the feedback entry and pop-up, see history-feedback.dom.test.ts).
    auth: { getState: async () => ({ signedIn: true }), onStateChanged: () => () => undefined },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(HistoryPage));
  });
  await settle();
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  Reflect.deleteProperty(window, 'pressay');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  __resetDocumentLocalizationForTests();
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = false;
});

it('retained rows include accessible copy, feedback and more actions alongside time and content', () => {
  expect(rows()).toHaveLength(3);
  const closed = rows()[1]!;

  expect(closed.children).toHaveLength(3);
  expect(closed.querySelector('time')).not.toBeNull();
  const paragraph = closed.querySelector('p')!;

  expect(paragraph.textContent).toBe('今天先到这里。');
  expect(paragraph.querySelector('[data-user-content]')?.textContent).toBe('今天先到这里。');
  expect(actionLabels(closed)).toEqual(['复制', '反馈', '更多']);
  // Hover to appear: The action column is displayed `.row-actions`. It is not always visible. Copying and “More” options have low emphasis, and there is no delete button within the row.
  const buttons = [
    ...closed.querySelectorAll<HTMLButtonElement>('[data-testid="history-actions"] button'),
  ];

  expect(closed.classList.contains('group')).toBe(true);
  expect(
    closed.querySelector('[data-testid="history-actions"]')!.classList.contains('row-actions'),
  ).toBe(true);
  expect(
    closed.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(false);
  expect(buttons.every((item) => item.classList.contains('button--ghost'))).toBe(true);
  for (const item of buttons) expect(item.classList.contains('button--sm')).toBe(true);
  // No spoken or directed instructions within the line, only filtering and distinguishing actions within the line.
  for (const row of rows()) expect(row.querySelector('[data-testid="history-mode"]')).toBeNull();
  for (const item of closed.querySelectorAll('button'))
    expect(item.querySelector('svg')).not.toBeNull();
});

it('复制经主进程剪贴板并瞬时换成已复制；删除先确认再执行', async () => {
  const first = rows()[0]!;
  await click(first.querySelector('button[aria-label="复制"]')!);

  expect(copy).toHaveBeenCalledWith('把周报的第三段改短一点。');
  expect(first.querySelector('button[aria-label="已复制"]')).not.toBeNull();
  // When the receipt is displayed, the action is often visible; even when the pointer is moved away, that checkmark is still visible.
  expect(
    first.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(true);

  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1500));
  });

  expect(first.querySelector('button[aria-label="复制"]')).not.toBeNull();

  // There is no separate delete button within the line: the deletion option is found in the "More" menu under "Delete Transcript", and still requires confirmation via a pop-up window.
  expect(rows()[0]!.querySelector('button[aria-label="删除"]')).toBeNull();
  expect(await menuLabels(rows()[0]!)).toEqual(['删除转录']);

  const removeItem = await menuItem(rows()[0]!, '删除转录');
  // Keep actions visible when the menu is open.
  expect(
    rows()[0]!.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(true);

  await click(removeItem);

  expect(document.body.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
  expect(remove).not.toHaveBeenCalled();
  // Popups and menus are tied to the body using React Aria, and are not within the host node.
  const dialog = document.body.querySelector('[role="dialog"]')!;

  expect(dialog.textContent).toContain('删除这条记录？');

  await click([...dialog.querySelectorAll('button')].find((item) => item.textContent === '删除')!);

  expect(remove).toHaveBeenCalledWith('a');
});

it('pressay-rf-2026-09-15 默认全部，模式筛选不误归类旧记录，详情展示原文、指令、最终结果', async () => {
  const tabs = [...host.querySelectorAll('[role="tab"]')];

  expect(tabs.map((tab) => tab.textContent)).toEqual(['全部', '口述', '翻译', '指令']);
  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  expect(rows()[2]!.querySelector('[data-user-content]')!.textContent).toBe(COMMAND.text);
  expect(rows()[2]!.textContent).not.toContain('翻译成英文');

  await click(tabs[1]!);

  expect(rows()).toHaveLength(1);

  await click(tabs[3]!);

  expect(rows()).toHaveLength(1);
  // The detailed entry is indicated by the "Details" icon that always appears at the end of the line; there is no "View Details" text link below the main text.
  expect(rows()[0]!.querySelector('p')!.textContent).not.toContain('详情');
  const details = rows()[0]!.querySelector<HTMLButtonElement>('button[aria-label="详情"]')!;

  expect(details.querySelector('svg')).not.toBeNull();
  await click(details);
  const dialog = document.body.querySelector('[role="dialog"]')!;

  expect(dialog.querySelector('h2')?.textContent).toBe('详情');
  expect(dialog.textContent).not.toContain('指令详情');
  expect(
    [...dialog.querySelectorAll('[data-user-content]')].map((item) => item.textContent),
  ).toEqual([COMMAND_DETAIL.original, COMMAND_DETAIL.instruction, COMMAND.text]);
  // Three items each with a copy, with the results displayed at the end; no additional copy button provided.
  const copies = [...dialog.querySelectorAll('button[aria-label^="复制"]')].map((item) =>
    item.getAttribute('aria-label'),
  );

  expect(copies).toEqual(['复制原文', '复制指令', '复制结果']);

  await click(dialog.querySelector('button[aria-label="复制指令"]')!);

  expect(copy).toHaveBeenLastCalledWith(COMMAND_DETAIL.instruction);
  expect(dialog.querySelector('button[aria-label="已复制"]')).not.toBeNull();

  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });

  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  // After the pop-up closes, the focus returns to the "Details" button that triggered it.
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  expect(document.activeElement).toBe(details);
});

it('指令行保留详情与复制结果，播放删除收入更多菜单，删除转录仍先确认', async () => {
  // The text of the command line is the result, and the button is called "Copy Result". There is no button called "Copy" that doesn't specify what to copy.
  expect(actionLabels(rows()[2]!)).toEqual(['详情', '复制结果', '反馈', '更多']);
  expect(actionLabels(rows()[0]!)).toEqual(['复制', '反馈', '更多']);
  // Each line ends with "more menu".
  for (const row of rows()) expect(row.querySelector('button[aria-label="更多"]')).not.toBeNull();
  // When there is no available recording, the menu on any line only contains "Delete Transcription".
  expect(await menuLabels(rows()[0]!)).toEqual(['删除转录']);
  expect(await menuLabels(rows()[2]!)).toEqual(['删除转录']);

  await click(host.querySelectorAll('[role="tab"]')[3]!);
  const row = rows()[0]!;
  await click(row.querySelector('button[aria-label="复制结果"]')!);

  expect(copy).toHaveBeenLastCalledWith(COMMAND.text);

  await click((await menuItem(row, '删除转录'))!);

  expect(remove).not.toHaveBeenCalled();
  const dialog = document.body.querySelector('[role="dialog"]')!;
  await click([...dialog.querySelectorAll('button')].find((item) => item.textContent === '删除')!);

  expect(remove).toHaveBeenCalledWith('c');
});

it('页头下照 Pro Orders 是一行隐私说明加工具行：左筛选、右「保存历史」sm 下拉，不再有两行卡', () => {
  const description = host.querySelector('[data-testid="history-description"]')!;

  expect(description.textContent).toBe(
    '历史记录保存在这台设备上。「保存历史」决定本机录音和文字何时删除。',
  );
  const toolbar = host.querySelector('[data-testid="history-toolbar"]')!;

  expect(toolbar.previousElementSibling).toBe(description);
  // Left for filtering, right for retention period: Both are in the tool row, with filtering appearing first.
  const tablist = toolbar.querySelector('[role="tablist"]')!;
  const select = toolbar.querySelector('.select')!;

  expect(tablist.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  // The dropdown in the tool row selects "secondary" for HeroUI Pro, regardless of the surface.
  expect(select.classList.contains('select--secondary')).toBe(true);
  expect(select.classList.contains('select--primary')).toBe(false);
  expect(select.querySelector('.label')?.textContent).toBe('保存历史');
  const trigger = select.querySelector<HTMLButtonElement>('.select__trigger')!;

  expect(trigger.className).toContain('min-h-0 px-3 py-1.5 text-xs font-medium');
  expect(trigger.textContent).toContain('永远');
  expect(host.textContent).not.toContain('你的数据保持私密');
  expect(host.textContent).not.toContain('选择在此设备上保留历史记录的时间。');
});

it('首次读取完成前列表位置是 Skeleton，不先闪「还没有记录」', async () => {
  act(() => root.unmount());
  let resolve: (entries: HistoryEntry[]) => void = () => undefined;
  window.pressay.history.list = () =>
    new Promise<HistoryEntry[]>((done) => {
      resolve = done;
    });
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(HistoryPage));
  });
  await flush();

  expect(host.querySelector('[data-testid="history-skeleton"]')?.getAttribute('aria-busy')).toBe(
    'true',
  );
  const skeletons = [...host.querySelectorAll('[data-testid="history-skeleton"] .skeleton')];

  expect(skeletons.length).toBeGreaterThan(0);
  // The skeleton block is hidden from screen readers, with a short status announcement from the same block.
  for (const item of skeletons) expect(item.closest('[aria-hidden="true"]')).not.toBeNull();

  expect(host.querySelector('[data-testid="history-skeleton"] [role="status"]')?.textContent).toBe(
    '正在载入历史记录…',
  );
  expect(host.textContent).not.toContain('还没有记录');
  await act(async () => {
    resolve([]);
  });
  await flush();

  expect(host.querySelector('[data-testid="history-skeleton"]')).toBeNull();
  expect(host.textContent).toContain('还没有记录');
});

it('保存历史按从长到短展示，未设置时默认选中永远', async () => {
  const update = vi.spyOn(window.pressay.settings, 'update');
  await click(host.querySelector('.select__trigger')!);
  const options = [...document.body.querySelectorAll('[role="option"]')];

  expect(options.map((option) => option.textContent)).toEqual([
    '永远',
    '1 个月',
    '1 周',
    '24 小时',
    '从不',
  ]);
  expect(
    options
      .find((option) => option.getAttribute('aria-selected') === 'true')
      ?.getAttribute('data-key'),
  ).toBe('forever');
  expect(update).not.toHaveBeenCalled();
});

it.each(['en-US', 'zh-CN', 'zh-TW'] as const)(
  '历史与录音说明统一使用 keep / 保存：%s',
  (locale) => {
    const catalog = DESKTOP_CATALOGS[locale];
    const copy = [
      'history.keep_title',
      'history.shorten_keep_title',
      'history.shorten_keep_body',
      'history.private_note',
      'recordings.privacy',
    ] as const;
    for (const key of copy) expect(catalog[key]).not.toMatch(/保留|retention/iu);
  },
);

it('从永远缩短到一个月仍先确认，确认后才写入实际选择', async () => {
  const update = vi.spyOn(window.pressay.settings, 'update');
  await click(host.querySelector('.select__trigger')!);
  await click(document.body.querySelector('[role="option"][data-key="30d"]')!);

  expect(update).not.toHaveBeenCalled();
  const dialog = document.body.querySelector('[role="dialog"]')!;

  expect(dialog.textContent).toContain('缩短保存时长');
  const confirm = [...dialog.querySelectorAll('button')].find(
    (button) => button.textContent === '继续',
  )!;
  await click(confirm);

  expect(update).toHaveBeenCalledWith({ preferences: { historyRetention: '30d' } });
});

it('已有保留选项按实际值显示，延长到永远直接保存', async () => {
  const settings = await window.pressay.settings.get();
  settings.preferences.historyRetention = '7d';
  act(() => root.render(null));
  await act(async () => {
    root.render(createElement(HistoryPage));
  });
  await settle();
  const update = vi.spyOn(window.pressay.settings, 'update');

  expect(host.querySelector('.select__trigger')?.textContent).toContain('1 周');

  await click(host.querySelector('.select__trigger')!);

  expect(
    document.body.querySelector('[role="option"][aria-selected="true"]')?.getAttribute('data-key'),
  ).toBe('7d');

  await click(document.body.querySelector('[role="option"][data-key="forever"]')!);

  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  expect(update).toHaveBeenCalledWith({ preferences: { historyRetention: 'forever' } });
});

it('关闭后留存与进过剪贴板的记录不标出口；只有失败显示标签且不混入用户内容', async () => {
  data = [
    { ...COMMAND, id: 'd', status: 'copied', createdAt: ENTRIES[0]!.createdAt },
    { ...ENTRIES[0]!, id: 'e', status: 'copied' },
    { ...COMMAND, id: 'f', status: 'closed', createdAt: ENTRIES[0]!.createdAt },
    { ...ENTRIES[0]!, id: 'g', status: 'closed' },
    { ...ENTRIES[1]!, id: 'h', status: 'closed', createdAt: ENTRIES[0]!.createdAt },
    { ...ENTRIES[0]!, id: 'i', status: 'failed' },
  ];
  await act(async () => {
    refresh();
  });
  await flush();

  expect(rows()).toHaveLength(data.length);
  for (const [index, entry] of data.slice(0, -1).entries()) {
    expect(rows()[index]!.querySelector('p')!.textContent).toBe(entry.text);
  }

  expect(
    rows()
      .at(-1)!
      .querySelector('[data-testid="history-actions"]')!
      .classList.contains('opacity-100'),
  ).toBe(true);
  const failed = rows().at(-1)!.querySelector('p')!;

  expect(failed.firstElementChild?.textContent).toBe('失败');
  expect(failed.firstElementChild?.hasAttribute('data-user-content')).toBe(false);
  expect(failed.querySelector('[data-user-content]')?.textContent).toBe(ENTRIES[0]!.text);
});

it('筛选是与词典同形的 HeroUI 分段控件：一条轨道，Tab 只停选中项，方向键移动并即时切换', async () => {
  const tablist = host.querySelector('[role="tablist"]')!;
  // HeroUI Tabs default layout: The track is `tabs__list-container`, and one `tabs__indicator` is pressed under the selected item.
  expect(tablist.closest('.tabs__list-container')).not.toBeNull();
  expect(tablist.getAttribute('aria-label')).toBe('筛选历史');
  const tabs = [...tablist.querySelectorAll<HTMLElement>('[role="tab"]')];

  expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1, -1]);
  expect(tabs[0]!.querySelector('.tabs__indicator')).not.toBeNull();
  expect(tabs[1]!.querySelector('.tabs__indicator')).toBeNull();
  act(() => tabs[0]!.focus());
  await act(async () => {
    await userEvent.keyboard('{ArrowLeft}');
  });

  expect(tabs[3]!.getAttribute('aria-selected')).toBe('true');
  expect(document.activeElement).toBe(tabs[3]);
  expect(rows()).toHaveLength(1);

  await act(async () => {
    await userEvent.keyboard('{Home}');
  });

  expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
  expect(rows()).toHaveLength(3);
});

it('筛选在分页前完成，位于第一百条之后的指令也可找到', async () => {
  data = [
    ...Array.from({ length: 120 }, (_, index) => ({ ...ENTRIES[0]!, id: String(index) })),
    COMMAND,
  ];
  await act(async () => {
    refresh();
  });
  await flush();

  expect(rows()).toHaveLength(100);

  await click(host.querySelectorAll('[role="tab"]')[3]!);

  expect(rows()).toHaveLength(1);
  expect(rows()[0]!.textContent).toContain(COMMAND.text);
});

async function showAudio(): Promise<void> {
  data = [{ ...ENTRIES[0]!, recordingId }, { ...COMMAND, recordingId: recordingId2 }, ENTRIES[1]!];
  playable = [recordingId, recordingId2].map((id) => ({
    id,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));
  await act(async () => {
    refresh();
    refreshRecordings();
  });
}
/** "Retry Transcription" appears only when the local recording is still available: use it to view the list of available recording identities. */
const retryItem = (row = 0) => menuItem(rows()[row]!, '重试转录');

it('更多菜单只有重试转录与删除转录，不提供播放录音；录音可用性读取本地关联而非服务端ID', async () => {
  await showAudio();

  expect(actionLabels(rows()[0]!)).toEqual(['复制', '反馈', '更多']);
  expect(actionLabels(rows()[1]!)).toEqual(['详情', '复制结果', '反馈', '更多']);
  expect(actionLabels(rows()[2]!)).toEqual(['复制', '反馈', '更多']);
  // "Retry Transcription" only retains the spoken lines that are still available for recording on this machine; the text of the command lines is the model result and is not provided; lines without recording on this machine are only deleted.
  expect(await menuLabels(rows()[0]!)).toEqual(['重试转录', '删除转录']);
  expect(await menuLabels(rows()[1]!)).toEqual(['删除转录']);
  expect(await menuLabels(rows()[2]!)).toEqual(['删除转录']);
  for (const row of rows()) {
    expect(await menuItem(row, '播放录音')).toBeNull();
    expect(await menuItem(row, '停止播放')).toBeNull();
  }
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });
  // The page does not create a player, and there is no entry to read audio bytes on the bridge.
  expect(host.querySelector('audio')).toBeNull();
  expect('readAudio' in window.pressay.recordings).toBe(false);
  // After the menu is collapsed, the action to return to the hover state is not displayed.
  expect(
    rows()[0]!.querySelector('[data-testid="history-actions"]')!.classList.contains('opacity-100'),
  ).toBe(false);
  expect(recover).not.toHaveBeenCalled();
});

it('磁盘音频删除或账户切换立即撤下重试转录，迟到的列表不能把旧录音放回来', async () => {
  await showAudio();

  expect(await retryItem()).not.toBeNull();
  playable = [];
  await act(async () => refreshRecordings());

  expect(await retryItem()).toBeNull();
  // Notify arrival, clear first then reread: Old lists in transit are ineffective even if they arrive late.
  let resolve!: (value: PlayableRecording[]) => void;
  window.pressay.recordings.listPlayable = () =>
    new Promise((done) => {
      resolve = done;
    });
  await act(async () => refreshRecordings());
  const stale = resolve;
  window.pressay.recordings.listPlayable = async () => [];
  await act(async () => refreshRecordings());
  await act(async () => stale([{ id: recordingId, expiresAt: null }]));

  expect(await retryItem()).toBeNull();
});

it('到期立即撤下重试转录，不依赖每分钟磁盘清理事件', async () => {
  vi.useFakeTimers();
  await showAudio();

  expect(await retryItem()).not.toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });

  expect(await retryItem()).toBeNull();
});

it('[pressay-rf-2026-10-25-2] 永久录音一直可用，缩短期限后立即撤下', async () => {
  vi.useFakeTimers();
  await showAudio();
  playable = [{ id: recordingId, expiresAt: null }];
  await act(async () => refreshRecordings());

  expect(await retryItem()).not.toBeNull();

  await act(async () => {
    await vi.advanceTimersByTimeAsync(30 * 86_400_000);
  });

  expect(await retryItem()).not.toBeNull();
  playable = [{ id: recordingId, expiresAt: new Date(Date.now() - 1).toISOString() }];
  await act(async () => refreshRecordings());

  expect(await retryItem()).toBeNull();
});

it('[pressay-rf-2026-10-25-2] 三十天期限不会溢出浏览器定时器，延长为永久后保持可用', async () => {
  vi.useFakeTimers();
  await showAudio();
  playable = [{ id: recordingId, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }];
  await act(async () => refreshRecordings());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(25 * 86_400_000);
  });

  expect(await retryItem()).not.toBeNull();
  playable = [{ id: recordingId, expiresAt: null }];
  await act(async () => refreshRecordings());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10 * 86_400_000);
  });

  expect(await retryItem()).not.toBeNull();
});

it('旧历史仅以同名ID匹配；离开页面退订录音变化', async () => {
  data = [{ ...ENTRIES[0]!, id: recordingId }];
  playable = [{ id: recordingId, expiresAt: new Date(Date.now() + 60_000).toISOString() }];
  await act(async () => {
    refresh();
    refreshRecordings();
  });

  expect(await retryItem()).not.toBeNull();
  await act(async () => {
    await userEvent.keyboard('{Escape}');
  });
  await act(async () => root.render(null));

  expect(recordingListeners.size).toBe(0);
});

it('通知指定的旧录音不被筛选和分页挡住，原位聚焦且不自动恢复', async () => {
  data = Array.from({ length: 102 }, (_, i) => ({
    ...ENTRIES[0]!,
    id: `older-${i}`,
    createdAt: new Date(Date.now() - i * 60_000).toISOString(),
    ...(i === 101 ? { recordingId } : {}),
    text: `第 ${i} 条`,
  }));
  await act(async () => {
    refresh();
  });

  expect(rows()).toHaveLength(100);
  await act(async () => root.render(createElement(HistoryPage, { focusRecordingId: recordingId })));
  await flush();

  expect(rows()).toHaveLength(102);
  expect(document.activeElement?.getAttribute('data-recording-id')).toBe(recordingId);
  expect(recover).not.toHaveBeenCalled();
});
