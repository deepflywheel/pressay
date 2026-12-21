import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PRIVACY_VERSION } from '@pressay/contracts';
import { privacyNoticeRecipients } from '../../src/data-access/privacy-notice.repository.js';
import { getPool } from '../../src/platform/db/database.js';
import type * as Outbound from '../../src/platform/user-visible-outbound.js';
import { sendUserVisibleMail } from '../../src/platform/user-visible-outbound.js';
import {
  DICTIONARY_NOTICE_VERSION,
  privacyNotice,
  sendPrivacyNotice,
} from '../../src/integrations/email/privacy-notice.js';
import { deliverPrivacyNoticeOnce } from '../../src/modules/auth/privacy-notice.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

vi.mock('../../src/platform/user-visible-outbound.js', async (original) => ({
  ...(await original<typeof Outbound>()),
  sendUserVisibleMail: vi.fn(),
}));

useIsolatedDatabase();
beforeEach(() => {
  vi.mocked(sendUserVisibleMail).mockReset();
});

it('隐私更新仅通知发布前的存量用户，排除审核和测试身份，按游标续查且不覆盖旧同意', async () => {
  const pool = getPool();
  const before = new Date('2026-12-22T10:00:00Z');
  const ids = Array.from({ length: 5 }, () => randomUUID()).sort();
  const emails = [
    'a@example.com',
    'b@example.com',
    'review@example.com',
    'test@example.test',
    'new@example.com',
  ];
  for (const [i, email] of emails.entries()) {
    await pool.query('INSERT INTO users(id,email,created_at) VALUES ($1,$2,$3)', [
      ids[i],
      email,
      i === 4 ? before : new Date(before.getTime() - 1),
    ]);
  }
  await pool.query(
    "INSERT INTO user_preferences(user_id,locale,updated_at) VALUES($1,'zh-CN',$2)",
    [ids[0], before],
  );
  await pool.query(
    `INSERT INTO legal_acceptances(id,user_id,terms_version,privacy_version,locale,accepted_at)
 VALUES($1,$2,'2026-11-05','2026-12-16','zh-TW',$3)`,
    [randomUUID(), ids[1], before],
  );
  const page = await privacyNoticeRecipients(before, null, ['review@example.com']);
  expect(page).toEqual([
    { id: ids[0], email: emails[0], locale: 'zh-CN' },
    { id: ids[1], email: emails[1], locale: 'zh-TW' },
  ]);
  expect(await privacyNoticeRecipients(before, page[0]!.id, ['review@example.com'])).toEqual(
    page.slice(1),
  );
  expect((await pool.query('SELECT privacy_version FROM legal_acceptances')).rows).toEqual([
    { privacy_version: '2026-12-16' },
  ]);
  expect(sendUserVisibleMail).not.toHaveBeenCalled();
});

it.each([
  ['zh-CN', 'zh-hans', '无需你操作'],
  ['zh-TW', 'zh-hant', '無需你操作'],
  ['en-US', 'en', 'No action is required'],
] as const)(
  '隐私通知 %s 说明修改范围和接收方，正文和纯文本都链接本语言政策',
  (locale, lang, message) => {
    const notice = privacyNotice(locale);
    expect(DICTIONARY_NOTICE_VERSION).toBe(PRIVACY_VERSION);
    for (const body of [notice.text, notice.html]) {
      expect(body).toContain(DICTIONARY_NOTICE_VERSION);
      expect(body).toContain('Amazon Bedrock');
      expect(body).toMatch(/百炼|百煉|Alibaba Cloud Model Studio/);
      expect(body).toContain(message);
      expect(body).toContain(`https://pressay.ai/${lang}/privacy/`);
    }
  },
);

