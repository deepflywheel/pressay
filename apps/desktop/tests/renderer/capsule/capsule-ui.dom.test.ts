// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Capsule } from '../../../src/renderer/shared/capsule.js';
import { Waveform } from '../../../src/renderer/shared/waveform.js';
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const props = {
  presentation: 'recording' as const,
  listeningLabel: '正在听',
  refiningLabel: '整理中',
  completeLabel: '已完成',
  level: 0,
  capturing: true,
  durationNotice: null,
  durationWarningLabel: '剩 1 分钟',
  durationUrgentLabel: (s: number) => `剩 ${s} 秒`,
  abortLabel: '中止',
  finishLabel: '结束录音',
  onAbort: vi.fn(),
  onStopRecording: vi.fn(),
};
it('整理保留同一个取消按钮，隐藏结束按钮，完成时撤下取消入口', async () => {
  const abort = vi.fn();
  await act(async () => root.render(createElement(Capsule, { ...props, onAbort: abort })));
  const button = host.querySelector<HTMLButtonElement>('[data-edge="leading"]')!;
  await act(async () =>
    root.render(createElement(Capsule, { ...props, presentation: 'refining', onAbort: abort })),
  );

  expect(host.querySelector('[data-edge="leading"]')).toBe(button);
  expect(button.disabled).toBe(false);
  expect(host.querySelector<HTMLButtonElement>('[data-edge="trailing"]')!.disabled).toBe(true);

  await act(async () => button.click());

  expect(abort).toHaveBeenCalledTimes(1);

  await act(async () =>
    root.render(createElement(Capsule, { ...props, presentation: 'complete' })),
  );

  expect(button.disabled).toBe(true);
});
it('最后一分钟倒数替换波形，保留无障碍说明，不增加内容槽', async () => {
  await act(async () =>
    root.render(
      createElement(Capsule, {
        ...props,
        durationNotice: { kind: 'warning', remainingSeconds: 60 },
      }),
    ),
  );

  expect(host.querySelector('.cmp-transcribe-duration')?.textContent).toBe('1:00');
  expect(host.querySelector('.cmp-transcribe-duration')?.getAttribute('aria-label')).toBe(
    '剩 60 秒',
  );
  expect(host.querySelector('[data-testid="capsule-waveform"]')).toBeNull();
  expect(host.querySelector('.cmp-pill-slot-item .cmp-transcribe-duration')).not.toBeNull();

  await act(async () =>
    root.render(
      createElement(Capsule, {
        ...props,
        durationNotice: { kind: 'warning', remainingSeconds: 59 },
      }),
    ),
  );

  expect(host.querySelector('.cmp-transcribe-duration')?.textContent).toBe('0:59');

  await act(async () =>
    root.render(
      createElement(Capsule, { ...props, durationNotice: { kind: 'urgent', remainingSeconds: 9 } }),
    ),
  );

  expect(host.querySelector('.cmp-transcribe-duration')?.textContent).toBe('0:09');
});
it('减弱动效下无自主起伏，音量每 200ms 更新且偏好可动态切换', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.2);
  const preference = { matches: true } as MediaQueryList;
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => preference),
  );
  let frame: FrameRequestCallback = () => undefined;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  let now = 0;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const heights = () => [...host.querySelectorAll('span')].map((e) => e.style.height);
  await act(async () => root.render(createElement(Waveform, { level: 0.5 })));
  const first = heights();
  now = 200;
  frame(now);

  expect(heights()).toEqual(first);
  await act(async () => root.render(createElement(Waveform, { level: 0 })));
  now = 250;
  frame(now);

  expect(heights()).toEqual(first);
  now = 400;
  frame(now);

  expect(heights().every((h) => h === '2px')).toBe(true);
  Object.defineProperty(preference, 'matches', { value: false });
  await act(async () => root.render(createElement(Waveform, { level: 0.5 })));
  now = 416;
  frame(now);
  const normal = heights();
  now = 650;
  frame(now);

  expect(heights()).not.toEqual(normal);
});

it('整体声音驱动十根音柱，中间先起、两侧稍晚，停采后衰减归点', async () => {
  vi.spyOn(Math, 'random').mockReturnValue(0.2);
  let now = 0;
  let frame: FrameRequestCallback = () => undefined;
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frame = cb;
    return 1;
  });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  await act(async () => root.render(createElement(Capsule, { ...props, level: 0.7 })));
  const heights = () =>
    [...host.querySelectorAll<HTMLElement>('[data-testid="capsule-waveform"] span')].map((e) =>
      parseFloat(e.style.height),
    );

  expect(heights()).toHaveLength(10);
  now = 100;
  frame(now);

  expect(heights()[4]).toBeGreaterThan(2);
  expect(heights()[0]).toBe(2);
  now = 250;
  frame(now);

  expect(heights().every((h) => h > 2)).toBe(true);
  await act(async () =>
    root.render(createElement(Capsule, { ...props, capturing: false, level: 0.7 })),
  );
  now = 3000;
  frame(now);

  expect(heights().every((h) => h === 2)).toBe(true);
});
it('减弱动效保持十根对称、大小有层级，静音圆点不闪亮度', async () => {
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: true })),
  );
  const peaks: number[] = [];
  for (const level of [0, 0.03, 0.1, 0.3, 0.7]) {
    await act(async () => root.render(createElement(Waveform, { key: level, level })));
    const bars = [...host.querySelectorAll('span')];
    const heights = bars.map((e) => parseFloat(e.style.height));
    expect(heights).toHaveLength(10);
    expect(heights[0]).toBe(heights[9]);
    expect(heights[1]).toBe(heights[8]);
    expect(bars.every((e) => e.style.opacity === '1')).toBe(true);
    peaks.push(heights[4]!);
  }

  expect(peaks[0]).toBe(2);
  expect(peaks[1]).toBe(2);
  expect(peaks[2]).toBeGreaterThan(2);
  expect(peaks[3]).toBeGreaterThan(peaks[2]!);
  expect(peaks[4]).toBeGreaterThan(peaks[3]!);
  expect(peaks[4]).toBeLessThanOrEqual(18);
});

