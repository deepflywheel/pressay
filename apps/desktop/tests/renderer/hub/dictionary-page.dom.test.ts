// @vitest-environment jsdom

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import type { DictionaryEntry } from '@pressay/contracts';

import { DictionaryPage } from '../../../src/renderer/hub/pages/dictionary/dictionary-page.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

function entry(
  overrides: Partial<DictionaryEntry> & { id: string; word: string },
): DictionaryEntry {
  const createdAt = new Date(
    Date.now() - Number(overrides.id.replace(/\D/gu, '')) * 60_000,
  ).toISOString();
  return {
    source: 'learned',
    createdAt,
    modifiedAt: createdAt,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: 1,
    ...overrides,
  };
}
const ENTRIES = [
  entry({ id: 'w1', word: '深飞轮', source: 'learned', heardAs: ['神飞轮'] }),
  entry({ id: 'w2', word: 'Pressay', source: 'manual', pinned: true }),
  entry({ id: 'w3', word: 'Electron', source: 'import' }),
];
const update = vi.fn();
const removeMany = vi.fn();
const remove = vi.fn();
let root: Root;
let host: HTMLDivElement;
let settings = defaultSettingsView('darwin', 'zh-CN');
// There are three forms of elements that can be clicked: buttons, labels of segmented controls (role=tab), and menu items (role=menuitem).
// The menu and popups are connected to the body using React Aria, so they are located in the body.
const buttons = () => [
  ...document.body.querySelectorAll<HTMLElement>('button, [role="tab"], [role="menuitem"]'),
];
const button = (name: string) => {
  const found = buttons().find(
    (item) => item.textContent === name || item.getAttribute('aria-label') === name,
  );
  if (!found) throw new Error(`没有名为「${name}」的按钮`);
  return found;
};
const cells = () => [...host.querySelectorAll('[data-testid="dictionary-cell"]')];
const words = () => cells().map((cell) => cell.querySelector('[data-selectable]')?.textContent);
const click = async (element: Element) =>
  act(async () => {
    await userEvent.click(element);
  });
const flush = async () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  vi.clearAllMocks();
  update.mockResolvedValue({ status: 'written', entries: ENTRIES });
  removeMany.mockResolvedValue([ENTRIES[0]]);
  remove.mockResolvedValue(ENTRIES.slice(1));
  settings = defaultSettingsView('darwin', 'zh-CN');
  const bridge = {
    app: { getPlatform: () => 'darwin' },
    settings: { get: async () => settings, onChanged: () => () => undefined },
    dictionary: {
      list: async () => ENTRIES,
      onChanged: () => () => undefined,
      update,
      removeMany,
      remove,
    },
  } as unknown as DesktopBridge;
  Object.defineProperty(window, 'pressay', { configurable: true, value: bridge });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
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

async function render(locale: 'en-US' | 'zh-CN' | 'zh-TW' = 'zh-CN'): Promise<void> {
  settings = defaultSettingsView('darwin', locale);
  await act(async () => {
    root.render(createElement(DictionaryPage));
  });
  // First read to land (skeleton screen exit): When the machine is busy, a macro task may not be sufficient; when reading is deliberately suspended, continue asserting as usual after 50 rounds.
  await flush();
  for (
    let round = 0;
    round < 50 && host.querySelector('[data-testid="dictionary-skeleton"]');
    round += 1
  )
    await flush();
}

it('置顶的词排在最前，来源标签只筛选不分组，筛到空的一类直接说明', async () => {
  await render();

  expect(words()).toEqual(['Pressay', '深飞轮', 'Electron']);
  // The entry grid always has only words on one line; pinned additional labels with sticky notes.
  expect(cells()[1]?.textContent).toBe('深飞轮');
  expect(cells()[1]?.textContent).not.toContain('听成');
  expect(cells()[0]?.textContent).toBe('Pressay');
  expect(cells()[0]?.querySelector('[role="img"][aria-label="置顶"]')).not.toBeNull();
  expect(cells()[2]?.textContent).toBe('Electron');
  expect(cells().map((cell) => cell.querySelector('[title]')?.getAttribute('title'))).toEqual([
    '手动添加',
    '自动添加',
    '手动添加',
  ]);

  await click(button('手动添加'));

  expect(words()).toEqual(['Pressay', 'Electron']);
  expect(buttons().some((item) => item.textContent === '导入')).toBe(false);

  await click(button('自动添加'));

  expect(words()).toEqual(['深飞轮']);

  await click(button('全部'));

  expect(words()).toHaveLength(3);
});

