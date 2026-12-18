// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import ClaimPro from '../../src/react/claim-pro';
import { CLAIM_PRO } from '../../src/content/claim-pro';
import { pick } from '../../src/content/locale-copy';
import { billingApi, BillingError } from '../../src/lib/billing';
import { mount, settle, type Mounted } from '../support/react-dom';
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.restoreAllMocks();
});
const props = {
  copy: {
    closed: 'Beta ended',
    closedBody: pick('en-US', CLAIM_PRO.closedBody),
    allowance: pick('en-US', CLAIM_PRO.allowance),
    back: 'View Pro',
    download: 'Use Free',
  },
  loginHref: '/en/login/?next=%2Fen%2Fclaim-pro%2F',
  downloadHref: '/en/download/',
  pricingHref: '/en/subscribe/',
};
it('历史公测入口仅查会话，显示结束和Free额度，不领取、签票或下单', async () => {
  const fetcher = vi.spyOn(globalThis, 'fetch');
  vi.spyOn(billingApi, 'session').mockResolvedValue({
    user: { id: 'u', email: 'owner@example.com', createdAt: '2026-01-01T00:00:00Z' },
    entitlement: { source: 'free' },
  });
  mounted = await mount(ClaimPro, props);
  await settle();

  expect(mounted.container.textContent).toContain('Beta ended');
  expect(mounted.container.textContent).toContain(
    'Free includes unlimited words. You get a weekly quota of 5,000 words.',
  );
  expect(mounted.container.textContent).toContain('owner@example.com');
  expect(mounted.container.querySelector('a')?.getAttribute('href')).toBe('/en/subscribe/');
  expect(fetcher).not.toHaveBeenCalled();
});
it('未登录先去当前任务登录页', async () => {
  const replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace },
  });
  vi.spyOn(billingApi, 'session').mockRejectedValue(new BillingError('reauth', 401));
  mounted = await mount(ClaimPro, props);
  await settle();

  expect(replace).toHaveBeenCalledWith(props.loginHref);
});
it.each([
  { scenario: '迟到请求成功', failed: false },
  { scenario: '迟到请求失败', failed: true },
])('卸载后迟到的公测入口响应不更新或导航（$scenario）', async ({ failed }) => {
  let resolve!: (value: never) => void;
  let reject!: (reason: Error) => void;
  vi.spyOn(billingApi, 'session').mockReturnValue(
    new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    }),
  );
  const replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, replace },
  });
  mounted = await mount(ClaimPro, props);
  await mounted.unmount();
  mounted = undefined;
  if (failed) reject(new Error('late'));
  else resolve({ user: { email: 'old@example.com' } } as never);
  await settle();

  expect(replace).not.toHaveBeenCalled();
});
