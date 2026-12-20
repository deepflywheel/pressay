// @vitest-environment jsdom
import type { AdminSpeechProvider, GetAdminSpeechProvidersResponse } from '@pressay/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { adminApi, ApiError } from './api.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';
import { Speech } from './speech.js';

const first: AdminSpeechProvider = {
  id: 'soniox',
  displayName: 'Soniox',
  model: 'stt-rt-v6',
  processingRegion: 'US',
  dataRegion: 'us',
  audioRetention: 'Retention disclosure',
  trainingUse: 'Training disclosure',
  privacyPolicyUrl: 'https://soniox.com/privacy',
  requiredCapabilities: [],
  autoEligible: true,
  enabled: true,
  selectedAccounts: 1200,
  maxCredentialTtlSeconds: 600,
};
const second: AdminSpeechProvider = {
  ...first,
  id: 'other',
  displayName: 'Other',
  requiredCapabilities: ['websocket_headers'],
  selectedAccounts: 400,
  maxCredentialTtlSeconds: 120,
};
const disabled = { ...second, enabled: false, selectedAccounts: 0 };

function renderSpeech(initial: GetAdminSpeechProvidersResponse) {
  function Directory() {
    const [data, setData] = useState(initial);
    return <Speech data={data} token="admin" onChanged={setData} />;
  }
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  render(
    <LocaleProvider>
      <Directory />
    </LocaleProvider>,
  );
  return userEvent.setup();
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

it('停用前展示手动选择占比、回退账户数和凭据期限，去除首尾空格后提交原因并重读目录', async () => {
  const save = vi.spyOn(adminApi, 'replaceSpeechPolicy').mockResolvedValue({
    revision: 6,
    enabledProviderIds: [first.id],
  });
  vi.spyOn(adminApi, 'speechProviders').mockResolvedValue({
    revision: 6,
    providers: [first, disabled],
  });
  const user = renderSpeech({ revision: 5, providers: [first, second] });
  for (const label of ['1,600', '75.0%', '25.0%', 'WebSocket header support']) {
    expect(screen.getByText(label)).toBeTruthy();
  }
  await user.click(screen.getByRole('button', { name: 'Disable Other' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/switch back to Auto: 400/)).toBeTruthy();
  expect(dialog.getByText(/up to 2 minutes/)).toBeTruthy();
  const reason = dialog.getByRole('textbox', { name: /Reason/ });
  const submit = dialog.getByRole('button', { name: 'Disable' });
  await user.type(reason, ' ok');
  await user.click(submit);
  expect(save).not.toHaveBeenCalled();
  await user.type(reason, ' to rotate ');
  await user.click(submit);
  expect(save.mock.calls).toEqual([
    [
      'admin',
      {
        expectedRevision: 5,
        reason: 'ok to rotate',
        enabledProviderIds: [first.id],
      },
    ],
  ]);
  expect(await screen.findByText('Policy revision 6')).toBeTruthy();
  expect(screen.getByText('100.0%')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Enable Other' })).toBeTruthy();
});

it('启用失败保留草稿，策略冲突后使用新 revision 重试，写入成功后刷新目录失败只能重新读取', async () => {
  const save = vi
    .spyOn(adminApi, 'replaceSpeechPolicy')
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new ApiError('error.conflict', 409, 'reread_then_retry'))
    .mockResolvedValueOnce({ enabledProviderIds: [first.id, second.id], revision: 9 });
  const read = vi
    .spyOn(adminApi, 'speechProviders')
    .mockResolvedValueOnce({ revision: 8, providers: [first, disabled] })
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ revision: 9, providers: [first, second] });
  const user = renderSpeech({ revision: 2, providers: [first, disabled] });
  await user.click(screen.getByRole('button', { name: 'Enable Other' }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(dialog.getByText(/Realm credentials/)).toBeTruthy();
  const reason = dialog.getByRole('textbox', { name: /Reason/ }) as HTMLTextAreaElement;
  await user.type(reason, 'reviewed');
  const submit = dialog.getByRole('button', { name: 'Enable' });
  await user.click(submit);
  expect(await dialog.findByRole('alert')).toBeTruthy();
  expect(reason.value).toBe('reviewed');
  await user.click(submit);
  expect((await dialog.findByRole('alert')).textContent).toContain('reloaded');
  expect(reason.value).toBe('reviewed');
  await user.click(submit);
  expect(save).toHaveBeenLastCalledWith('admin', {
    expectedRevision: 8,
    reason: 'reviewed',
    enabledProviderIds: [first.id, second.id],
  });
  expect((await dialog.findByRole('alert')).textContent).toContain('Policy saved');
  expect(dialog.queryByRole('button', { name: 'Enable' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Policy revision 9')).toBeTruthy();
  expect(read).toHaveBeenCalledTimes(3);
  expect(save).toHaveBeenCalledTimes(3);
});

it('冲突后目标已经变更时直接展示新策略，避免误将停用改为启用', async () => {
  const save = vi
    .spyOn(adminApi, 'replaceSpeechPolicy')
    .mockRejectedValue(new ApiError('error.conflict', 409, 'reread_then_retry'));
  vi.spyOn(adminApi, 'speechProviders')
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ revision: 7, providers: [first, disabled] });
  const user = renderSpeech({ revision: 3, providers: [first, second] });
  await user.click(screen.getByRole('button', { name: 'Disable Other' }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.type(dialog.getByRole('textbox', { name: /Reason/ }), 'review');
  await user.click(dialog.getByRole('button', { name: 'Disable' }));
  expect((await dialog.findByRole('alert')).textContent).toContain('Refresh the directory');
  await user.click(dialog.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText(/already in effect/)).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it('已审定的目录文案可显示英文，服务端更新的披露原样保留', async () => {
  renderSpeech({
    revision: 12,
    providers: [
      {
        ...second,
        displayName: '阿里云百炼',
        processingRegion: '中国北京',
        audioRetention: '服务端更新的保留期限',
        trainingUse: '是否用于模型改进以阿里云现行隐私政策为准。',
      },
    ],
  });
  expect(screen.getByRole('heading', { name: 'Alibaba Cloud Bailian' })).toBeTruthy();
  expect(screen.getByText('Beijing, China')).toBeTruthy();
  expect(screen.getByText('服务端更新的保留期限')).toBeTruthy();
  expect(screen.getByText(/Alibaba Cloud privacy policy governs/)).toBeTruthy();
});
