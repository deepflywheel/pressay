// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HOME_DEMO } from '../../src/content/home';
import { mountAppMarquee, mountSpeedDemo } from '../../src/lib/home-demo';

const disposers: (() => void)[] = [];
afterEach(() => {
  disposers.splice(0).forEach((dispose) => dispose());
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('应用图标流的播放边界', () => {
  it('只在可见且允许动效时播放，销毁后移除全部监听', () => {
    const root = document.createElement('div');
    let intersect!: IntersectionObserverCallback;
    let onMotion!: () => void;
    const reduced = {
      matches: false,
      addEventListener: vi.fn((_event: string, cb: () => void) => {
        onMotion = cb;
      }),
      removeEventListener: vi.fn(),
    };
    const disconnect = vi.fn();
    vi.stubGlobal('matchMedia', () => reduced);
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: IntersectionObserverCallback) {
          intersect = callback;
        }
        observe = vi.fn();
        disconnect = disconnect;
      },
    );
    const remove = vi.spyOn(document, 'removeEventListener');
    const dispose = mountAppMarquee(root);

    expect(root.dataset.marqueePlaying).toBe('false');
    const visible = (value: boolean) =>
      intersect(
        [{ isIntersecting: value } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    visible(true);

    expect(root.dataset.marqueePlaying).toBe('true');
    visible(false);

    expect(root.dataset.marqueePlaying).toBe('false');
    visible(true);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(root.dataset.marqueePlaying).toBe('false');
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(root.dataset.marqueePlaying).toBe('true');
    reduced.matches = true;
    onMotion();

    expect(root.dataset.marqueePlaying).toBe('false');
    reduced.matches = false;
    onMotion();

    expect(root.dataset.marqueePlaying).toBe('true');
    dispose();

    expect(root.dataset.marqueePlaying).toBe('false');
    expect(disconnect).toHaveBeenCalledOnce();
    expect(remove).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    expect(reduced.removeEventListener).toHaveBeenCalledWith('change', expect.any(Function));
  });
});

function demo(reduce = false, text = 'ABCDEFGHIJKL', voiceText = text) {
  document.body.innerHTML = `<div data-speed-demo><p data-type-text>${text}</p><div data-voice-demo><p data-voice-text>${voiceText}</p></div>
    <div class="typing-keyboard">${Array.from('QWERTYUIOPASDFGHJKLZXCVBNM ')
      .map((key) => `<span data-typing-key="${key}"></span>`)
      .join('')}</div></div>`;
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let intersect!: IntersectionObserverCallback;
  let onMotion!: () => void;
  const media = {
    matches: reduce,
    addEventListener: vi.fn((_name: string, callback: () => void) => {
      onMotion = callback;
    }),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal('matchMedia', () => media);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextId++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames.delete(id);
  });
  const disconnect = vi.fn();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {
        /* Test explicit advancement of visibility. */
      }
      disconnect = disconnect;
    },
  );
  const root = document.querySelector<HTMLElement>('[data-speed-demo]')!;
  const dispose = mountSpeedDemo(root);
  disposers.push(dispose);
  return {
    root,
    media,
    frames,
    disconnect,
    typed: root.querySelector<HTMLElement>('[data-type-text]')!,
    spoken: root.querySelector<HTMLElement>('[data-voice-text]')!,
    pressed: () =>
      [...root.querySelectorAll<HTMLElement>('[data-key-active]')].map(
        (key) => key.dataset.typingKey,
      ),
    visible(value: boolean) {
      intersect(
        [{ isIntersecting: value } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
    },
    advance(now: number) {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach((callback) => callback(now));
    },
    motion(value: boolean) {
      media.matches = value;
      onMotion();
    },
  };
}

describe('短演示的连续行为', () => {
  it.each(['zh-CN', 'en-US', 'zh-TW'] as const)(
    '两段不同长度的 %s 文案同起同止、各自完整呈现并同步重置',
    (locale) => {
      const typed = HOME_DEMO.typingText[locale];
      const spoken = HOME_DEMO.voiceText[locale];
      const d = demo(false, typed, spoken);
      d.visible(true);
      d.advance(0);
      d.advance(200);

      expect(d.typed.textContent).toBe('');
      expect(d.spoken.textContent).toBe('');
      d.advance(1700);

      expect(d.typed.textContent).toBe(
        Array.from(typed)
          .slice(0, Math.floor(Array.from(typed).length / 2))
          .join(''),
      );
      expect(d.spoken.textContent).toBe(
        Array.from(spoken)
          .slice(0, Math.floor(Array.from(spoken).length / 2))
          .join(''),
      );
      d.advance(3199);

      expect(d.typed.textContent).not.toBe(typed);
      expect(d.spoken.textContent).not.toBe(spoken);
      d.advance(3200);

      expect(d.typed.textContent).toBe(typed);
      expect(d.spoken.textContent).toBe(spoken);
      expect(d.pressed()).toEqual([]);
      d.advance(5199);
      expect(d.root.hasAttribute('data-fading')).toBe(false);

      expect(d.typed.textContent).toBe(typed);
      expect(d.spoken.textContent).toBe(spoken);
      d.advance(5200);
      expect(d.root.hasAttribute('data-fading')).toBe(true);
      d.advance(5440);
      expect(d.root.hasAttribute('data-fading')).toBe(false);

      expect(d.typed.textContent).toBe('');
      expect(d.spoken.textContent).toBe('');
      expect(d.frames.size).toBe(1);
      d.motion(true);

      expect(d.typed.textContent).toBe(typed);
      expect(d.spoken.textContent).toBe(spoken);
      expect(d.frames.size).toBe(0);
    },
  );

  it('没有动画卡顿造成的积累按键，离屏和隐藏后保留进度并松键', () => {
    const d = demo();
    d.visible(true);
    d.advance(0);
    d.advance(1000);

    expect(d.pressed()).toHaveLength(1);
    const before = d.typed.textContent;
    d.visible(false);

    expect(d.frames.size).toBe(0);
    expect(d.pressed()).toEqual([]);
    d.visible(true);
    d.advance(5000);

    expect(d.typed.textContent).toBe(before);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange'));

    expect(d.frames.size).toBe(0);
    expect(d.root.dataset.playing).toBe('false');
    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    d.advance(6000);
    d.advance(6100);
    disposers.pop()!();

    expect(d.frames.size).toBe(0);
    expect(d.disconnect).toHaveBeenCalledOnce();
    expect(d.media.removeEventListener).toHaveBeenCalledOnce();
  });

  it('Key presses follow typed characters and release before the next stroke', () => {
    const text = 'ABCDEFGHIJ';
    const d = demo(false, text);
    d.visible(true);
    d.advance(0);
    d.advance(499);

    expect(d.typed.textContent).toBe('');
    expect(d.pressed()).toEqual([]);
    d.advance(500);

    expect(d.typed.textContent).toBe('A');
    expect(d.pressed()).toHaveLength(1);
    expect(d.pressed()).toEqual(['A']);
    d.advance(660);

    expect(d.pressed()).toEqual([]);
    d.advance(800);

    expect(d.typed.textContent).toBe('AB');
    expect(d.pressed()).toEqual(['B']);
    d.advance(1100);

    expect(d.typed.textContent).toBe('ABC');
    expect(d.pressed()).toHaveLength(1);
    d.advance(3600);

    expect(d.typed.textContent).toBe(text);
    expect(d.pressed()).toEqual([]);
  });

  it('减弱动效直接展示结果，系统设置改变时不留在中间状态', () => {
    const d = demo(true, 'Hello');
    d.visible(true);

    expect(d.spoken.textContent).toBe('Hello');
    expect(d.frames.size).toBe(0);
    expect(d.typed.textContent).toBe('Hello');
    expect(d.pressed()).toEqual([]);
    d.motion(false);
    d.advance(0);
    d.advance(1000);
    d.motion(true);

    expect(d.spoken.textContent).toBe('Hello');
    expect(d.frames.size).toBe(0);
    expect(d.typed.textContent).toBe('Hello');
  });
});

it('图标流悬停减速，移出恢复，离屏或卸载取消尚未执行的帧', () => {
  const root = document.createElement('div');
  root.innerHTML = '<div class="app-marquee-track"><span>App</span></div>';
  const track = root.firstElementChild!;
  const rate = vi.fn();
  const animation = { playbackRate: 1, updatePlaybackRate: rate };
  Object.defineProperty(track, 'getAnimations', { value: () => [animation] });
  let visible!: (value: boolean) => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: IntersectionObserverCallback) {
        visible = (value) =>
          cb(
            [{ isIntersecting: value } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => new EventTarget());
  vi.spyOn(performance, 'now').mockReturnValue(0);
  let tick!: FrameRequestCallback;
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((fn: FrameRequestCallback) => {
      tick = fn;
      return 1;
    }),
  );
  const pointer = (type: string, pointerType = 'mouse') =>
    root.dispatchEvent(Object.assign(new Event(type), { pointerType }));
  const dispose = mountAppMarquee(root);
  expect(track.childElementCount).toBe(2);
  pointer('pointerenter');
  visible(true);
  expect(rate).toHaveBeenLastCalledWith(0.23);
  pointer('pointerleave', 'touch');
  expect(requestAnimationFrame).not.toHaveBeenCalled();
  pointer('pointerenter');
  tick(250);
  expect(rate).toHaveBeenLastCalledWith(0.615);
  tick(500);
  expect(rate.mock.lastCall?.[0]).toBeCloseTo(0.23);
  animation.playbackRate = 0.23;
  pointer('pointerleave');
  tick(500);
  expect(rate).toHaveBeenLastCalledWith(1);
  pointer('pointerenter');
  pointer('pointerleave');
  expect(cancel).toHaveBeenCalledTimes(1);
  visible(false);
  expect(cancel).toHaveBeenCalledTimes(2);
  visible(true);
  pointer('pointerenter');
  dispose();
  expect(cancel).toHaveBeenCalledTimes(3);
  expect(track.childElementCount).toBe(1);
});
