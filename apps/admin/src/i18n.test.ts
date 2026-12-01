import { describe, expect, it } from 'vitest';

// The criterion itself is shared across the entire product: character pair comparison, placeholder extraction, and three-language reconciliation are only written in one copy.
// Each end past each other with a 26-character blacklist, only checking the direction of "traditional Chinese to simplified Chinese".
// There was no check for traditional characters in Simplified Chinese, so the website shipped two instances of `編輯`.
import { auditCatalogs } from '../../../scripts/localization/chinese-script.mjs';

import { ADMIN_CATALOGS } from './i18n.js';

describe('Admin 双语目录', () => {
  it('key 集合完全一致且没有空文案', () => {
    expect(Object.keys(ADMIN_CATALOGS).sort()).toEqual(['en-US', 'zh-CN']);
    const expected = Object.keys(ADMIN_CATALOGS['en-US']).sort();
    for (const catalog of Object.values(ADMIN_CATALOGS)) {
      expect(Object.keys(catalog).sort()).toEqual(expected);
      expect(Object.values(catalog).every((value) => value.trim().length > 0)).toBe(true);
    }
  });

  /*
   * Inconsistent interpolation parameters are the most easily overlooked and visible errors: `{count}` is sometimes omitted in certain languages.
   * That sentence will never display numbers in that language, and the key collection checks everything to be normal.
   * Admin checks should not mix traditional Chinese with simplified Chinese; other teams should continue to check the three-language baseline.
   */
  it('双语目录通过完整性对账：占位符一致、字形纯净、无空文案', () => {
    expect(auditCatalogs(ADMIN_CATALOGS, ['en-US', 'zh-CN'])).toEqual([]);
  });
});