it.each([
  ['zh-CN', '整理中', '已完成'],
  ['zh-TW', '整理中', '已完成'],
  ['en-US', 'Refining', 'Done'],
])('完成拍显示完成状态并保留整理占位：%s', async (locale, refiningLabel, completeLabel) => {
  const { DESKTOP_CATALOGS } = await import('../../../src/shared/i18n.js');
  const catalog = DESKTOP_CATALOGS[locale as keyof typeof DESKTOP_CATALOGS];

  expect(catalog['capsule.complete']).toBe(completeLabel);
  const localized = { ...props, refiningLabel, completeLabel, capturing: false };
  await act(async () =>
    root.render(createElement(Capsule, { ...localized, presentation: 'refining' })),
  );
  const status = () => host.querySelector<HTMLElement>('[data-testid="capsule-refining"]')!;

  expect(status().textContent).toBe(refiningLabel);
  const reserved = status().previousElementSibling!;

  expect(reserved.textContent).toBe(refiningLabel);
  expect(reserved.getAttribute('aria-hidden')).toBe('true');

  await act(async () =>
    root.render(createElement(Capsule, { ...localized, presentation: 'complete' })),
  );

  expect(status().textContent).toBe(completeLabel);
  expect(status().getAttribute('aria-label')).toBe(completeLabel);
  expect(host.querySelector('[data-testid="capsule"]')?.getAttribute('aria-label')).toBe(
    completeLabel,
  );
  expect(status().previousElementSibling).toBe(reserved);
  expect(host.querySelector<HTMLButtonElement>('[data-testid="capsule-abort"]')!.disabled).toBe(
    true,
  );
  expect(
    host
      .querySelector<HTMLElement>('[data-testid="capsule-transcribe-control"]')!
      .style.getPropertyValue('--cmp-pill-exit-delay'),
  ).toBe('320ms');
});

it.each([
  { scenario: '系统使用普通动效', reduced: false },
  { scenario: '系统启用减弱动效', reduced: true },
])('$scenario时，确认不延迟停止，蓝色覆盖完全淡出后再复位', async ({ reduced }) => {
  vi.useFakeTimers();
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: reduced })),
  );
  const stop = vi.fn();
  const render = async (presentation: 'recording' | 'refining' | 'complete' | 'idle') => {
    await act(async () =>
      root.render(createElement(Capsule, { ...props, presentation, onStopRecording: stop })),
    );
  };
  await render('recording');
  const finish = host.querySelector<HTMLButtonElement>('[data-testid="capsule-finish"]')!;
  await act(async () => finish.click());

  expect(stop).toHaveBeenCalledTimes(1);
  expect(finish.dataset.pressed).toBe('true');

  await render('refining');

  expect(finish.disabled).toBe(true);
  expect(finish.dataset.pressed).toBe('true');
  await act(async () => vi.advanceTimersByTime(100));
  await render('complete');
  await act(async () => vi.advanceTimersByTime(49));

  expect(finish.dataset.pressed).toBe('true');

  await act(async () => vi.advanceTimersByTime(1));

  expect(finish.dataset.pressed).toBe('false');
});

it('新的录音不继承旧确认色，旧淡出计时不清空新确认', async () => {
  vi.useFakeTimers();
  const render = async (presentation: 'recording' | 'refining' | 'idle') => {
    await act(async () => root.render(createElement(Capsule, { ...props, presentation })));
  };
  const finish = () => host.querySelector<HTMLButtonElement>('[data-testid="capsule-finish"]')!;
  await render('recording');
  await act(async () => finish().click());
  await render('refining');
  await act(async () => vi.advanceTimersByTime(50));
  await render('recording');

  expect(finish().dataset.pressed).toBe('false');
  await act(async () => finish().click());
  await render('refining');
  await act(async () => vi.advanceTimersByTime(100));

  expect(finish().dataset.pressed).toBe('true');
  await render('idle');
  await render('recording');

  expect(finish().dataset.pressed).toBe('false');
});

it('结束按钮只过渡透明度与显隐，前景和背景直接切色', async () => {
  const style = document.createElement('style');
  style.textContent = readFileSync('src/renderer/shared/overlay.css', 'utf8');
  document.head.append(style);
  try {
    await act(async () => root.render(createElement(Capsule, props)));
    const button = host.querySelector<HTMLButtonElement>('[data-testid="capsule-finish"]')!;

    expect(getComputedStyle(button).transitionProperty).toBe('opacity, visibility');

    await act(async () =>
      root.render(createElement(Capsule, { ...props, presentation: 'refining' })),
    );

    expect(getComputedStyle(button).transitionProperty).toBe('opacity, visibility');
    expect(getComputedStyle(button).transitionDelay).toBe('0s, var(--motion-fade)');
  } finally {
    style.remove();
  }
});
