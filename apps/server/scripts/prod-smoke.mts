import WebSocket from 'ws';
import { desktopProbeHeaders } from './lib/probe-client.mjs';
import { DF_DEV_TEST_ACCOUNT_EMAIL, DF_DEV_TEST_ACCOUNT_OTP } from '@deepflywheel/dev-account';

import {
  CREATE_AUTH_SESSION_ENDPOINT,
  CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT,
  GET_WEBSITE_SESSION_ENDPOINT,
  GET_ADMIN_USERS_ENDPOINT,
  GET_ME_ENDPOINT,
  speechRunChannelPath,
} from '@pressay/contracts';

/**
 * Production smoke generation.
 *
 * Single test does not cover the actual problematic areas: Nginx's WebSocket upgrade, reverse proxy
 * Path prefix, whether production environment variables are properly set, and "the backdoor is indeed not uploaded".
 * This script only verifies the connectivity of the links, without relying on any dedicated test channels.
 * It runs along the path that real users will take.
 *
 * Usage (set PROBE_CLIENT_VERSION to the activated desktop feed version):
 *   npx tsx scripts/prod-smoke.mts
 *   PROBE_BASE_URL=https://pressay.ai npx tsx scripts/prod-smoke.mts --send-email
 *
 * WebSocket only via API domain name (site domain name is not forwarded to /ws/): Production mode by default https://api.pressay.ai.
 * The PROBE_SOCKET_URL in the experiment environment refers to the domain name of the experiment API.
 *
 * No real email will be sent by default. Only with `--send-email` will a verification email be sent to `PROBE_EMAIL`.
 *
 * `PROBE_TARGET=dev` Conduct the same set of checks for the candidate run in the local dev mode before uploading to the release.
 * Let the script and candidate behavior drift before the version number is occupied and before switching to production. Dev environment does not have Nginx: website (including /api proxy).
 * The Admin and the server are both listening on different addresses, which are PROBE_BASE_URL, PROBE_ADMIN_URL, and PROBE_SOCKET_URL, respectively.
 */

const target = process.env['PROBE_TARGET'] ?? 'production';
if (target !== 'production' && target !== 'dev')
  throw new Error(`PROBE_TARGET 只接受 production 或 dev：${target}`);
const dev = target === 'dev';
function devOrigin(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`PROBE_TARGET=dev 必须显式设置 ${name}`);
  return value;
}
const baseUrl = dev
  ? devOrigin('PROBE_BASE_URL')
  : (process.env['PROBE_BASE_URL'] ?? 'https://pressay.ai');
const adminUrl = dev ? devOrigin('PROBE_ADMIN_URL') : baseUrl;
const socketUrl = dev
  ? devOrigin('PROBE_SOCKET_URL')
  : (process.env['PROBE_SOCKET_URL'] ?? 'https://api.pressay.ai');
const clientHeaders = desktopProbeHeaders(process.env['PROBE_CLIENT_VERSION']);
const email = process.env['PROBE_EMAIL'];
const sendEmail = process.argv.includes('--send-email');

if (sendEmail && email === undefined) {
  throw new Error('使用 --send-email 时必须显式设置 PROBE_EMAIL');
}

let failures = 0;

async function check(name: string, run: () => Promise<string>): Promise<void> {
  try {
    console.log(`▸ ${name}\n  ${await run()}`);
  } catch (error) {
    failures += 1;
    console.log(`✗ ${name}\n  ${error instanceof Error ? error.message : String(error)}`);
  }
}

