// @vitest-environment jsdom
import React from 'react';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi, ApiError } from './api.js';
import { EnterpriseInquiries } from './enterprise-inquiries.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';
const item = {
  id: '00000000-0000-4000-8000-000000000001',
  companyName: 'Example team',
  workEmail: 'buyer@example.com',
  companySize: '11-50' as const,
  expectedUsers: '1-10' as const,
  jobTitle: 'Lead',
  message: '<script>test</script>\nFull requirements',
  locale: 'en-US' as const,
  createdAt: '2026-11-16T00:00:00Z',
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});
function setup(onSessionExpired = vi.fn()) {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  render(
    <LocaleProvider>
      <EnterpriseInquiries token="token" refreshKey={0} onSessionExpired={onSessionExpired} />
    </LocaleProvider>,
  );
}
it('咨询列表、完整详情、字面搜索和分页实际请求参数一致', async () => {
  const api = vi
    .spyOn(adminApi, 'enterpriseInquiries')
    .mockResolvedValue({ items: [item], page: 1, pageSize: 30, totalItems: 31 });
  const user = userEvent.setup();
  setup();

  expect(await screen.findByText('Example team')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'View details · Example team' }));
  const dialog = screen.getByRole('dialog');
  expect(dialog.getAttribute('data-placement')).toBe('right');

  expect(within(dialog).getByText('<script>test</script> Full requirements')).toBeTruthy();
  expect(dialog.querySelector('script')).toBeNull();
  await user.click(within(dialog).getByRole('button', { name: 'Copy work email' }));
  expect(await navigator.clipboard.readText()).toBe(item.workEmail);
  expect(await within(dialog).findByText('Work email copied')).toBeTruthy();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Next' }));
  await waitFor(() => expect(api.mock.lastCall?.[1]).toMatchObject({ page: 2, pageSize: 30 }));
  await user.type(screen.getByRole('searchbox'), '%_');
  await user.click(screen.getByRole('button', { name: 'Search enterprise inquiries' }));
  await waitFor(() => expect(api.mock.lastCall?.[1]).toMatchObject({ page: 1, search: '%_' }));
  await user.click(screen.getByRole('button', { name: 'Clear search' }));
  await waitFor(() => expect(api.mock.lastCall?.[1]).toMatchObject({ page: 1, search: '' }));
});
it('查询失败可重试，空态不伪造数据，403 不清除会话', async () => {
  const api = vi
    .spyOn(adminApi, 'enterpriseInquiries')
    .mockRejectedValueOnce(new ApiError('error.forbidden', 403, 'give_up'))
    .mockResolvedValue({ items: [], page: 1, pageSize: 30, totalItems: 0 });
  const expired = vi.fn();
  setup(expired);

  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(expired).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

  expect(await screen.findByText('No matching inquiries')).toBeTruthy();
  expect(api).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
});
it('只有 401 reauth 清除当前会话', async () => {
  vi.spyOn(adminApi, 'enterpriseInquiries').mockRejectedValue(
    new ApiError('error.sign_in', 401, 'reauth'),
  );
  const expired = vi.fn();
  setup(expired);
  await waitFor(() => expect(expired).toHaveBeenCalledTimes(1));
});