it('批量选择后可退出，删除前列出完整选择，确认后才执行', async () => {
  await render();
  await click(button('批量选择'));
  const checkbox = host.querySelector<HTMLInputElement>(
    'input[type="checkbox"][aria-label="Pressay"]',
  )!;
  await click(checkbox);

  expect(host.textContent).toContain('已选择 1 个词');
  expect(buttons().some((item) => item.getAttribute('aria-label') === '更多')).toBe(false);

  await click(button('完成'));

  expect(host.textContent).not.toContain('已选择');
  expect(host.textContent).toContain('全部');
  await click(button('批量选择'));

  await click(
    host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Pressay"]')!,
  );
  await click(
    host.querySelector<HTMLInputElement>('input[type="checkbox"][aria-label="Electron"]')!,
  );
  await click(button('删除 2 条'));

  const dialog = document.body.querySelector('[role="dialog"]')!;
  expect([...dialog.querySelectorAll('li')].map((item) => item.textContent)).toEqual([
    'Pressay',
    'Electron',
  ]);
  expect(removeMany).not.toHaveBeenCalled();
  await click(button('取消'));
  expect(removeMany).not.toHaveBeenCalled();
  expect(host.textContent).toContain('已选择 2 个词');
  await click(button('删除 2 条'));
  await click(button('删除'));
  expect(removeMany).toHaveBeenCalledWith(['w2', 'w3']);
  expect(words()).toEqual(['深飞轮']);
});

it('更多菜单承载编辑与置顶；编辑改成已有的词在弹窗里说原因，不静默关闭', async () => {
  await render();
  const more = cells()[1]!.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!;
  await click(more);

  expect(document.body.querySelector('[role="menu"]')).not.toBeNull();

  await click(button('置顶'));

  expect(update).toHaveBeenCalledWith('w1', { pinned: true });
  expect(document.body.querySelector('[role="menu"]')).toBeNull();

  await click(cells()[1]!.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!);
  await click(button('编辑'));
  const dialog = document.body.querySelector('[role="dialog"]')!;

  expect(dialog.textContent).toContain('编辑词条');
  expect(dialog.textContent).toContain('自动添加');
  // The misheard form only serves for injection; it does not appear anywhere on the dictionary page.
  expect(dialog.textContent).not.toContain('神飞轮');
  const input = dialog.querySelector<HTMLInputElement>('input')!;

  expect(input.value).toBe('深飞轮');
  expect(button('保存').hasAttribute('disabled')).toBe(true);

  update.mockResolvedValueOnce({ status: 'exists', entries: ENTRIES });
  await act(async () => {
    await userEvent.clear(input);
    await userEvent.type(input, 'Pressay');
  });
  await click(button('保存'));

  expect(update).toHaveBeenCalledWith('w1', { word: 'Pressay' });
  expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  expect(document.body.querySelector('[role="alert"]')?.textContent).toBe('这个词条已在词典中。');

  await act(async () => {
    await userEvent.clear(input);
    await userEvent.type(input, '深飞轮科技');
  });
  await click(button('保存'));

  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
});

