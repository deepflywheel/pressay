import { describe, expect, it, vi } from 'vitest';
import { controlView, textView } from '../../src/react/view-state';

describe('流程与组件状态的适配器', () => {
  it('文字与控件写入即回调，读回最近一次写入；按下转发给全部点击监听', () => {
    const texts: string[] = [];
    const text = textView((value) => texts.push(value));

    expect(text.textContent).toBeNull();
    text.textContent = 'hello';
    text.textContent = null;

    expect(texts).toEqual(['hello', '']);
    expect(text.textContent).toBeNull();
    const states: unknown[] = [];
    const control = controlView({ hidden: true, disabled: false }, (state) => states.push(state));
    control.hidden = false;
    control.disabled = true;
    control.href = 'pressay://auth/browser';

    expect(control.pending).toBe(false);
    control.pending = true;

    expect([control.hidden, control.disabled, control.pending, control.href]).toEqual([
      false,
      true,
      true,
      'pressay://auth/browser',
    ]);
    expect(states.at(-1)).toEqual({
      hidden: false,
      disabled: true,
      pending: true,
      href: 'pressay://auth/browser',
    });
    const pressed = vi.fn();
    control.addEventListener('click', pressed);
    control.addEventListener('click', pressed);
    control.press();

    expect(pressed).toHaveBeenCalledTimes(2);
  });
});
