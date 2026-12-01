import { describe, expect, it } from 'vitest';

import { deliveryBlockReason, parseFocusObservation } from '../../src/main/voice/focus-target.js';

const externalTarget = {
  appName: 'Notes',
  appBundleId: 'com.example.notes',
  appPid: 123,
  windowId: 'window-1',
  focusTargetId: 'target-1',
  editable: true,
  secure: false,
};

describe('交付目标元数据', () => {
  it('把外部可编辑控件收敛为本机目标快照', () => {
    const observation = parseFocusObservation(externalTarget, 999, 1_000);

    expect(observation.reason).toBe('valid');
    expect(observation.target).toMatchObject({
      id: 'target-1',
      appBundleId: 'com.example.notes',
      appName: 'Notes',
      appPid: 123,
      windowId: 'window-1',
      observedAt: 1_000,
    });
  });

  it('观察结果只含元数据——任何控件文本值都不得出现在这一层', () => {
    const observation = parseFocusObservation(
      {
        ...externalTarget,
        // If the helper is rolled back from the content field, these layers must also discard them.
        textBeforeCursor: '不该被读到的正文',
        selectedText: '不该被读到的选区',
        windowTitle: '不该被读到的标题',
      },
      999,
    );
    const serialized = JSON.stringify(observation);

    expect(serialized).not.toContain('不该被读到');
  });

  it('Pressay 自身窗口、安全输入框和非编辑控件不能成为目标', () => {
    expect(
      parseFocusObservation({ ...externalTarget, appBundleId: 'ai.pressay.desktop' }, 999).reason,
    ).toBe('pressay');
    expect(
      parseFocusObservation({ ...externalTarget, appBundleId: 'ai.pressay.desktop.dev' }, 999)
        .reason,
    ).toBe('pressay');
    expect(
      deliveryBlockReason({ ...externalTarget, appBundleId: 'ai.pressay.desktop.e2e' }, 999),
    ).toBe('pressay');
    expect(parseFocusObservation({ ...externalTarget, secure: true }, 999).reason).toBe('secure');
    expect(parseFocusObservation({ ...externalTarget, editable: false }, 999).reason).toBe(
      'not-editable',
    );
  });

  it('只有明确危险证据阻断交付，AX 信息不完整和非编辑判断只降级', () => {
    expect(
      deliveryBlockReason(
        {
          accessibility: true,
          appName: 'ChatGPT',
          appBundleId: 'com.openai.codex',
          appPid: 1_106,
        },
        999,
      ),
    ).toBeNull();
    expect(deliveryBlockReason({ ...externalTarget, editable: false }, 999)).toBeNull();
    expect(deliveryBlockReason({ ...externalTarget, secure: true }, 999)).toBe('secure');
    expect(deliveryBlockReason({ ...externalTarget, accessibility: false }, 999)).toBe(
      'accessibility-denied',
    );
    expect(deliveryBlockReason({}, 999)).toBe('no-external-app');
  });
});