it('同一用户重放同一政策通知复用邮件幂等标识，不同用户独立，本地接收器不计投递', async () => {
  const user = { id: randomUUID(), email: 'a@example.com', locale: 'zh-CN' as const };
  const sender = vi.mocked(sendUserVisibleMail);
  sender.mockResolvedValue({ sink: false });
  await sendPrivacyNotice(user, 'store');
  await sendPrivacyNotice(user, 'store');
  sender.mockResolvedValueOnce({ sink: true });
  await expect(
    sendPrivacyNotice({ ...user, id: randomUUID(), email: 'b@example.com' }, 'store'),
  ).rejects.toThrow('sink');
  const keys = sender.mock.calls.map(([channel, input]) => {
    expect(channel).toBe('legal.privacy-notice');
    return z.string().uuid().parse(input.idempotencyKey);
  });
  expect(keys[0]).toBe(keys[1]);
  expect(keys[0]).not.toBe(keys[2]);
});

it('隐私通知命令默认只预览，跨页恰好覆盖 101 个存量账号，测试环境显式要求实发也会拒绝', async () => {
  const pool = getPool();
  await pool.query(`INSERT INTO users(id,email,created_at)
    SELECT gen_random_uuid(), i || '@example.com', '2026-01-01T00:00:00Z' FROM generate_series(1,101) i`);
  const { database, port, user, password } = pool.options;
  if (!database || !port || !user || typeof password !== 'string')
    throw new Error('Missing isolated test database');
  const url = new URL('postgres://127.0.0.1:' + port + '/' + database);
  url.username = user;
  url.password = password;
  function run(...args: string[]) {
    return spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        'scripts/privacy-notice.mts',
        '--before',
        '2026-01-02T00:00:00Z',
        ...args,
      ],
      {
        cwd: new URL('../../', import.meta.url),
        encoding: 'utf8',
        timeout: 6000,
        env: { PATH: process.env.PATH, NODE_ENV: 'test', DATABASE_URL: url.href },
      },
    );
  }
  const first = run();
  expect(first.status).toBe(0);
  const page = JSON.parse(first.stdout);
  expect(page).toMatchObject({ preview: true, accepted: 0, count: 100, finished: false });
  expect(first.stdout).not.toContain('@example.com');
  const last = run('--after', page.after);
  expect(last.status).toBe(0);
  expect(JSON.parse(last.stdout)).toMatchObject({
    preview: true,
    accepted: 0,
    count: 1,
    finished: true,
  });
  const rejected = run('--deliver', DICTIONARY_NOTICE_VERSION);
  expect(rejected.status).toBe(1);
  expect(rejected.stderr).toContain('production mail configuration');
}, 25000);

it('[auth.privacy-notice-once] 隐私通知跨天重跑和换语言均不会重复投递，未决任务停止核对，删除账户时清除投递记录', async () => {
  const pool = getPool();
  const a = { id: randomUUID(), email: 'a@example.com', locale: 'zh-CN' as const };
  const b = { id: randomUUID(), email: 'b@example.com', locale: 'zh-TW' as const };
  for (const user of [a, b])
    await pool.query('INSERT INTO users(id,email,created_at) VALUES ($1,$2,now())', [
      user.id,
      user.email,
    ]);
  const sender = vi.mocked(sendUserVisibleMail);
  sender.mockResolvedValue({ sink: false });
  expect(await deliverPrivacyNoticeOnce(a, 'store')).toBe(true);
  await pool.query(
    "UPDATE privacy_notice_deliveries SET claimed_at = now() - interval '3 days', provider_accepted_at = now() - interval '2 days'",
  );
  expect(await deliverPrivacyNoticeOnce({ ...a, locale: 'en-US' }, 'store')).toBe(false);
  sender.mockRejectedValueOnce(new Error('uncertain'));
  await expect(deliverPrivacyNoticeOnce(b, 'store')).rejects.toThrow('uncertain');
  await expect(deliverPrivacyNoticeOnce(b, 'store')).rejects.toThrow('Reconcile');
  expect(sender).toHaveBeenCalledTimes(2);
  expect(
    (await pool.query('SELECT locale FROM privacy_notice_deliveries ORDER BY locale')).rows,
  ).toEqual([{ locale: 'zh-CN' }, { locale: 'zh-TW' }]);
  await pool.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[a.id, b.id]]);
  expect((await pool.query('SELECT 1 FROM privacy_notice_deliveries')).rows).toEqual([]);
  expect(await deliverPrivacyNoticeOnce(a, 'store')).toBe(false);
  expect(sender).toHaveBeenCalledTimes(2);
});
