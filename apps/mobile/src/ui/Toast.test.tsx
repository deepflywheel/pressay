import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Options = { label: string; duration: string; onHide: () => void };
const probe = vi.hoisted(() => ({
  owner: 'a',
  active: 'active',
  serial: 0,
  visible: new Map<string, Options>(),
  callbacks: [] as (() => void)[],
  listeners: new Set<(state: string) => void>(),
}));
vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: {
    get currentState() {
      return probe.active;
    },
    addEventListener: (_event: string, listener: (state: string) => void) => {
      probe.listeners.add(listener);
      return { remove: () => probe.listeners.delete(listener) };
    },
  },
}));
vi.mock('heroui-native', async () => {
  const ReactModule = await import('react');
  return {
    useThemeColor: () => 'green',
    useToast: () => {
      // Similar to the real Provider, show/hide causes re-rendering and changes in API references.
      const [, rerender] = ReactModule.useState(0);
      return {
        toast: {
          show: (options: Options) => {
            const id = String(++probe.serial);
            probe.visible.set(id, options);
            probe.callbacks.push(options.onHide);
            rerender((n) => n + 1);
            return id;
          },
          hide: (id: string) => {
            const options = probe.visible.get(id);
            probe.visible.delete(id);
            options?.onHide();
            rerender((n) => n + 1);
          },
        },
      };
    },
  };
});
vi.mock('../app/AppProvider', () => ({ useApp: () => ({ state: { ownerId: probe.owner } }) }));
vi.mock('./i18n', () => ({
  useLocale: () => 'en-US',
  translate: (_locale: string, key: string) => key,
}));
vi.mock('./Icon', () => ({ Icon: () => null }));
import { ToastHost, showToast } from './Toast';
let renderer: ReactTestRenderer;
function labels(): string[] {
  return [...probe.visible.values()].map((item) => item.label);
}
function appState(state: string): void {
  act(() => {
    probe.active = state;
    for (const listener of probe.listeners) listener(state);
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  probe.owner = 'a';
  probe.active = 'active';
  probe.serial = 0;
  probe.visible.clear();
  probe.callbacks.length = 0;
  act(() => {
    renderer = create(<ToastHost />);
  });
});
afterEach(() => {
  act(() => renderer.unmount());
  expect(probe.listeners.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(labels()).toEqual([]);
  vi.useRealTimers();
});
describe('主 App 通知投影与生命周期', () => {
  it('连续回执只投影一条，FIFO 到期后推进，HeroUI 不另行到期', () => {
    act(() => {
      showToast('A');
      showToast('B');
    });

    expect(labels()).toEqual(['A']);
    expect([...probe.visible.values()][0]?.duration).toBe('persistent');
    act(() => {
      vi.advanceTimersByTime(1400);
    });

    expect(labels()).toEqual(['B']);
    act(() => {
      vi.advanceTimersByTime(1400);
    });

    expect(labels()).toEqual([]);
  });
  it('后台撤投影暂停余额，回前台后旧投影回调不关闭恢复的通知', async () => {
    act(() => showToast('A'));
    const old = probe.callbacks[0]!;
    act(() => {
      vi.advanceTimersByTime(400);
    });
    appState('background');

    expect(labels()).toEqual([]);
    act(() => {
      vi.advanceTimersByTime(60000);
    });
    appState('active');
    await act(async () => {
      old();
      await Promise.resolve();
    });

    expect(labels()).toEqual(['A']);
    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(labels()).toEqual([]);
  });
  it('用户关闭推进；旧回调不能关闭下一条', async () => {
    act(() => {
      showToast('A');
      showToast('B');
    });
    const old = probe.callbacks[0]!;
    await act(async () => {
      probe.visible.clear();
      old();
      await Promise.resolve();
    });

    expect(labels()).toEqual(['B']);

    await act(async () => {
      old();
      await Promise.resolve();
    });

    expect(labels()).toEqual(['B']);
  });
  it('账户换代清除当前和等待项，旧到期与动作不影响新账户', async () => {
    act(() => {
      showToast('old');
      showToast('queued');
    });
    const old = probe.callbacks[0]!;
    act(() => {
      probe.owner = 'b';
      renderer.update(<ToastHost />);
    });

    expect(labels()).toEqual([]);
    act(() => showToast('new', 'description'));
    await act(async () => {
      old();
      await Promise.resolve();
    });
    act(() => {
      vi.advanceTimersByTime(3999);
    });

    expect(labels()).toEqual(['new']);
    act(() => {
      vi.advanceTimersByTime(1);
    });

    expect(labels()).toEqual([]);
  });
});
