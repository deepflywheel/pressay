// @vitest-environment jsdom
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
  const save = vi.spyOn(adminApi, 'saveClientPolicy').mockResolvedValue(line);
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  const user = userEvent.setup();
  render(
    <LocaleProvider>
      <ClientPolicies token="admin" refreshKey={0} />
    </LocaleProvider>,
  );
  const direct = within(
    (await screen.findByRole('heading', { name: 'pressay-android-direct' })).closest('form')!,
  );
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
  expect(direct.getByRole('status').textContent).toBe('Saved');
  const play = within(
    screen.getByRole('heading', { name: 'pressay-android-play' }).closest('form')!,
  );

  expect(
    (play.getByRole('textbox', { name: /Minimum supported version/ }) as HTMLInputElement).value,
  ).toBe('1.0.0');
  const harmony = within(screen.getByRole('heading', { name: 'pressay-harmony' }).closest('form')!);
  expect(
    (harmony.getByRole('textbox', { name: /Minimum supported version/ }) as HTMLInputElement).value,
  ).toBe('1.0.0');
});
