import { describe, expect, it } from 'vitest';

import { iosHistoryTab } from '../../scripts/store/ios-history-tab.mjs';
import { translate } from '../../src/ui/i18n-core';

describe('App Store 截图演示历史入口', () => {
  const screen = { type: 'Application', frame: { x: 0, y: 0, width: 428, height: 926 } };
  for (const app of ['en-US', 'zh-CN', 'zh-TW'] as const) {
    const tabs = ['首页', '历史记录', '词典', '账户'].map((key, i) => ({
      enabled: true,
      AXLabel: translate(app, key),
      traits: i === 0 ? ['Selected'] : [],
      frame: { x: i * 107, width: 107, y: 837.33, height: 47.67 },
    }));
    it(`${app} 识别实际底栏布局，不依赖固定屏幕坐标与节点顺序`, () => {
      expect(iosHistoryTab([screen, ...tabs.slice().reverse()], app)).toBe(tabs[1]);
      const shorter = tabs.map((tab) => ({ ...tab, frame: { ...tab.frame, y: 730 } }));
      const compact = { ...screen, frame: { ...screen.frame, height: 812 } };
      expect(iosHistoryTab([compact, ...shorter], app)).toBe(shorter[1]);
      expect(iosHistoryTab([screen, ...shorter], app)).toBeNull();
    });
    it(`${app} 缺标签、非首页或标签错位时不点击`, () => {
      for (const tab of tabs) {
        expect(iosHistoryTab([screen, ...tabs.filter((item) => item !== tab)], app)).toBeNull();
      }
      const [home, history, dictionary, account] = tabs;
      const deselected = { ...home, traits: [] };
      const shifted = { ...history, frame: { ...history.frame, x: 220 } };
      expect(iosHistoryTab([screen, deselected, history, dictionary, account], app)).toBeNull();
      expect(iosHistoryTab([screen, home, shifted, dictionary, account], app)).toBeNull();
    });
  }
});
