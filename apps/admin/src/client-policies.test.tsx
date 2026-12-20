// @vitest-environment jsdom
import { CLIENT_DOWNLOAD_URLS, CLIENT_KINDS } from '@pressay/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi } from './api.js';
import { ClientPolicies } from './client-policies.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('表单拒绝倒置版本线，修正后只保存所选渠道', async () => {
  const line = { minimumVersion: '1.0.0', recommendedVersion: '1.2.0' };
  vi.spyOn(adminApi, 'clientPolicies').mockResolvedValue({
    policies: [
      { ...line, kind: 'pressay-android-direct' },
      { ...line, kind: 'pressay-android-play' },
      { ...line, kind: 'pressay-harmony' },
    ],
  });
  const save = vi
    .spyOn(adminApi, 'saveClientPolicy')
    .mockResolvedValue({ ...line, minimumVersion: '1.1.0' });
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <ClientPolicies token="admin" refreshKey={0} />
    </LocaleProvider>,
  );
  const row = await screen.findByRole('group', { name: 'pressay-android-direct' });
  await user.click(within(row).getByRole('button', { name: 'Edit' }));
  const direct = within(await screen.findByRole('dialog'));
  const minimum = direct.getByRole('textbox', { name: /Minimum supported version/ });
  await user.clear(minimum);
  await user.type(minimum, '2.0.0');
  await user.click(direct.getByRole('button', { name: 'Save' }));

  expect(direct.getByRole('status').textContent).toContain('minimum');
  expect(save).not.toHaveBeenCalled();
  await user.clear(minimum);
  await user.type(minimum, '1.1.0');
  await user.click(direct.getByRole('button', { name: 'Save' }));

  expect(save.mock.calls).toEqual([
    ['admin', 'pressay-android-direct', { ...line, minimumVersion: '1.1.0' }],
  ]);

  expect(await within(row).findByText('Saved')).toBeTruthy();
  expect(within(row).getByText('1.1.0')).toBeTruthy();
  for (const name of ['pressay-android-play', 'pressay-harmony']) {
    expect(within(screen.getByRole('group', { name })).getByText('1.0.0')).toBeTruthy();
  }
});
it('按设备筛选并试算两条版本线的边界，保存失败保留草稿', async () => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  const user = userEvent.setup();
  const line = { minimumVersion: '1.2.0', recommendedVersion: '1.10.0' };
  vi.spyOn(adminApi, 'clientPolicies').mockResolvedValue({
    policies: [
      { kind: 'pressay-macos', ...line },
      { kind: 'pressay-ios', ...line },
    ],
  });
  vi.spyOn(adminApi, 'saveClientPolicy').mockRejectedValue(new Error());
  render(
    <LocaleProvider>
      <ClientPolicies token="admin" refreshKey={0} />
    </LocaleProvider>,
  );
  await user.click(await screen.findByRole('tab', { name: /Desktop/ }));
  expect(screen.queryByRole('group', { name: 'pressay-ios' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Manual download' }).getAttribute('href')).toBe(
    CLIENT_DOWNLOAD_URLS['pressay-macos'],
  );
  const input = screen.getByRole('textbox', { name: 'Client version' });
  for (const [version, status] of [
    ['1.1.9', 'Unsupported'],
    ['1.2.0', 'Update recommended'],
    ['1.10.0', 'Supported'],
    ['01.0.0', 'Enter a valid version'],
  ] as const) {
    await user.clear(input);
    await user.type(input, version);
    expect(screen.getByRole('status').textContent).toContain(status);
  }
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  const modal = within(await screen.findByRole('dialog'));
  const field = modal.getByRole('textbox', { name: /Recommended version/ }) as HTMLInputElement;
  await user.clear(field);
  await user.type(field, '1.11.0');
  await user.click(modal.getByRole('button', { name: 'Save' }));
  expect(await modal.findByRole('alert')).toBeTruthy();
  expect(field.value).toBe('1.11.0');
  await user.click(modal.getByRole('button', { name: 'Cancel' }));
  expect(await screen.findByText('1.10.0')).toBeTruthy();
});

it('六个渠道分组正确，HarmonyOS 可独立试算并保存，更新链接和边界随渠道切换', async () => {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  const user = userEvent.setup();
  const line = { minimumVersion: '1.0.0', recommendedVersion: '1.1.0' };
  const harmony = { minimumVersion: '1.3.0', recommendedVersion: '1.6.0' };
  vi.spyOn(adminApi, 'clientPolicies').mockResolvedValue({
    policies: CLIENT_KINDS.map((kind) => ({
      kind,
      ...(kind === 'pressay-harmony' ? harmony : line),
    })),
  });
  const updated = { ...harmony, minimumVersion: harmony.recommendedVersion };
  const save = vi.spyOn(adminApi, 'saveClientPolicy').mockResolvedValue(updated);
  render(
    <LocaleProvider>
      <ClientPolicies token="admin" refreshKey={0} />
    </LocaleProvider>,
  );
  expect(await screen.findByRole('tab', { name: /All\s*6/ })).toBeTruthy();
  expect(screen.getByRole('tab', { name: /Desktop\s*2/ })).toBeTruthy();
  await user.click(screen.getByRole('tab', { name: /Mobile\s*4/ }));
  expect(screen.queryByRole('group', { name: 'pressay-macos' })).toBeNull();
  expect(screen.getByRole('link', { name: 'Update link' }).getAttribute('href')).toBe(
    CLIENT_DOWNLOAD_URLS['pressay-ios'],
  );
  const row = within(screen.getByRole('group', { name: 'pressay-harmony' }));
  await user.click(row.getByRole('button', { name: /HarmonyOS.*AppGallery/ }));
  expect(screen.getByText('pressay-harmony')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'Update link' }).getAttribute('href')).toBe(
    CLIENT_DOWNLOAD_URLS['pressay-harmony'],
  );
  const version = screen.getByRole('textbox', { name: 'Client version' });
  for (const [value, status] of [
    ['1.2.9', 'Unsupported'],
    ['1.6.0', 'Supported'],
    ['1.3.0', 'Update recommended'],
  ] as const) {
    await user.clear(version);
    await user.type(version, value);
    expect(screen.getByRole('status').textContent).toContain(status);
    expect(
      screen.getByRole('group', { name: 'Version ranges' }).querySelector('[aria-current="true"]')
        ?.textContent,
    ).toContain(status);
  }
  await user.click(row.getByRole('button', { name: 'Edit' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText('HarmonyOS · AppGallery')).toBeTruthy();
  expect(dialog.getByText(/opens the Pressay download page/u)).toBeTruthy();
  const minimum = dialog.getByRole('textbox', { name: /Minimum supported version/ });
  await user.clear(minimum);
  await user.type(minimum, '1.6.0');
  expect(dialog.queryByText('Update recommended')).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Save' }));
  expect(save.mock.calls).toEqual([['admin', 'pressay-harmony', updated]]);
  expect(await row.findByText('Saved')).toBeTruthy();
  expect(row.getAllByText('1.6.0')).toHaveLength(2);
  expect(
    screen.getByRole('group', { name: 'Version ranges' }).querySelector('[aria-current="true"]')
      ?.textContent,
  ).toContain('Unsupported');
  for (const name of ['pressay-ios', 'pressay-android-play', 'pressay-android-direct']) {
    expect(within(screen.getByRole('group', { name })).getByText('1.0.0')).toBeTruthy();
  }
});
