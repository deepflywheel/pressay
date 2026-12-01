import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationScheduler } from '../src/index.js';

describe('共用通知调度内核', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const create = (changed: () => void = vi.fn()) =>
    new NotificationScheduler<string, string>(
      (id) => ({
        fifo: id.startsWith('receipt'),
        priority: id === 'blocking' ? 1 : 2,
        durationMs: id === 'persistent' ? null : 5000,
      }),
      'notice',
      changed,
    );

  it('回执保持 FIFO，等待期间不消耗停留时间', () => {
    const scheduler = create(() => scheduler.reconcileTimer());
    const first = scheduler.post('receipt-a', '先');
    const second = scheduler.post('receipt-b', '后');
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(5000);

    expect(scheduler.current()?.instanceId).toBe(second.instanceId);
    vi.advanceTimersByTime(4999);

    expect(scheduler.current()?.content).toBe('后');
    vi.advanceTimersByTime(1);

    expect(scheduler.current()).toBeNull();
    expect(scheduler.find(first.instanceId)).toBeNull();
  });

  it('隐藏与抢占保留计时余额', () => {
    const scheduler = create(() => scheduler.reconcileTimer());
    scheduler.post('ambient', '环境');
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(2000);
    scheduler.post('blocking', '阻塞');
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(5000);

    expect(scheduler.current()?.remainingMs).toBe(3000);
    scheduler.setVisible(false);
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(60_000);

    expect(scheduler.current()?.content).toBe('环境');
    scheduler.setVisible(true);
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(3000);

    expect(scheduler.current()).toBeNull();
  });

  it('状态替换使旧 token 失效，同优先级后来者先显示', () => {
    const scheduler = create();
    const old = scheduler.post('ambient', '旧');
    const current = scheduler.post('ambient', '新');

    expect(scheduler.remove(old.instanceId)).toBe(false);
    expect(scheduler.current()?.instanceId).toBe(current.instanceId);
    scheduler.post('another', '另一个');

    expect(scheduler.current()?.content).toBe('另一个');
    scheduler.clear();
  });

  it('常驻不自动过期；两个出口各自排队、撤销互不影响', () => {
    const desktop = create();
    const app = create();
    desktop.post('persistent', '桌面');
    app.post('receipt-a', '应用内');
    desktop.reconcileTimer();
    app.reconcileTimer();
    vi.advanceTimersByTime(60_000);

    expect(desktop.current()?.content).toBe('桌面');
    expect(app.current()).toBeNull();
    app.clear();

    expect(desktop.current()).not.toBeNull();
    desktop.clear();

    expect(vi.getTimerCount()).toBe(0);
  });

  it('按实例更新不会重建身份；暂停再恢复只消费剩余时间', () => {
    const scheduler = create();
    const entry = scheduler.post('receipt-a', '原文');
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(1000);
    scheduler.update(entry.instanceId, '已复制');
    scheduler.pause();

    expect(scheduler.current()).toMatchObject({
      instanceId: entry.instanceId,
      content: '已复制',
      remainingMs: 4000,
    });
    scheduler.reconcileTimer();
    vi.advanceTimersByTime(4000);

    expect(scheduler.current()).toBeNull();
  });
});
