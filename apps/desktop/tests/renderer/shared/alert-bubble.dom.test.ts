// @vitest-environment jsdom

import { ALERT_IDS, type FloatingBarAlert } from '../../../src/shared/alerts.js';
import userEvent from '@testing-library/user-event';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AlertBubble } from '../../../src/renderer/shared/alert-bubble.js';
import { __resetDocumentLocalizationForTests } from '../../../src/renderer/shared/i18n.js';
import type { DesktopBridge } from '../../../src/shared/ipc-contract.js';
import { defaultSettingsView } from '../../../src/renderer/shared/settings-view.js';

describe('独立通知窗的键盘与读屏上下文', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
    const settings = defaultSettingsView('darwin', 'en-US');
    const bridge = {
      app: { getPlatform: () => 'darwin' },
      settings: {
        get: () => Promise.resolve(settings),
        onChanged: () => () => undefined,
      },
      alerts: {
        hold: vi.fn(async () => {}),
        runAction: () => Promise.resolve(),
        dismiss: () => Promise.resolve(),
      },
    } as unknown as DesktopBridge;
    Object.defineProperty(window, 'pressay', {
      configurable: true,
      value: bridge,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    Reflect.deleteProperty(window, 'pressay');
    __resetDocumentLocalizationForTests();
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = false;
  });

  it('renders one localized learning action without a close button and pauses on focus', async () => {
    const user = userEvent.setup();
    const run = vi.spyOn(window.pressay.alerts, 'runAction');
    await act(async () => {
      root.render(
        createElement(AlertBubble, {
          alert: {
            id: ALERT_IDS.learning,
            instanceId: 'learning-1',
            title: { key: 'alert.learn_one', values: { word: 'Pressay' } },
            actions: [{ labelKey: 'action.learn_undo', action: 'undo-learning' }],
          },
        }),
      );
    });
    expect(host.textContent).toContain('“Pressay” added to dictionary');
    expect(host.querySelectorAll('button')).toHaveLength(1);
    const button = host.querySelector('button')!;
    expect(button.textContent).toBe('Undo');
    await act(async () => button.focus());
    expect(window.pressay.alerts.hold).toHaveBeenCalledWith('learning-1', true);
    await act(async () => user.keyboard('{Enter}'));
    expect(run).toHaveBeenCalledWith('undo-learning', ALERT_IDS.learning, 'learning-1');
  });

  it('fallback 为独立中性非模态通知，只显示等待文案且不抢焦点', async () => {
    const target = document.createElement('input');
    document.body.append(target);
    target.focus();
    await act(async () => {
      root.render(
        createElement(AlertBubble, {
          alert: {
            instanceId: 'fallback-instance',
            id: ALERT_IDS.speechFallback,
            title: { key: 'alert.speech_fallback_title' },
            actions: [],
          },
        }),
      );
    });
    const dialog = host.querySelector('[role="dialog"]');

    expect(dialog?.getAttribute('aria-modal')).toBe('false');
    expect(dialog?.getAttribute('data-alert-level')).toBe('neutral');
    expect(dialog?.textContent).toContain('Taking longer than usual…');
    expect(dialog?.getAttribute('aria-describedby')).toBeNull();
    expect(document.activeElement).toBe(target);
    expect(host.querySelector('[data-testid="surface-alert-close"]')).not.toBeNull();
    target.remove();
  });

  it('额度备用在真实气泡中显示标题、说明和升级入口', async () => {
    const runAction = vi.spyOn(window.pressay.alerts, 'runAction');
    await act(async () => {
      root.render(
        createElement(AlertBubble, {
          alert: {
            instanceId: 'quota-instance',
            id: ALERT_IDS.speechFallback,
            title: { key: 'alert.quota_backup_title' },
            description: { key: 'alert.speech_fallback_title' },
            actions: [{ labelKey: 'quota.upgrade_pro', action: 'open-pro-pricing' }],
          },
        }),
      );
    });
    const dialog = host.querySelector('[role="dialog"]');

    expect(dialog?.textContent).toContain('Free quota used up');
    expect(dialog?.textContent).toContain('Taking longer than usual…');
    const button = host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]')!;

    expect(button.textContent?.trim()).toBe('Upgrade to Pro');

    await act(async () => {
      await userEvent.click(button);
    });

    expect(runAction).toHaveBeenCalledOnce();
  });

  it('指令模式结果通知：顶栏标记与关闭、中间正文、底部只有一枚「复制」，没有标题与说明文案', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'alert-instance-result',
      id: ALERT_IDS.injectFallback,
      title: { key: 'alert.command_mode_result_label' },
      body: '敏捷的棕色狐狸跳过了那只懒狗。',
      presentation: 'result',
      actions: [{ labelKey: 'action.copy', action: 'copy-again' }],
    };

    await act(async () => {
      root.render(createElement(AlertBubble, { alert }));
    });

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');

    expect(dialog?.getAttribute('data-presentation')).toBe('result');
    // Entry and exit are driven by the window root node, and the bubble only exposes data-motion; no animation is performed by default.
    expect(dialog?.classList.contains('cmp-notice')).toBe(true);
    expect(dialog?.getAttribute('data-motion')).toBe('still');
    // Title is used only for screen reading and does not occupy a line on the interface.
    const titleId = dialog?.getAttribute('aria-labelledby');

    expect(document.getElementById(titleId!)?.classList.contains('sr-only')).toBe(true);
    expect(dialog?.getAttribute('aria-describedby')).toBeNull();
    expect(
      host.querySelector(
        '[data-testid="surface-alert-mark"] [data-brand="wordmark"][aria-label="Pressay"]',
      ),
    ).not.toBeNull();
    expect(host.querySelector('[data-testid="surface-alert-close"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="surface-alert-body"]')?.textContent).toBe(
      '敏捷的棕色狐狸跳过了那只懒狗。',
    );
    const buttons = [...host.querySelectorAll('button')].filter(
      (button) => button.dataset['testid'] !== 'surface-alert-close',
    );
    // The interface language in the test environment is English: There is only this one action at the bottom.
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Copy']);

    // "Copy" button completion: The "Copied" checkbox is ticked and cannot be clicked again; the rest of the interface remains unchanged.
    await act(async () => {
      root.render(createElement(AlertBubble, { alert: { ...alert, copied: true } }));
    });
    const primary = host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]');

    expect(primary?.disabled).toBe(true);
    // Only one checkmark remains after the dot: The text is still in place but invisible. For screen readers, aria-label indicates "Already copied".
    expect(primary?.getAttribute('aria-label')).toBe('Copied');
    expect(primary?.querySelector('[data-active="true"] svg')).not.toBeNull();
    expect(primary?.querySelector('[data-active="false"]')?.textContent?.trim()).toBe('Copy');
    // Cross-transition direction by role: text fades out upwards, check fades in from below, both still overlay in the same grid (overlay.css).
    expect(primary?.querySelector('[data-role="label"]')?.getAttribute('data-active')).toBe(
      'false',
    );
    expect(primary?.querySelector('[data-role="label"]')?.getAttribute('aria-hidden')).toBe('true');
    expect(primary?.querySelector('[data-role="check"]')?.getAttribute('data-active')).toBe('true');
    expect(host.querySelector('[data-testid="surface-alert-body"]')?.textContent).toBe(
      '敏捷的棕色狐狸跳过了那只懒狗。',
    );
  });

  it('交付失败提示点「重新复制」后同样只翻按钮：打勾、不可再点，右上角关闭仍在', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'alert-instance-copied',
      id: ALERT_IDS.injectFallback,
      title: { key: 'alert.delivery_copied_title' },
      actions: [{ labelKey: 'action.copy_again', action: 'copy-again' }],
    };

    await act(async () => {
      root.render(createElement(AlertBubble, { alert }));
    });
    const before = host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]');

    expect(before?.disabled).toBe(false);
    expect(before?.querySelector('[data-role="label"]')?.getAttribute('data-active')).toBe('true');

    await act(async () => {
      root.render(createElement(AlertBubble, { alert: { ...alert, copied: true } }));
    });
    const primary = host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]');

    expect(primary?.disabled).toBe(true);
    expect(primary?.getAttribute('aria-label')).toBe('Copied');
    expect(primary?.querySelector('[data-role="check"]')?.getAttribute('data-active')).toBe('true');
    expect(primary?.querySelector('[data-role="label"]')?.getAttribute('data-active')).toBe(
      'false',
    );
    expect(
      host.querySelector('[data-testid="surface-alert-close"]')?.getAttribute('aria-label'),
    ).toBe('Dismiss notification');
  });

  it('空闲提示的快捷键按当时的界面语言落字：英文界面写 Right Alt', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'alert-instance-idle',
      id: ALERT_IDS.idleTip,
      title: {
        key: 'alert.idle_shortcut',
        values: { shortcut: { kind: 'shortcut', keys: ['RightAlt'] } },
      },
      description: { key: 'alert.idle_tip_body' },
      actions: [],
    };

    await act(async () => {
      root.render(createElement(AlertBubble, { alert }));
    });

    const titleId = host
      .querySelector<HTMLElement>('[role="dialog"]')
      ?.getAttribute('aria-labelledby');
    const title = document.getElementById(titleId!)?.textContent ?? '';

    expect(title).toContain('Right Alt');
    expect(title).not.toMatch(/\p{Script=Han}/u);
  });

  it('不主动夺焦点，系统导航进入时的自然顺序先是 dialog 上下文、再是动作', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'alert-instance-1',
      id: ALERT_IDS.accessibilityRequired,
      title: { key: 'alert.accessibility_title' },
      description: { key: 'alert.accessibility_body' },
      actions: [
        {
          labelKey: 'action.open_system_settings',
          action: 'open-accessibility-settings',
        },
      ],
    };

    await act(async () => {
      root.render(createElement(AlertBubble, { alert }));
    });

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');

    expect(dialog).not.toBeNull();
    expect(dialog?.getAttribute('aria-modal')).toBe('false');
    expect(dialog?.tabIndex).toBe(0);

    const titleId = dialog?.getAttribute('aria-labelledby');
    const descriptionId = dialog?.getAttribute('aria-describedby');

    expect(titleId).toBeTruthy();
    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent?.trim()).not.toBe('');
    expect(document.getElementById(descriptionId!)?.textContent?.trim()).not.toBe('');

    // Notifications are presented by showInactive(), and mount must not take over the user's current input; real tab navigation is required
    // First enter the dialog with the full name, then proceed to each named action in sequence.
    expect(document.activeElement).not.toBe(dialog);
    const user = userEvent.setup();
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('button:not([disabled])')];

    expect(buttons.length).toBe(2);

    await act(async () => {
      await user.tab();
    });

    expect(document.activeElement).toBe(dialog);
    for (const button of buttons) {
      expect(button.getAttribute('aria-label') || button.textContent?.trim()).toBeTruthy();
      await act(async () => {
        await user.tab();
      });
      expect(document.activeElement).toBe(button);
    }
  });
  it('复制失败在原结果内可见并保留重试，Esc 仅关闭当前实例，不夺取焦点', async () => {
    const runAction = vi.fn().mockResolvedValue(undefined);
    const dismiss = vi.fn().mockResolvedValue(undefined);
    window.pressay.alerts.runAction = runAction;
    window.pressay.alerts.dismiss = dismiss;
    const alert: FloatingBarAlert = {
      instanceId: 'failed-copy-instance',
      id: ALERT_IDS.injectFallback,
      title: { key: 'alert.command_mode_result_label' },
      presentation: 'result',
      body: '保留的成果',
      copyFailed: true,
      actions: [{ labelKey: 'action.copy', action: 'copy-again' }],
    };
    await act(async () => {
      root.render(createElement(AlertBubble, { alert }));
    });

    expect(host.querySelector('[role="status"]')?.textContent).toContain(
      'Couldn’t copy. Try again.',
    );
    expect(host.querySelector('.cmp-notice-copy-hint')).toBeNull();
    expect(host.querySelector('[data-testid="surface-alert-body"]')?.textContent).toBe(
      '保留的成果',
    );
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]')!;

    expect(document.activeElement).not.toBe(dialog);
    const user = userEvent.setup();
    await act(async () => {
      await user.click(
        host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]')!,
      );
    });

    expect(runAction).toHaveBeenCalledWith('copy-again', alert.id, alert.instanceId);

    await act(async () => {
      await user.keyboard('{Escape}');
    });

    expect(dismiss).toHaveBeenCalledExactlyOnceWith(alert.id, alert.instanceId);
  });

  it('动作失败在原通知中可见，删除与重试按钮不被禁用，也不伪装成复制失败', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'delete-failed',
      id: ALERT_IDS.keptInHistory,
      title: { key: 'alert.kept_in_history_title' },
      actionError: { key: 'alert.delete_failed' },
      actions: [{ labelKey: 'action.delete_this', action: 'delete-run' }],
    };
    await act(async () => root.render(createElement(AlertBubble, { alert })));

    expect(host.querySelector('[data-testid="surface-alert-action-error"]')?.textContent).toBe(
      'Couldn’t delete this record. Try again.',
    );
    expect(host.querySelector('[data-testid="surface-alert-copy-error"]')).toBeNull();
    expect(
      host.querySelector<HTMLButtonElement>('[data-testid="surface-alert-primary"]')?.disabled,
    ).toBe(false);
    expect(host.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('结果卡的真实截断说明可见且进入读屏说明，正文和复制仍完整保留', async () => {
    const alert: FloatingBarAlert = {
      instanceId: 'command-truncated',
      id: ALERT_IDS.injectFallback,
      title: { key: 'alert.command_mode_result_label' },
      presentation: 'result',
      body: '实际结果',
      description: { key: 'alert.command_truncated_body' },
      actions: [{ labelKey: 'action.copy', action: 'copy-again' }],
    };
    await act(async () => root.render(createElement(AlertBubble, { alert })));
    const id = host.querySelector('[role="dialog"]')?.getAttribute('aria-describedby');

    expect(id).toBeTruthy();
    expect(document.getElementById(id!)?.textContent).toContain('recording was interrupted');
    expect(host.querySelector('[data-testid="surface-alert-body"]')?.textContent).toBe('实际结果');
  });
});
