// @vitest-environment jsdom
import { act, createElement, StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InAppNotificationScheduler } from '../../../src/renderer/hub/notifications/in-app-notification-scheduler.js';
import {
  HubNotificationProvider,
  useInAppNotifications,
  InAppNotificationHost,
  InAppToastProjection,
} from '../../../src/renderer/hub/notifications/in-app-notification-host.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';

const content = { title: { key: 'action.copy' as const }, level: 'success' as const };

describe('应用内调度与真实 HeroUI 投影', () => {
  let scheduler: InAppNotificationScheduler;
  let root: Root | undefined;
  let element: HTMLDivElement;
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({
        matches: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    scheduler = new InAppNotificationScheduler();
    element = document.createElement('div');
    document.body.append(element);
    const settings = defaultSettingsView('darwin', 'en-US');
    Object.defineProperty(window, 'pressay', {
      configurable: true,
      value: {
        app: { getPlatform: () => 'darwin' },
        settings: {
          get: () => Promise.resolve(settings),
          onChanged: () => () => undefined,
        },
      } as unknown as DesktopBridge,
    });
  });
  afterEach(() => {
    act(() => root?.unmount());
    root = undefined;
    scheduler.clear();
    element.remove();
    vi.useRealTimers();
  });

  it('相同消息去重；撤销等待实例和旧 token 不影响当前实例', () => {
    const first = scheduler.post('save', content);

    expect(scheduler.post('save', content)).toBe(first);
    const queued = scheduler.post('delete', content);
    scheduler.dismiss(queued);
    scheduler.dismiss('stale');

    expect(scheduler.current()?.instanceId).toBe(first);
    scheduler.dismiss(first);

    expect(scheduler.current()).toBeNull();
  });

  it('HeroUI 仅收到当前一条，没有自己的到期计时，关闭才推进下一条', async () => {
    const projection = new InAppToastProjection(scheduler);
    const stop = projection.attach();
    scheduler.post('first', content);
    const second = scheduler.post('second', content);

    expect(projection.queue.visibleToasts).toHaveLength(1);
    expect(projection.queue.visibleToasts[0]?.timer).toBeUndefined();
    projection.queue.close(projection.queue.visibleToasts[0]!.key);
    await Promise.resolve();

    expect(scheduler.current()?.instanceId).toBe(second);
    expect(projection.queue.visibleToasts).toHaveLength(1);
    stop();

    expect(projection.queue.visibleToasts).toHaveLength(0);
    expect(scheduler.current()?.instanceId).toBe(second);
  });

  it('隐藏暂停；等待项显示后才开始五秒计时', () => {
    scheduler.post('first', content);
    const second = scheduler.post('second', content);
    vi.advanceTimersByTime(2000);
    scheduler.setVisible(false);
    vi.advanceTimersByTime(60_000);
    scheduler.setVisible(true);
    vi.advanceTimersByTime(3000);

    expect(scheduler.current()?.instanceId).toBe(second);
    vi.advanceTimersByTime(5000);

    expect(scheduler.current()).toBeNull();
  });

  it('真实 Toast 在 StrictMode 下只呈现一条，空队列不留下通知，卸载停止计时', async () => {
    root = createRoot(element);
    await act(async () =>
      root!.render(
        createElement(StrictMode, null, createElement(InAppNotificationHost, { scheduler })),
      ),
    );

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(0);

    await act(async () => {
      scheduler.post('first', content);
      scheduler.post('second', content);
    });

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);
    expect(document.body.textContent).toContain('Copy');
    expect(document.querySelector('[data-slot="toast-indicator"] svg')).not.toBeNull();
    expect(document.querySelectorAll('[data-slot="toast"] button')).toHaveLength(0);

    await act(async () => {
      scheduler.clear();
    });

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = undefined;

    expect(vi.getTimerCount()).toBe(0);
  });

  it('真实组件关闭推进，隐藏的后续通知不会提前出现在 DOM 中', async () => {
    root = createRoot(element);
    await act(async () => root!.render(createElement(InAppNotificationHost, { scheduler })));
    const secondTitle = { ...content, title: { key: 'action.copy_again' as const } };
    await act(async () => {
      scheduler.post('first', { ...content, level: 'danger' });
      scheduler.post('second', secondTitle);
    });

    expect(document.body.textContent).not.toContain('Copy Again');

    await act(async () => {
      document.querySelector<HTMLButtonElement>('[data-slot="toast"] button')!.click();
    });

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);
    expect(document.body.textContent).toContain('Copy Again');

    await act(async () => vi.advanceTimersByTime(4999));

    expect(scheduler.current()).not.toBeNull();

    await act(async () => vi.advanceTimersByTime(1));

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(0);
  });

  it('有待处理项时卸载展示适配停止计时，重挂载沿用剩余时间', async () => {
    root = createRoot(element);
    await act(async () => root!.render(createElement(InAppNotificationHost, { scheduler })));
    await act(async () => {
      scheduler.post('first', content);
      vi.advanceTimersByTime(2000);
    });
    await act(async () => root!.unmount());
    root = undefined;

    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    root = createRoot(element);
    await act(async () => root!.render(createElement(InAppNotificationHost, { scheduler })));
    await act(async () => vi.advanceTimersByTime(3000));

    expect(scheduler.current()).toBeNull();
  });

  it('Hub 账户事件清除可见与等待项，卸载取消订阅', async () => {
    let notify = (): void => {};
    const unsubscribe = vi.fn();
    Object.defineProperty(window, 'pressay', {
      configurable: true,
      value: {
        ...window.pressay,
        auth: {
          onStateChanged: (listener: () => void) => {
            notify = listener;
            return unsubscribe;
          },
        },
      },
    });
    let hubScheduler: InAppNotificationScheduler | undefined;
    function Probe() {
      hubScheduler = useInAppNotifications();
      return null;
    }
    root = createRoot(element);
    await act(async () =>
      root!.render(createElement(HubNotificationProvider, null, createElement(Probe))),
    );
    await act(async () => {
      hubScheduler!.post('first', content);
      hubScheduler!.post('second', content);
    });

    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(1);

    await act(async () => notify());

    expect(hubScheduler!.current()).toBeNull();
    expect(document.querySelectorAll('[data-slot="toast"]')).toHaveLength(0);
    await act(async () => root!.unmount());
    root = undefined;

    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
