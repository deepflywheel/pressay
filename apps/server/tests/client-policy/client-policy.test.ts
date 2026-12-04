import Fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import type { ClientKind, ClientPolicyLine } from '@pressay/contracts';

import {
  installClientAdmissionGate,
  registerClientPolicyRoutes,
} from '../../src/modules/client-policy/route.js';

function createPolicyApp(versionLines: ClientPolicyLine) {
  const app = Fastify();
  onTestFinished(() => app.close());

  const readPolicy = vi.fn(async (_kind: ClientKind) => versionLines);
  installClientAdmissionGate(app, readPolicy);
  registerClientPolicyRoutes(app, readPolicy);

  const businessHandler = vi.fn(async () => ({ ok: true }));
  app.get('/api/v1/probe', businessHandler);
  return { app, readPolicy, businessHandler };
}

const versionLines = { minimumVersion: '1.0.1', recommendedVersion: '1.1.0' };

it.each([
  { reason: '渠道未知', headers: { 'x-df-client': 'pressay-other/1.0.0' } },
  { reason: '版本段有前导零', headers: { 'x-df-client': 'pressay-ios/01.0.0' } },
  { reason: '版本有预发布后缀', headers: { 'x-df-client': 'pressay-ios/1.0.1-beta' } },
  { reason: '身份头格式错误', headers: { 'x-df-client': 'broken' } },
])(
  '[client-policy.invalid-identity] $reason时策略查询和业务请求均返回 400',
  async ({ headers }) => {
    const { app, readPolicy, businessHandler } = createPolicyApp(versionLines);

    const policy = await app.inject({ url: '/api/client-policy', headers });
    const business = await app.inject({ url: '/api/v1/probe', headers });

    expect(policy.statusCode).toBe(400);
    expect(policy.json()).toMatchObject({ code: 'invalid_client_header' });
    expect(business.statusCode).toBe(400);
    expect(business.json()).toMatchObject({ code: 'invalid_client_header' });
    expect(readPolicy).not.toHaveBeenCalled();
    expect(businessHandler).not.toHaveBeenCalled();
  },
);

it('缺少身份头时策略查询返回 400', async () => {
  const { app, readPolicy } = createPolicyApp(versionLines);

  const policy = await app.inject({ url: '/api/client-policy' });

  expect(policy.statusCode).toBe(400);
  expect(policy.json()).toMatchObject({ code: 'invalid_client_header' });
  expect(readPolicy).not.toHaveBeenCalled();
});

it('[client-policy.unreported-admitted] 业务请求完全未自报时按旧客户端放行，不读策略线', async () => {
  const { app, readPolicy, businessHandler } = createPolicyApp(versionLines);

  const response = await app.inject({ url: '/api/v1/probe' });

  expect(response.statusCode).toBe(200);
  expect(businessHandler).toHaveBeenCalledOnce();
  expect(readPolicy).not.toHaveBeenCalled();

  // Duplicate header is not "unreported": invalid format, still rejected.
  const repeated = await app.inject({
    url: '/api/v1/probe',
    headers: { 'x-df-client': ['pressay-ios/1.1.0', 'pressay-ios/1.1.0'] as unknown as string },
  });

  expect(repeated.statusCode).toBe(400);
});

const desktopOrApkDownload = 'https://pressay.ai/en/download/';
const appStoreDownload = 'https://apps.apple.com/app/id6793432219';
const playStoreDownload = 'https://play.google.com/store/apps/details?id=com.deepflywheel.pressay';

const channels = [
  { client: 'pressay-macos', policyKind: 'pressay-macos', downloadUrl: desktopOrApkDownload },
  { client: 'pressay-windows', policyKind: 'pressay-windows', downloadUrl: desktopOrApkDownload },
  { client: 'pressay-ios', policyKind: 'pressay-ios', downloadUrl: appStoreDownload },
  {
    client: 'pressay-android-play',
    policyKind: 'pressay-android-play',
    downloadUrl: playStoreDownload,
  },
  {
    client: 'pressay-android-direct',
    policyKind: 'pressay-android-direct',
    downloadUrl: desktopOrApkDownload,
  },
  {
    client: 'pressay-android',
    policyKind: 'pressay-android-direct',
    downloadUrl: desktopOrApkDownload,
  },
  { client: 'pressay-harmony', policyKind: 'pressay-harmony', downloadUrl: desktopOrApkDownload },
];

it.each(channels)(
  '[client-policy.below-minimum-rejected] $client/0.9.0 可读取升级策略，业务请求返回 403',
  async ({ client, policyKind, downloadUrl }) => {
    const { app, readPolicy, businessHandler } = createPolicyApp(versionLines);
    const headers = { 'x-df-client': `${client}/0.9.0` };

    const policy = await app.inject({ url: '/api/client-policy', headers });

    expect(policy.statusCode).toBe(200);
    expect(policy.json()).toEqual({ ...versionLines, status: 'unsupported', downloadUrl });
    expect(readPolicy).toHaveBeenLastCalledWith(policyKind);

    const business = await app.inject({ url: '/api/v1/probe', headers });

    expect(business.statusCode).toBe(403);
    expect(business.json()).toMatchObject({ code: 'client_unsupported' });
    expect(businessHandler).not.toHaveBeenCalled();
  },
);

it.each(channels)(
  '$client/1.0.1 到达最低版本，提示升级并允许业务请求',
  async ({ client, policyKind, downloadUrl }) => {
    const { app, readPolicy, businessHandler } = createPolicyApp(versionLines);
    const headers = { 'x-df-client': `${client}/1.0.1` };

    const policy = await app.inject({ url: '/api/client-policy', headers });

    expect(policy.statusCode).toBe(200);
    expect(policy.json()).toEqual({ ...versionLines, status: 'deprecated', downloadUrl });
    expect(readPolicy).toHaveBeenLastCalledWith(policyKind);

    const business = await app.inject({ url: '/api/v1/probe', headers });

    expect(business.statusCode).toBe(200);
    expect(businessHandler).toHaveBeenCalledOnce();
  },
);

it.each(channels)(
  '$client/1.1.0 到达推荐版本，正常支持并允许业务请求',
  async ({ client, policyKind, downloadUrl }) => {
    const { app, readPolicy, businessHandler } = createPolicyApp(versionLines);
    const headers = { 'x-df-client': `${client}/1.1.0` };

    const policy = await app.inject({ url: '/api/client-policy', headers });

    expect(policy.statusCode).toBe(200);
    expect(policy.json()).toEqual({ ...versionLines, status: 'supported', downloadUrl });
    expect(readPolicy).toHaveBeenLastCalledWith(policyKind);

    const business = await app.inject({ url: '/api/v1/probe', headers });

    expect(business.statusCode).toBe(200);
    expect(businessHandler).toHaveBeenCalledOnce();
  },
);
