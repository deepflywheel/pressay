// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mountModes } from '../../src/lib/home-modes';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
  document.body.replaceChildren();
});

it('没有直达锚点时先显示写邮件，点击与方向键只切换一个示例，旧链接和浏览器记录仍能定位对应内容', () => {
  document.body.innerHTML = `
    <section id="modes">
      <div class="mode-choices">
        <button id="tab-dictation">Reply</button>
        <button id="tab-commands" data-default>Write an email</button>
        <button id="tab-translation">Translate</button>
      </div>
      <div class="mode-stage">
        <section id="dictation" class="mode-panel"></section>
        <section id="commands" class="mode-panel"></section>
        <section id="translation" class="mode-panel"></section>
      </div>
    </section>`;
  const root = document.querySelector<HTMLElement>('#modes')!;
  root.scrollIntoView = vi.fn();
  mountModes(root);

  const expectActive = (id: string) => {
    const active = root.querySelectorAll('[role=tab][aria-selected=true]');
    expect(active).toHaveLength(1);
    expect(active[0]?.id).toBe('tab-' + id);
    for (const panel of root.querySelectorAll<HTMLElement>('[role=tabpanel]')) {
      expect(panel.inert).toBe(panel.id !== id);
      const label = panel.getAttribute('aria-labelledby')!;
      expect(label).toBe('tab-' + panel.id);
      expect(document.getElementById(label)!.tabIndex).toBe(panel.inert ? -1 : 0);
    }
  };
  expectActive('commands');
  expect(root.scrollIntoView).not.toHaveBeenCalled();
  const first = root.querySelector<HTMLButtonElement>('button')!;
  first.click();
  expectActive('dictation');
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true }));
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
  expectActive('dictation');
  first.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
  expectActive('translation');
  expect(document.activeElement?.id).toBe('tab-translation');

  const navigate = (hash: string) => {
    history.replaceState({}, '', hash);
    window.dispatchEvent(new Event('hashchange'));
  };
  navigate('#command-create');
  expectActive('commands');
  // A later native jump to the nested draft must not leave the controls above the viewport.
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => callback(0));
  window.dispatchEvent(new Event('load'));
  expect(root.scrollIntoView).toHaveBeenCalledTimes(2);
  navigate('#cleanup-repetition');
  expectActive('dictation');
  navigate('#translation');
  expectActive('translation');
  navigate('#privacy');
  expectActive('translation');
  expect(root.scrollIntoView).toHaveBeenCalledTimes(4);
});