it.each([
  ['zh-CN', ['全部', '自动添加', '手动添加'], '搜索'],
  ['en-US', ['All', 'Auto-added', 'Manually-added'], 'Search'],
  ['zh-TW', ['全部', '自動新增', '手動新增'], '搜尋'],
] as const)(
  'pressay-rf-2026-09-15-2 %s 来源标签简短，搜索框展开时无数量旁注，Esc 清空查询且焦点留在框里',
  async (locale, labels, placeholder) => {
    await render(locale);

    expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual(
      labels,
    );
    const toolbar = host.querySelector('[data-testid="dictionary-toolbar"]')!;
    const field = toolbar.querySelector<HTMLElement>('[data-testid="dictionary-search"]')!;
    // The search box in the toolbar is set to "secondary" according to HeroUI Pro, regardless of the surface.
    expect(field.classList.contains('search-field--secondary')).toBe(true);
    expect(field.classList.contains('search-field--primary')).toBe(false);
    expect(field.dataset.filled).toBe('false');
    expect(toolbar.querySelector(`button[aria-label="${placeholder}"]`)).toBeNull();
    const input = field.querySelector<HTMLInputElement>('input[type="search"]')!;

    expect(input.placeholder).toBe(placeholder);
    expect(field.getAttribute('aria-label') ?? input.getAttribute('aria-label')).toBe(placeholder);
    expect(toolbar.textContent).toBe(labels.join(''));

    await act(async () => {
      await userEvent.type(input, 'PRESS');
    });

    expect(words()).toEqual(['Pressay']);

    await click(button(labels[1]));

    expect(words()).toHaveLength(0);
    expect(input.value).toBe('PRESS');
    expect(field.dataset.filled).toBe('true');
    await click(input);
    await act(async () => {
      await userEvent.keyboard('{Escape}');
    });
    // Esc only clears the query (default for HeroUI SearchField): The box remains in place, and the focus remains on the box.
    expect(toolbar.querySelector('input[type="search"]')).toBe(input);
    expect(input.value).toBe('');
    expect(document.activeElement).toBe(input);
    expect(field.dataset.filled).toBe('false');
    expect(words()).toEqual(['深飞轮']);

    await click(button(labels[0]));

    expect(words()).toHaveLength(3);
  },
);

it('搜索框非空时失焦保持展开；非空查询失焦后保留且不抢焦点，清除按钮清空查询', async () => {
  await render();
  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await click(input);
  await click(button('手动添加'));

  expect(host.querySelector('input[type="search"]')).toBe(input);
  expect(document.activeElement).toBe(button('手动添加'));
  await act(async () => {
    await userEvent.type(input, 'electron');
  });
  await click(button('全部'));

  expect(host.querySelector('input[type="search"]')).toBe(input);
  expect(input.value).toBe('electron');
  expect(words()).toEqual(['Electron']);
  expect(document.activeElement).toBe(button('全部'));
  const clear = host.querySelector<HTMLButtonElement>('[data-testid="dictionary-search"] button')!;
  await click(clear);

  expect(input.value).toBe('');
  expect(words()).toHaveLength(3);
});

it('常规模式可点词编辑并从更多执行操作，批量模式下整格可选', async () => {
  await render();
  for (const cell of cells()) {
    const actions = cell.querySelector('[data-testid="dictionary-cell-actions"]')!;
    expect(actions.className).not.toMatch(/opacity|row-actions/u);
    const more = actions.querySelector<HTMLButtonElement>('button[aria-label="更多"]')!;
    expect(more.classList.contains('button--ghost')).toBe(true);
    expect(more.classList.contains('button--sm')).toBe(true);
    expect(cell.querySelector('input[type="checkbox"]')).toBeNull();
  }
  await click(button('编辑 Pressay'));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain('编辑词条');
  await click(button('取消'));
  await click(button('批量选择'));
  await click(cells()[0]!.querySelector('[data-selectable]')!);
  expect(host.textContent).toContain('已选择 1 个词');
  for (const cell of cells()) {
    expect(cell.querySelector('button[aria-label="更多"]')).toBeNull();
    expect(cell.querySelector('input[type="checkbox"]')).not.toBeNull();
  }
});

it('首次读取完成前网格位置是 Skeleton，不先闪「还没有词汇」', async () => {
  let resolve: (entries: DictionaryEntry[]) => void = () => undefined;
  window.pressay.dictionary.list = () =>
    new Promise<DictionaryEntry[]>((done) => {
      resolve = done;
    });
  await render();

  expect(host.querySelector('[data-testid="dictionary-skeleton"]')?.getAttribute('aria-busy')).toBe(
    'true',
  );
  const skeletons = [...host.querySelectorAll('[data-testid="dictionary-skeleton"] .skeleton')];

  expect(skeletons.length).toBeGreaterThan(0);
  // The skeleton block is hidden from screen readers, with a short status announcement from the same block.
  for (const item of skeletons) expect(item.closest('[aria-hidden="true"]')).not.toBeNull();

  expect(
    host.querySelector('[data-testid="dictionary-skeleton"] [role="status"]')?.textContent,
  ).toBe('正在载入词典…');
  expect(host.textContent).not.toContain('还没有词汇');
  expect(host.querySelector('[data-testid="dictionary-toolbar"]')).toBeNull();
  await act(async () => {
    resolve([]);
  });
  await flush();

  expect(host.querySelector('[data-testid="dictionary-skeleton"]')).toBeNull();
  expect(host.textContent).toContain('还没有词汇');
});

