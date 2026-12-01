// @vitest-environment jsdom

import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { Capsule } from '../../../src/renderer/shared/capsule.js';
import { useCapsulePresentation } from '../../../src/renderer/capsule/presentation.js';
import {
  PILL_COMPLETE_EXIT_DELAY_MS,
  PILL_COMPLETE_MS,
  PILL_COMPLETE_TOTAL_MS,
} from '../../../src/renderer/shared/refining-progress.js';
import { TranscribePill } from '../../../src/renderer/shared/transcribe-pill.js';

describe('整理进度胶囊完成拍', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false;
  });

  it('formatted 完成态沿用同一颗胶囊并把进度补满', () => {
    act(() => {
      root.render(
        createElement(TranscribePill, {
          mode: 'complete',
          surface: 'inline',
          level: 0,
          capturing: false,
          refiningLabel: '整理中',
          completeLabel: '已完成',
          testId: 'pill',
          waveTestId: 'wave',
          progressTestId: 'progress',
          statusTestId: 'status',
        }),
      );
    });

    const pill = container.querySelector('[data-testid="pill"]') as HTMLElement;

    expect(pill.getAttribute('data-presentation')).toBe('complete');
    expect(pill.style.getPropertyValue('--cmp-pill-exit-delay')).toBe('320ms');
    expect(
      (container.querySelector('[data-testid="progress"]') as HTMLElement).style.transform,
    ).toBe('scaleX(1)');
    expect(container.querySelector('[data-testid="wave"]')).toBeNull();
  });

  it('补满、延迟退场与卸载节奏严格等于 240/320/560ms', () => {
    expect(PILL_COMPLETE_MS).toBe(240);
    expect(PILL_COMPLETE_EXIT_DELAY_MS).toBe(320);
    expect(PILL_COMPLETE_TOTAL_MS).toBe(560);
  });

  it('整理期麦克风已释放，胶囊仍留到终态：T_speak 是本 run 的锁存事实，不是麦克风此刻开没开', () => {
    function Host({
      phase,
      capturing,
    }: {
      phase: 'preparing' | 'sustained' | 'refining' | 'idle';
      capturing: boolean;
    }): ReactNode {
      const presentation = useCapsulePresentation(phase, capturing);
      return createElement('div', {
        'data-testid': 'presentation',
        'data-presentation': presentation,
      });
    }
    const presentation = (): string | null | undefined =>
      container.querySelector('[data-testid="presentation"]')?.getAttribute('data-presentation');

    act(() => {
      root.render(createElement(Host, { phase: 'preparing', capturing: false }));
    });

    expect(presentation()).toBe('idle');
    act(() => {
      root.render(createElement(Host, { phase: 'sustained', capturing: true }));
    });

    expect(presentation()).toBe('recording');
    // Stop: Microphone release, capturing has returned to false, the organized capsule must still be present.
    act(() => {
      root.render(createElement(Host, { phase: 'refining', capturing: false }));
    });

    expect(presentation()).toBe('refining');
    // Return to standby and latch reset: The next run will not be displayed until T_speak is proven.
    act(() => {
      root.render(createElement(Host, { phase: 'idle', capturing: false }));
    });
    act(() => {
      root.render(createElement(Host, { phase: 'refining', capturing: false }));
    });

    expect(presentation()).toBe('idle');
  });

  it('整理终态保留同一颗胶囊 560ms，完成退场后才卸载', () => {
    function Host({ phase }: { phase: 'refining' | 'succeeded' }): ReactNode {
      const presentation = useCapsulePresentation(phase, true);
      return createElement(Capsule, {
        presentation,
        listeningLabel: '正在听',
        refiningLabel: '整理中',
        completeLabel: '已完成',
        level: 0,
        capturing: false,
        durationNotice: null,
        durationWarningLabel: '剩余一分钟',
        durationUrgentLabel: (seconds: number) => `${String(seconds)} 秒`,
        abortLabel: '中止',
        finishLabel: '结束录音',
        onStopRecording: () => undefined,
        onAbort: () => undefined,
      });
    }
    const control = (): string | null | undefined =>
      container
        .querySelector('[data-testid="capsule-transcribe-control"]')
        ?.getAttribute('data-presentation');

    act(() => {
      root.render(createElement(Host, { phase: 'refining' }));
    });

    expect(control()).toBe('refining');
    act(() => {
      root.render(createElement(Host, { phase: 'succeeded' }));
    });

    expect(control()).toBe('complete');

    act(() => vi.advanceTimersByTime(PILL_COMPLETE_TOTAL_MS - 1));

    expect(control()).toBe('complete');
    act(() => vi.advanceTimersByTime(1));
    // Complete filming and uninstall immediately: Stand by without capsules.
    expect(container.querySelector('[data-testid="capsule-transcribe-control"]')).toBeNull();
    expect(container.querySelector('[data-testid="capsule-refining-progress"]')).toBeNull();
  });

  it('整理中取消直接退场，不演成功完成拍', () => {
    function Host({ phase }: { phase: 'refining' | 'idle' }): ReactNode {
      const presentation = useCapsulePresentation(phase, true);
      return createElement('div', {
        'data-testid': 'presentation',
        'data-presentation': presentation,
      });
    }
    act(() => root.render(createElement(Host, { phase: 'refining' })));
    act(() => root.render(createElement(Host, { phase: 'idle' })));

    expect(
      container.querySelector('[data-testid="presentation"]')?.getAttribute('data-presentation'),
    ).toBe('idle');
  });

  const baseProps = {
    listeningLabel: '正在听',
    refiningLabel: '整理中',
    completeLabel: '已完成',
    level: 0,
    durationNotice: null,
    durationWarningLabel: '剩余一分钟',
    durationUrgentLabel: (seconds: number) => `${String(seconds)} 秒`,
    abortLabel: '中止，不写出这一段',
    finishLabel: '结束录音',
  };

  it('录音态两钮是两个既有出口的鼠标别名：右钮只停止，左钮只中止，互不冒泡', () => {
    const calls: string[] = [];
    act(() => {
      root.render(
        createElement(Capsule, {
          ...baseProps,
          presentation: 'recording',
          capturing: true,
          onStopRecording: () => calls.push('stop'),
          onAbort: () => calls.push('abort'),
        }),
      );
    });
    const abort = container.querySelector<HTMLButtonElement>('[data-testid="capsule-abort"]')!;
    const finish = container.querySelector<HTMLButtonElement>('[data-testid="capsule-finish"]')!;

    expect(abort.getAttribute('data-edge')).toBe('leading');
    expect(finish.getAttribute('data-edge')).toBe('trailing');
    expect(abort.getAttribute('aria-label')).toBe('中止，不写出这一段');
    expect(finish.getAttribute('aria-label')).toBe('结束录音');
    expect(abort.disabled).toBe(false);
    expect(finish.disabled).toBe(false);
    // Tab chain not accessible: The capsule window cannot capture focus.
    expect(abort.tabIndex).toBe(-1);
    expect(finish.tabIndex).toBe(-1);
    // Confirmation is not emphasized in blue.
    expect(finish.getAttribute('data-pressed')).toBe('false');

    act(() => abort.click());

    expect(calls).toEqual(['abort']);
    act(() => finish.click());

    expect(calls).toEqual(['abort', 'stop']);
    // Confirm the action: Press the right button to latch the emphasized blue color, until the end button fades out to complete the process.
    expect(finish.getAttribute('data-pressed')).toBe('true');

    // The waveform segment is still in a state where clicking, double-clicking, or using the keyboard does not trigger any action.
    const capsule = container.querySelector<HTMLElement>('[data-testid="capsule"]')!;
    act(() => {
      capsule.click();
      capsule.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      for (const key of ['Enter', ' '])
        capsule.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
    });

    expect(calls).toEqual(['abort', 'stop']);
    expect(capsule.getAttribute('role')).toBe('status');
    expect(capsule.tabIndex).toBe(-1);
    expect(capsule.getAttribute('aria-label')).toBe('正在听');
  });

  it('整理态可中止、完成态撤下两钮；保持占位且强调蓝已复位', () => {
    const calls: string[] = [];
    for (const presentation of ['refining', 'complete'] as const) {
      act(() => {
        root.render(
          createElement(Capsule, {
            ...baseProps,
            presentation,
            capturing: false,
            onStopRecording: () => calls.push('stop'),
            onAbort: () => calls.push('abort'),
          }),
        );
      });
      for (const id of ['capsule-abort', 'capsule-finish']) {
        const button = container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!;
        expect(button).not.toBeNull();
        const active = id === 'capsule-abort' && presentation === 'refining';
        expect(button.getAttribute('data-active')).toBe(String(active));
        expect(button.getAttribute('aria-hidden')).toBe(String(!active));
        expect(button.disabled).toBe(!active);
        expect(button.getAttribute('data-pressed')).toBe('false');
        act(() => button.click());
      }
      expect(calls).toEqual(['abort']);
    }
  });

  it('胶囊不表达动作：改写与口述的胶囊完全相同，没有任何标签', () => {
    act(() => {
      root.render(
        createElement(Capsule, {
          ...baseProps,
          presentation: 'recording',
          listeningLabel: '正在听你对选中文字的指令',
          capturing: true,
          onStopRecording: () => undefined,
          onAbort: () => undefined,
        }),
      );
    });

    expect(container.querySelector('[data-testid="capsule-action-label"]')).toBeNull();
    expect(container.querySelector('[data-testid="capsule"]')?.getAttribute('aria-label')).toBe(
      '正在听你对选中文字的指令',
    );
  });

  it('波形段没有操作焦点，保留可读的状态标签', () => {
    act(() => {
      root.render(
        createElement(Capsule, {
          ...baseProps,
          presentation: 'recording',
          capturing: true,
          onStopRecording: () => undefined,
          onAbort: () => undefined,
        }),
      );
    });

    const capsule = container.querySelector<HTMLElement>('[data-testid="capsule"]')!;

    expect(capsule.getAttribute('role')).toBe('status');
    expect(capsule.tabIndex).toBe(-1);
    act(() => capsule.focus());

    expect(document.activeElement).not.toBe(capsule);
    expect(capsule.getAttribute('aria-label')).toBe('正在听');
  });
});
