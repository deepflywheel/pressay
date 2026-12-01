import { describe, expect, it } from 'vitest';

import {
  LATEST_PRODUCT_UPDATE_REVISION,
  productVersionLine,
  shouldTeachThreeModes,
} from '../../src/shared/product-update.js';

describe('产品更新版本线', () => {
  it('同一大版本的补丁共享一次展示状态', () => {
    expect(productVersionLine('0.5.0')).toBe('0.5');
    expect(productVersionLine('0.5.7')).toBe('0.5');
    expect(productVersionLine('1.2.0-beta.1')).toBe('1.2');
  });

  it('开发标记 development 无法解析为产品版本线', () => {
    expect(productVersionLine('development')).toBeNull();
  });
});

it('升级教学按内容修订判定，旧版本线不吞掉新键位教学，新装完成后不再重复', () => {
  const view = (completed: boolean, revision: string | null) => ({
    preferences: { onboardingCompleted: completed },
    device: { lastSeenProductUpdateRevision: revision, lastSeenProductUpdate: '1.2' },
  });

  expect(shouldTeachThreeModes(view(false, null))).toBe(false);
  expect(shouldTeachThreeModes(view(true, null))).toBe(true);
  expect(shouldTeachThreeModes(view(true, 'old-content'))).toBe(true);
  expect(shouldTeachThreeModes(view(true, LATEST_PRODUCT_UPDATE_REVISION))).toBe(false);
});
