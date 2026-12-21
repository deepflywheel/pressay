import { randomUUID } from 'node:crypto';
import { EMAIL_OTP_PURPOSE_HEADER } from '@pressay/contracts';
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { createApp } from '../../src/app.js';
import type * as Outbound from '../../src/platform/user-visible-outbound.js';
import { sendUserVisibleMail } from '../../src/platform/user-visible-outbound.js';
import { useIsolatedDatabase } from '../helpers/postgres-test-db.js';

vi.mock('../../src/platform/user-visible-outbound.js', async (original) => ({
  ...(await original<typeof Outbound>()),
  sendUserVisibleMail: vi.fn(),
}));

useIsolatedDatabase();
const sender = vi.mocked(sendUserVisibleMail);
beforeEach(() => {
  sender.mockReset().mockResolvedValue({ sink: false });
});

it.each(['/api/v1/auth/email-otp/challenges', '/api/v1/browser/auth/email-otp/challenges'])(
  '%s 按请求标记发送三语登录或删除确认邮件，旧客户端收到中性邮件，切换用途不重置冷却',
  async (url) => {
    const app = await createApp();
    onTestFinished(() => app.close());
    const send = (email: string, locale: string, purpose?: string) =>
      app.inject({
        method: 'POST',
        url,
        headers: {
          ...(url.includes('/browser/') ? {} : { 'x-df-client': 'pressay-harmony/1.8.0' }),
          ...(purpose === undefined ? {} : { [EMAIL_OTP_PURPOSE_HEADER]: purpose }),
        },
        payload: { email, locale },
      });

    for (const [locale, login, deletion, confirm] of [
      ['en-US', 'sign in', 'delet', 'confirm'],
      ['zh-CN', '登录', '删除', '确认'],
      ['zh-TW', '登入', '刪除', '確認'],
    ] as const) {
      for (const purpose of ['login', 'delete_account', undefined]) {
        const email = randomUUID() + '@example.com';
        const count = sender.mock.calls.length;
        expect((await send(email, locale, purpose)).statusCode).toBe(200);
        expect(sender).toHaveBeenCalledTimes(count + 1);
        const message = sender.mock.calls[count]![1];
        expect(message.to).toBe(email);
        expect(message.locale).toBe(locale);
        for (const part of [message.subject, message.text, message.html]) {
          const value = part.toLowerCase();
          expect(value.includes(login)).toBe(purpose === 'login');
          expect(value.includes(deletion)).toBe(purpose === 'delete_account');
          expect(value).toMatch(/\d{6}/u);
        }
        if (purpose === 'delete_account') {
          expect(message.text.toLowerCase()).toContain(confirm);
          expect(message.html.toLowerCase()).toContain(confirm);
        }
        const retry = await send(email, locale, purpose === 'login' ? 'delete_account' : 'login');
        expect(retry.statusCode).toBe(200);
        expect(retry.json().resendAfterSeconds).toBeGreaterThan(0);
        expect(sender).toHaveBeenCalledTimes(count + 1);
      }
    }
    const bad = await send('bad-purpose@example.com', 'zh-CN', 'unknown');
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('invalid_request');
    expect(sender).toHaveBeenCalledTimes(9);
  },
);
