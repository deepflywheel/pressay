import { describe, expect, it } from 'vitest';

import { iosConsentBand } from '../../scripts/store/ios-consent.mjs';
import { translate } from '../../src/ui/i18n-core';

describe('App Store 隐私截图', () => {
  for (const app of ['en-US', 'zh-CN', 'zh-TW'] as const) {
    const node = (type: string, AXLabel: string, y: number, width = 384) => ({
      type,
      AXLabel,
      frame: { y, width, height: 24 },
    });
    const details = translate(app, 'mobile.consent.details_link');
    const elements = [
      ...['audio', 'training', 'history'].flatMap((name, index) => [
        node('StaticText', translate(app, `mobile.consent.${name}_title`), 160 + 100 * index),
        node('StaticText', translate(app, `mobile.consent.${name}_body`), 200 + 100 * index),
      ]),
      node('StaticText', translate(app, 'mobile.consent.disclosure') + ' ' + details, 720),
      node('Button', details, 720, 80),
      node('Button', translate(app, '同意并继续'), 804),
    ];

    it(`${app} 无复选框时以三条承诺和授权说明间的留白为准`, () => {
      expect(iosConsentBand(elements, app)).toEqual({ top: 440, bottom: 704 });
    });

    it(`${app} 缺失任一标题、正文、披露、详情链接或主按钮时拒绝出图`, () => {
      for (const missing of elements) {
        const incomplete = elements.map((item) =>
          item === missing ? { ...item, AXLabel: '…' } : item,
        );
        expect(() => iosConsentBand(incomplete, app)).toThrow();
      }
    });

    it(`${app} 隐私横幅将压到承诺或披露时拒绝出图`, () => {
      const packed = elements.map((item) =>
        item.AXLabel === translate(app, 'mobile.consent.history_body')
          ? node('StaticText', item.AXLabel, 680)
          : item,
      );
      expect(() => iosConsentBand(packed, app)).toThrow(/留白/u);
    });
  }
});
