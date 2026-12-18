// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountAppMarquee } from '../../src/lib/home-demo';

afterEach(() => {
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
