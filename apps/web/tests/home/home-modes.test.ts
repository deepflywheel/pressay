// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mountModes } from '../../src/lib/home-modes';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  history.replaceState({}, '', '/');
  document.body.replaceChildren();
});

it('语音示例在视口内轮播，手动切换后暂停，锚点链接能激活目标模式及示例', () => {
  document.body.innerHTML = `
    <section id="modes">
      <a class="example-link" href="#repetition">Example</a>
      <div class="mode-choices"><button>Dictate</button><button>Translate</button></div>
      <div class="mode-canvas">
        <section id="dictation" class="mode-panel">
          <div class="mode-stage"><article id="filler"></article><article id="repetition"></article></div>
          <div class="mode-examples">
            <button aria-controls="filler"><span class="rail"></span></button>
            <button aria-controls="repetition"><span class="rail"></span></button>
          </div>
          <button class="playback" data-play="Play" data-pause="Pause"></button>
        </section>
        <section id="translation" class="mode-panel"></section>
      </div>
    </section>`;
  const root = document.querySelector<HTMLElement>('#modes')!;
  const canvas = root.querySelector<HTMLElement>('.mode-canvas')!;
  root.scrollIntoView = vi.fn();
  let onIntersection!: IntersectionObserverCallback;
  const observe = vi.fn();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        onIntersection = callback;
      }
      observe = observe;
    },
  );
  const media = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal('matchMedia', () => media);
  mountModes(root);

  expect(observe).toHaveBeenCalledWith(canvas);
  onIntersection([], {} as IntersectionObserver);
  expect(canvas.classList.contains('in-view')).toBe(false);
  onIntersection(
    [{ intersectionRatio: 0.5 } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  );
  expect(canvas.classList.contains('in-view')).toBe(true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(canvas.classList.contains('background-tab')).toBe(true);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event('visibilitychange'));
  expect(canvas.classList.contains('background-tab')).toBe(false);

  const first = root.querySelector<HTMLElement>('#filler')!;
  const second = root.querySelector<HTMLElement>('#repetition')!;
  const toggle = root.querySelector<HTMLButtonElement>('.playback')!;
  const next = (index: number) =>
    root.querySelectorAll('.rail')[index]!.dispatchEvent(new Event('animationend'));
  expect(first.inert).toBe(false);
  expect(second.inert).toBe(true);
  next(0);
  expect(second.inert).toBe(false);
  next(0);
  expect(second.inert).toBe(false);
  next(1);
  expect(first.inert).toBe(false);
  toggle.click();
  expect(toggle.getAttribute('aria-label')).toBe('Play');
  next(0);
  expect(first.inert).toBe(false);

  const translation = root.querySelector<HTMLElement>('#translation')!;
  root.querySelectorAll('button')[1]!.click();
  expect(translation.inert).toBe(false);
  const navigate = (hash: string) => {
    history.replaceState({}, '', hash);
    window.dispatchEvent(new Event('hashchange'));
  };
  navigate('#dictation');
  expect(translation.inert).toBe(true);
  navigate('#repetition');
  expect(second.inert).toBe(false);
  expect(root.scrollIntoView).toHaveBeenCalledTimes(2);
  root.querySelectorAll('button')[1]!.click();
  const shortcut = root.querySelector<HTMLAnchorElement>('.example-link')!;
  for (const modifier of ['altKey', 'ctrlKey', 'metaKey', 'shiftKey']) {
    const event = new MouseEvent('click', { [modifier]: true, cancelable: true });
    shortcut.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(translation.inert).toBe(false);
  }
  shortcut.click();
  expect(translation.inert).toBe(true);
  expect(second.inert).toBe(false);
  expect(root.scrollIntoView).toHaveBeenCalledTimes(3);
  toggle.click();
  media.dispatchEvent(new Event('change'));
  expect(toggle.getAttribute('aria-label')).toBe('Pause');
  media.matches = true;
  media.dispatchEvent(new Event('change'));
  expect(toggle.getAttribute('aria-label')).toBe('Play');
});
