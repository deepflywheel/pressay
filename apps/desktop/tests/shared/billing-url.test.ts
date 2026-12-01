import { describe, expect, it } from 'vitest';
import { billingWebsiteOrigin, localizedBillingUrl } from '../../src/shared/billing-url.js';
import { RUNTIME_PROFILE_DEFINITION as development } from '../../src/shared/runtime-profiles/development.js';
import { RUNTIME_PROFILE_DEFINITION as production } from '../../src/shared/runtime-profiles/production.js';

describe('桌面 Billing 浏览器环境', () => {
  it('开发默认进入本地Web，显式worktree端口仅接受loopback origin', () => {
    expect(billingWebsiteOrigin(development)).toBe('http://127.0.0.1:10041');
    expect(billingWebsiteOrigin(development, 'http://localhost:23456')).toBe(
      'http://localhost:23456',
    );
    expect(billingWebsiteOrigin(development, 'http://[::1]:23456')).toBe('http://[::1]:23456');
    for (const url of [
      'https://pressay.ai',
      'http://evil.org',
      'http://localhost:23456/x',
      'http://localhost/?token=x',
      'http://localhost/#x',
      'http://user@localhost',
      'bad',
    ]) {
      expect(billingWebsiteOrigin(development, url)).toBeNull();
    }
  });
  it('Production忽略公开override，只允许Global绑定，未知及CN不转Global', () => {
    expect(billingWebsiteOrigin(production, 'http://localhost:23456')).toBe('https://pressay.ai');
    expect(
      billingWebsiteOrigin({ ...production, apiBaseUrl: 'https://api.pressay.cn' }),
    ).toBeNull();
    expect(localizedBillingUrl('zh-CN', 'billing')).toBe(
      'https://pressay.ai/zh-hans/billing-subscription/',
    );
    expect(localizedBillingUrl('en-US', 'pricing')).toBe('https://pressay.ai/en/pricing/');
  });
});