function expect(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

await check('未带凭据访问受保护接口应被拒', async () => {
  const response = await fetch(`${baseUrl}/api${GET_ME_ENDPOINT.path}`, { headers: clientHeaders });
  expect(response.status === 401, `期望 401，实际 ${String(response.status)}`);
  return `401 ${(await response.text()).slice(0, 60)}`;
});

await check('官网公开可访问且匿名 Session 拒绝', async () => {
  // 0.4 will be publicly accessible on the website; the internal testing access control semantics will be retired with version 0.3.
  // Trilingual Routing: / is the language gateway, language prefix page 200;
  // The prefixless content path is a noindex page (200), and the earlier website returns a 404 error. Rollback verification is performed using the same script to check the old release.
  // Both are acceptable; what should not appear is indexable copies (200 and without noindex) or fictitious historical redirects (3xx).
  const [home, pricing, legacyPricing, login, session, robots] = await Promise.all([
    fetch(`${baseUrl}/`, { redirect: 'manual' }),
    fetch(`${baseUrl}/zh-hans/pricing/`, { redirect: 'manual' }),
    fetch(`${baseUrl}/pricing/`, { redirect: 'manual' }),
    fetch(`${baseUrl}/zh-hans/login/`),
    fetch(`${baseUrl}/api${GET_WEBSITE_SESSION_ENDPOINT.path}`),
    fetch(`${baseUrl}/robots.txt`),
  ]);
  expect(home.status === 200, `官网语言网关期望 200，实际 ${String(home.status)}`);
  expect(pricing.status === 200, `定价页期望 200，实际 ${String(pricing.status)}`);
  const unprefixedGateway =
    legacyPricing.status === 200 &&
    (await legacyPricing.text()).includes('<meta name="robots" content="noindex">');
  expect(
    legacyPricing.status === 404 || unprefixedGateway,
    `无前缀定价路径期望 404 或 noindex 同页网关，实际 ${String(legacyPricing.status)}`,
  );
  expect(login.status === 200, `登录页状态码 ${String(login.status)}`);
  expect(session.status === 401, `官网 Session 期望 401，实际 ${String(session.status)}`);
  expect(!(await robots.text()).includes('Disallow: /\n'), 'robots.txt 仍在禁止整站抓取');
  return `语言网关与定价页 200，无前缀路径${unprefixedGateway ? '为 noindex 同页网关' : ' 404'}，匿名 Session 401`;
});

await check('Admin 静态入口可达但数据接口默认拒绝', async () => {
  const [page, api] = await Promise.all([
    fetch(`${adminUrl}/admin/`),
    fetch(`${baseUrl}/api${GET_ADMIN_USERS_ENDPOINT.path}`),
  ]);
  expect(page.status === 200, `Admin 页面状态码 ${String(page.status)}`);
  expect(api.status === 401, `Admin API 期望 401，实际 ${String(api.status)}`);
  // The noindex response header is added by the production Nginx, while the dev environment does not have this layer.
  if (dev) return '页面 200，匿名 API 401（dev 无 Nginx，不检 noindex 响应头）';
  expect(
    page.headers.get('x-robots-tag')?.includes('noindex') === true,
    'Admin 页面缺少 noindex 响应头',
  );
  return '页面 200，匿名 API 401，noindex 已启用';
});

/**
 * Using a real challenge, the contract inspection checks that the company's fixed credentials do not exceed the production boundary.
 * `.test` The reserved domain will not be delivered to real users; if the Provider directly rejects the challenge, it is also considered a security outcome.
 * Dev must issue a Session in reverse: The same set of entries can be logged in on Dev, and the production rejection should not be due to incorrect path or contract writing.
 */
await check(
  dev ? '公司 Development 固定凭据在 dev 可登录' : '公司 Development 固定凭据在 production 被拒绝',
  async () => {
    const challengeResponse = await fetch(
      `${baseUrl}/api${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`,
      {
        method: 'POST',
        headers: { ...clientHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ email: DF_DEV_TEST_ACCOUNT_EMAIL }),
      },
    );
    if (challengeResponse.status !== 200) {
      expect(!dev, `dev 的 challenge 期望 200，实际 ${String(challengeResponse.status)}`);
      return `challenge 已安全拒绝（${String(challengeResponse.status)}）`;
    }
    const challenge = (await challengeResponse.json()) as { challengeToken?: unknown };
    expect(typeof challenge.challengeToken === 'string', 'challenge 响应缺少 challengeToken');

    const response = await fetch(`${baseUrl}/api${CREATE_AUTH_SESSION_ENDPOINT.path}`, {
      method: 'POST',
      headers: { ...clientHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({
        grantType: 'email_otp',
        challengeToken: challenge.challengeToken,
        emailOtpCode: DF_DEV_TEST_ACCOUNT_OTP,
      }),
    });
    if (dev) {
      expect(
        response.status === 200,
        `dev 的固定凭据期望签发 Session，实际 ${String(response.status)}`,
      );
      return '签发（200）';
    }
    expect(response.status !== 200, '公司 Development 固定凭据竟然在 production 签发了 Session');
    return `拒绝（${String(response.status)}）`;
  },
);

await check(
  dev ? 'WebSocket 直连 dev 服务端完成升级' : 'WebSocket 经 API 域名完成升级',
  async () => {
    const url = new URL(socketUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    // Even a fake runId can complete the upgrade: Ticket verification is performed at the application layer, and only the upgrade link of the entry is verified here.
    url.pathname = speechRunChannelPath('00000000-0000-4000-8000-000000000000');
    url.search = '?ticket=smoke-invalid';

    return await new Promise<string>((resolve, reject) => {
      const socket = new WebSocket(url, { headers: clientHeaders });
      const finish = (fn: () => void): void => {
        clearTimeout(timer);
        socket.close();
        fn();
      };
      const timer = setTimeout(
        () => finish(() => reject(new Error('10 秒内没有任何响应'))),
        10_000,
      );

      // A successful handshake proves that the proxy configuration is correct; invalid tickets are rejected by the application layer, which is not something to verify here.
      socket.on('open', () => finish(() => resolve('握手成功（101）')));
      socket.on('unexpected-response', (_request, response) =>
        finish(() =>
          reject(
            new Error(
              `没有升级为 WebSocket，返回 HTTP ${String(response.statusCode)}——入口没有转发 Upgrade`,
            ),
          ),
        ),
      );
      socket.on('error', (error) => finish(() => reject(error)));
    });
  },
);

if (sendEmail) {
  await check(`向 ${email} 投递一封真实验证码`, async () => {
    const response = await fetch(`${baseUrl}/api${CREATE_EMAIL_OTP_CHALLENGE_ENDPOINT.path}`, {
      method: 'POST',
      headers: { ...clientHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    expect(response.status === 200, `状态码 ${String(response.status)}`);
    return '已发出，请查收（这一步证明 Resend 配置在生产也生效）';
  });
}

console.log(failures === 0 ? '\n全部通过' : `\n${String(failures)} 项失败`);
process.exit(failures === 0 ? 0 : 1);
