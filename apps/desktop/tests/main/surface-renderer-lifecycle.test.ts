import { EventEmitter } from 'node:events';

import type { BrowserWindow } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';

import {
  attachSurfaceRendererRecovery,
  reconcileSurfaceOnLoad,
} from '../../src/main/windows/surface-renderer-lifecycle.js';

vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger: { event: vi.fn() } }));

function createWindow() {
  const contents = Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    reload: vi.fn(),
  });
  const window = Object.assign(new EventEmitter(), {
    webContents: contents,
    isDestroyed: () => false,
  });
  return { window, contents, browserWindow: window as unknown as BrowserWindow };
}

afterEach(() => vi.useRealTimers());

it('浮层首次就绪及渲染器重新加载时都重新收敛显隐', () => {
  const { window, contents, browserWindow } = createWindow();
  const reconcile = vi.fn();
  reconcileSurfaceOnLoad(browserWindow, reconcile);

  window.emit('ready-to-show');
  contents.emit('did-finish-load');
  contents.emit('did-finish-load');

  expect(reconcile).toHaveBeenCalledTimes(3);
});

it('浮层异常退避时合并重复失败，主帧恢复后重置退避，关窗后取消后续重载', () => {
  vi.useFakeTimers();
  const { window, contents, browserWindow } = createWindow();
  attachSurfaceRendererRecovery('capsule', browserWindow);

  contents.emit('did-fail-load', {}, -3, '', '', true);
  contents.emit('did-fail-load', {}, -2, '', '', false);
  contents.emit('render-process-gone', {}, { reason: 'clean-exit' });
  expect(vi.getTimerCount()).toBe(0);

  contents.emit('did-fail-load', {}, -2, '', '', true);
  contents.emit('render-process-gone', {}, { reason: 'crashed' });
  vi.advanceTimersByTime(250);
  expect(contents.reload).toHaveBeenCalledTimes(1);

  contents.emit('render-process-gone', {}, { reason: 'crashed' });
  vi.advanceTimersByTime(250);
  expect(contents.reload).toHaveBeenCalledTimes(1);

  contents.emit('did-finish-load');
  contents.emit('render-process-gone', {}, { reason: 'crashed' });
  vi.advanceTimersByTime(250);
  expect(contents.reload).toHaveBeenCalledTimes(2);

  contents.emit('render-process-gone', {}, { reason: 'crashed' });
  window.emit('closed');
  vi.runAllTimers();
  expect(contents.reload).toHaveBeenCalledTimes(2);
});