it('词典为空时三个标签照常显示，每个标签空着时各说各的；标签上方不另放说明行', async () => {
  window.pressay.dictionary.list = async () => [];
  await render();

  expect([...host.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent)).toEqual([
    '全部',
    '自动添加',
    '手动添加',
  ]);
  expect(host.querySelector('[data-testid="dictionary-search"]')).not.toBeNull();
  // Empty reference to Typeless Desktop: Three tabs with the same title, each with a separate description; the description for "All" appears only once, without duplicate lines.
  const all = 'Pressay 会记住你独特的名称和词汇，它们由你的修改自动学到，或由你手动添加。';

  expect(host.textContent).toContain('还没有词汇');
  expect(host.textContent!.split(all).length - 1).toBe(1);

  await click(button('自动添加'));

  expect(host.textContent).toContain('还没有词汇');
  expect(host.textContent).toContain(
    'Pressay 会从你的修改中自动学习你独特的名称和词汇，并添加到你的个人词典里。',
  );
  expect(host.textContent).not.toContain(all);

  await click(button('手动添加'));

  expect(host.textContent).toContain('你可以把独特的名称和词汇手动添加到个人词典里。');
});

it('跨来源选择时全选只影响当前结果，删除确认包括被筛掉的词条', async () => {
  await render();
  await click(button('批量选择'));
  await click(button('手动添加'));
  const selectVisible = () => host.querySelector<HTMLInputElement>('.dictionary-bulk input')!;
  await click(selectVisible());
  expect(host.textContent).toContain('已选择 2 个词');
  await click(button('自动添加'));
  expect(host.textContent).toContain('其中 2 个不在当前结果中');
  expect(selectVisible().checked).toBe(false);
  await click(selectVisible());
  expect(host.textContent).toContain('已选择 3 个词');
  await click(selectVisible());
  expect(host.textContent).toContain('已选择 2 个词');
  await click(button('删除 2 条'));
  await click(button('删除'));
  expect(removeMany).toHaveBeenCalledWith(['w2', 'w3']);
});
it('单词条删除失败不丢失原词，可在弹窗中重试', async () => {
  await render();
  remove.mockRejectedValueOnce(new Error('offline'));
  await click(cells()[1]!.querySelector('button[aria-label="更多"]')!);
  await click(button('删除'));
  expect(remove).not.toHaveBeenCalled();
  await click(button('删除'));
  expect(remove).toHaveBeenCalledWith('w1');
  expect(document.querySelector('[role="dialog"] [role="alert"]')).not.toBeNull();
  expect(words()).toContain('深飞轮');
  await click(button('删除'));
  expect(remove).toHaveBeenCalledTimes(2);
  expect(words()).not.toContain('深飞轮');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
it('快捷键搜索支持全角词条，无结果时可清空回到词典', async () => {
  await render();
  await act(async () => {
    await userEvent.keyboard('{Control>}f{/Control}ＰＲＥＳＳ');
  });
  expect(document.activeElement).toBe(host.querySelector('input[type="search"]'));
  expect(words()).toEqual(['Pressay']);
  await act(async () => {
    await userEvent.keyboard('z');
  });
  await click(button('清除搜索'));
  expect(words()).toHaveLength(3);
});

it('其他设备删除词条时关闭待确认弹窗，保留仍有效的选择', async () => {
  let refresh = (): void => undefined;
  window.pressay.dictionary.onChanged = (listener) => {
    refresh = listener;
    return () => undefined;
  };
  await render();
  await click(button('批量选择'));
  await click(host.querySelector('.dictionary-bulk input')!);
  await click(button('删除 3 条'));
  expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  window.pressay.dictionary.list = async () => ENTRIES.slice(1);
  await act(async () => refresh());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(host.textContent).toContain('已选择 2 个词');
  expect(removeMany).not.toHaveBeenCalled();
});
