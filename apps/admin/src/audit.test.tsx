// @vitest-environment jsdom

import type { AdminAuditLog } from '@pressay/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Audit } from './audit.js';
import { ADMIN_LOCALE_KEY, LocaleProvider } from './i18n.js';

const policy: AdminAuditLog = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  actorEmail: 'ops@example.com',
  targetEmail: null,
  action: 'speech_policy_updated',
  reason: 'Maintenance <b>complete</b>',
  before: { revision: 17, enabledProviderIds: ['soniox'] },
  after: { revision: 18, enabledProviderIds: ['bailian'] },
  createdAt: '2026-11-02T00:00:00Z',
};

function setup(logs: AdminAuditLog[]) {
  sessionStorage.setItem(ADMIN_LOCALE_KEY, 'en-US');
  render(
    <LocaleProvider>
      <Audit logs={logs} />
    </LocaleProvider>,
  );
  return userEvent.setup();
}
afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

it('操作筛选与搜索限定在服务器返回的记录中，筛选后返回第一页，抽屉按真实快照对照策略变更', async () => {
  const logs = Array.from(
    { length: 10 },
    (_, i): AdminAuditLog => ({
      ...policy,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb' + i,
      action: 'feature_flag_updated',
      before: { key: 'desktopOnboardingSurvey', enabled: true },
      after: { key: 'desktopOnboardingSurvey', enabled: false },
      reason: 'Review ' + i,
    }),
  );
  const user = setup([...logs, policy]);
  expect(screen.getAllByRole('row')).toHaveLength(11);
  await user.click(screen.getByRole('button', { name: 'Next' }));
  expect(screen.getByText('Enabled bailian · Disabled soniox')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /Filter actions/u }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Speech policy updated' }));
  expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  const search = screen.getByRole('searchbox');
  await user.type(search, 'Review');
  expect(screen.queryByText('Speech service')).toBeNull();
  await user.clear(search);
  await user.type(search, 'BAILIAN');
  await user.click(screen.getByText('Speech service'));
  const panel = await screen.findByRole('dialog', { name: 'Operation details' });
  const drawer = within(panel);
  expect(drawer.getByText('Maintenance <b>complete</b>')).toBeTruthy();
  expect(panel.querySelector('b')).toBeNull();
  expect(drawer.getByText('Before')).toBeTruthy();
  expect(drawer.getByText('After')).toBeTruthy();
  expect(drawer.getByText('17').nextElementSibling?.nextElementSibling?.textContent).toBe('18');
  expect(drawer.getByText('soniox').nextElementSibling?.nextElementSibling?.textContent).toBe(
    'bailian',
  );
  expect(drawer.getByText('2026-11-02 00:00:00 UTC')).toBeTruthy();
});

it('录音访问可按反馈标识检索，只展示操作时的标识与录音状态', async () => {
  const feedbackId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const user = setup([
    policy,
    {
      ...policy,
      id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      action: 'feedback_audio_accessed',
      before: { feedbackId, audioState: 'attached' },
      after: null,
      reason: 'audio access',
    },
  ]);
  await user.type(screen.getByRole('searchbox'), 'cccccccc');
  expect(screen.queryByText('Speech service')).toBeNull();
  await user.click(screen.getByRole('button', { name: /View operation/u }));
  const panel = await screen.findByRole('dialog', { name: 'Operation details' });
  expect(within(panel).getByText(feedbackId)).toBeTruthy();
  expect(within(panel).getByText('Attached')).toBeTruthy();
  expect(within(panel).queryByText('audio access')).toBeNull();
  expect(panel.querySelector('audio')).toBeNull();
  expect(within(panel).queryByText('After')).toBeNull();
});
