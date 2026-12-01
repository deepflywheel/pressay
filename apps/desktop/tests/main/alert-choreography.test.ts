import { describe, expect, it } from 'vitest';

import { alertRevealMode, alertRevealDelayMs } from '../../src/main/windows/alert-choreography.js';
import { ALERT_IDS, type FloatingBarAlert } from '../../src/shared/alerts.js';
import { PILL_COMPLETE_MS } from '../../src/shared/surface-motion.js';

const RESULT: FloatingBarAlert = {
  instanceId: 'alert-1',
  id: ALERT_IDS.injectFallback,
  title: { key: 'alert.command_mode_result_label' },
  body: '结果正文',
  presentation: 'result',
  actions: [{ labelKey: 'action.copy', action: 'copy-again' }],
};
const FINISHING: FloatingBarAlert = {
  instanceId: 'alert-2',
  id: ALERT_IDS.finishing,
  title: { key: 'alert.finishing_title' },
  actions: [],
};
const KEPT: FloatingBarAlert = {
  instanceId: 'alert-3',
  id: ALERT_IDS.keptInHistory,
  title: { key: 'alert.kept_in_history_title' },
  actions: [],
};

describe('终态通知呈现时机（不参与定位）', () => {
  it.each(['idle', 'recording', 'refining', 'complete'] as const)(
    '更新就绪不等待胶囊：%s',
    (capsule) => {
      const update: FloatingBarAlert = {
        instanceId: 'update-1',
        id: ALERT_IDS.updateReady,
        title: { key: 'alert.update_ready' },
        actions: [],
      };
      const mode = alertRevealMode(update, capsule);

      expect(mode).toBe('immediate');
      expect(alertRevealDelayMs(mode, capsule, 0)).toBe(0);
    },
  );

  it('结果形态使用等待进度补满的时序', () => {
    expect(alertRevealMode(RESULT, 'refining')).toBe('after-progress');
    expect(alertRevealMode(RESULT, 'complete')).toBe('after-progress');
    expect(alertRevealMode(RESULT, 'idle')).toBe('after-progress');
  });

  it('完成拍回执等待进度补满，工作中的提示立即呈现', () => {
    expect(alertRevealMode(KEPT, 'complete')).toBe('after-progress');
    expect(alertRevealMode(FINISHING, 'refining')).toBe('immediate');
    expect(alertRevealMode(KEPT, 'recording')).toBe('immediate');
  });

  it.each([
    ALERT_IDS.accessibilityRequired,
    ALERT_IDS.microphoneRequired,
    ALERT_IDS.microphoneBusy,
    ALERT_IDS.offline,
    ALERT_IDS.signedOut,
    ALERT_IDS.quotaLow,
    ALERT_IDS.quotaExhausted,
    ALERT_IDS.voiceBlocked,
    ALERT_IDS.finishing,
    ALERT_IDS.speechResumed,
    ALERT_IDS.speechReconnecting,
    ALERT_IDS.speechFallback,
    ALERT_IDS.updateReady,
    ALERT_IDS.betaProActivated,
    ALERT_IDS.handoffExpired,
    ALERT_IDS.idleTip,
    ALERT_IDS.holdHint,
  ])('非任务终态通知不因胶囊完成动画延迟：%s', (id) => {
    const alert: FloatingBarAlert = {
      instanceId: 'unrelated-1',
      id,
      title: { key: 'alert.title' },
      actions: [],
    };
    const mode = alertRevealMode(alert, 'complete');

    expect(mode).toBe('immediate');
    expect(alertRevealDelayMs(mode, 'complete', 0)).toBe(0);
  });

  it.each([
    ALERT_IDS.keptInHistory,
    ALERT_IDS.failed,
    ALERT_IDS.rawDelivered,
    ALERT_IDS.truncated,
    ALERT_IDS.injectFallback,
    ALERT_IDS.deliveryBlocked,
  ])('任务终态保留完成拍时序及无胶囊时立即呈现：%s', (id) => {
    const alert: FloatingBarAlert = { ...KEPT, id };
    const mode = alertRevealMode(alert, 'complete');

    expect(mode).toBe('after-progress');
    expect(alertRevealDelayMs(mode, 'complete', 0)).toBe(PILL_COMPLETE_MS);
    expect(alertRevealDelayMs(mode, 'complete', PILL_COMPLETE_MS)).toBe(0);
    expect(alertRevealDelayMs(alertRevealMode(alert, 'idle'), 'idle', 0)).toBe(0);
    expect(alertRevealMode(alert, 'refining')).toBe('immediate');
  });

  it('终态通知等进度补满后上屏，非终态提示立即上屏', () => {
    expect(alertRevealDelayMs('immediate', 'refining', 0)).toBe(0);
    expect(alertRevealDelayMs('after-progress', 'complete', 0)).toBe(PILL_COMPLETE_MS);
    expect(alertRevealDelayMs('after-progress', 'complete', PILL_COMPLETE_MS - 40)).toBe(40);
    expect(alertRevealDelayMs('after-progress', 'complete', PILL_COMPLETE_MS + 100)).toBe(0);
  });

  it('胶囊未报完成拍时等它上报（null）；胶囊已退场时没有可等的东西', () => {
    expect(alertRevealDelayMs('after-progress', 'refining', 0)).toBeNull();
    expect(alertRevealDelayMs('after-progress', 'idle', 0)).toBe(0);
  });
});
