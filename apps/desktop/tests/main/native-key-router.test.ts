import { SHORTCUT_HOLD_HINT_MS, type ShortcutBinding } from '../../src/shared/shortcuts.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createNativeKeyRouter } from '../../src/main/shortcuts/native-key-router.js';
import {
  ShortcutEngine,
  type ShortcutEngineEvent,
} from '../../src/main/shortcuts/shortcut-engine.js';

function setup(
  binding: ShortcutBinding = ['Fn'],
  onGlobalEscape?: () => boolean,
): {
  route: (keys: readonly string[]) => void;
  events: ShortcutEngineEvent[];
} {
  const engine = new ShortcutEngine(binding);
  const events: ShortcutEngineEvent[] = [];
  engine.on('intent', (event: ShortcutEngineEvent) => events.push(event));
  return {
    route: createNativeKeyRouter({
      engine,
      getBinding: () => binding,
      ...(onGlobalEscape ? { onGlobalEscape } : {}),
    }),
    events,
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('Esc 分流', () => {
  it('候选按压期间 Esc 静默销毁，且等全部松开后才允许下一次触发', () => {
    const { route, events } = setup();
    route(['Fn']);
    route(['Fn', 'Escape']);
    route(['Fn']);
    vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS * 2);

    expect(events).toEqual([{ type: 'arm' }, { type: 'discard' }]);

    route([]);
    route(['Fn']);
    route([]);

    expect(events.at(-1)).toEqual({ type: 'tap' });
  });

  it('待机时 Esc 不影响之后的快捷键', () => {
    const { route, events } = setup();
    route(['Escape']);
    route([]);
    route(['Fn']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
  });

  it('手势结束后的在途 run 由全局终止接管，且等全部松开才恢复转发', () => {
    // Direct Writing Preparation Period/Work Area Recording Period: The engine is idle, but it is still running. The Esc key must still be effective.
    const onGlobalEscape = vi.fn(() => true);
    const { route, events } = setup(['Fn'], onGlobalEscape);
    route(['Escape']);

    expect(onGlobalEscape).toHaveBeenCalledOnce();

    // Do not trigger the novice gesture by pressing the binding key before it is released (same anti-rebound rule as cancellation in the recording).
    route(['Escape', 'Fn']);
    vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS * 2);

    expect(events).toEqual([]);

    route([]);
    route(['Fn']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
  });

  it('没有在途工作时 Esc 原样落回引擎，待机行为不变', () => {
    const onGlobalEscape = vi.fn(() => false);
    const { route, events } = setup(['Fn'], onGlobalEscape);
    route(['Escape']);

    expect(onGlobalEscape).toHaveBeenCalledOnce();
    route([]);
    route(['Fn']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
  });

  it('按压窗口打开时也先终止会话，不能只销毁候选却留下录音', () => {
    const onGlobalEscape = vi.fn(() => true);
    const { route, events } = setup(['Fn'], onGlobalEscape);
    route(['Fn']);
    route(['Fn', 'Escape']);

    expect(onGlobalEscape).toHaveBeenCalledOnce();
    route(['Fn']);
    vi.advanceTimersByTime(SHORTCUT_HOLD_HINT_MS * 2);
    route([]);

    expect(events).toEqual([{ type: 'arm' }]);
    route(['Fn']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'arm' }, { type: 'tap' }]);
  });

  it('组合键松开一部分时 Esc 取消待提交动作，完全释放后不会迟到点按', () => {
    const { route, events } = setup(['LeftControl', 'LeftShift'], () => true);
    route(['LeftControl', 'LeftShift']);
    route(['LeftShift']);
    route(['LeftShift', 'Escape']);
    route(['LeftShift']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }]);
  });

  it('Esc 被绑定后只作为点按触发键，不再兼任全局终止', () => {
    const onGlobalEscape = vi.fn(() => true);
    const { route, events } = setup(['Escape'], onGlobalEscape);
    route(['Escape']);
    route([]);

    expect(events).toEqual([{ type: 'arm' }, { type: 'tap' }]);
    expect(onGlobalEscape).not.toHaveBeenCalled();
  });
});
