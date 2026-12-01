import { ALERT_IDS, type FloatingBarAlert } from '../../src/shared/alerts.js';
import { describe, expect, it } from 'vitest';

import { buildTrayMenuState, trayStatusLabel } from '../../src/main/shell/tray-status.js';

function alert(
  id: FloatingBarAlert['id'],
  key: string,
  values?: NonNullable<FloatingBarAlert['title']['values']>,
): FloatingBarAlert {
  return {
    instanceId: 'alert-1',
    id,
    title: { key, ...(values ? { values } : {}) },
    actions: [],
  };
}

describe('托盘被动状态镜像', () => {
  it('同一个 blocking key 在三种界面语言下即时本地化', () => {
    const current = alert(ALERT_IDS.accessibilityRequired, 'alert.accessibility_title');

    expect(trayStatusLabel('en-US', current)).toBe('Accessibility access required');
    expect(trayStatusLabel('zh-CN', current)).toBe('需要辅助功能权限');
    expect(trayStatusLabel('zh-TW', current)).toBe('需要輔助使用權限');
  });

  it('ambient 参数由当前语言渲染，不把主进程时刻的句子冻结下来', () => {
    const current = alert(ALERT_IDS.quotaLow, 'alert.quota_low_title', { remaining: 321 });

    expect(trayStatusLabel('en-US', current)).toBe('321 words remaining this period');
    expect(trayStatusLabel('zh-CN', current)).toBe('本周期还剩 321 字');
    expect(trayStatusLabel('zh-TW', current)).toBe('本週期還剩 321 字');
  });

  it('本次回执不进入托盘，避免把它复制成第三条出口', () => {
    const receipt = alert(ALERT_IDS.finishing, 'alert.finishing_title');

    expect(trayStatusLabel('en-US', receipt)).toBeNull();
  });

  it('downloaded + updateReady 被动事实只产生一条可点安装项', () => {
    const ready = alert(ALERT_IDS.updateReady, 'alert.update_ready', { version: '0.9.0' });
    const menu = buildTrayMenuState(
      'zh-CN',
      ready,
      {
        status: 'downloaded',
        currentVersion: '0.8.0',
        latestVersion: '0.9.0',
        percent: 100,
        message: null,
      },
      true,
    );

    expect(menu.passiveLabel).toBeNull();
    expect(menu.updateItem).toEqual({
      label: '更新已就绪，现在重启？',
      enabled: true,
      action: 'install-update',
    });
  });
});
