import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';

import { resetServerEnvForTests } from '../../../src/config/env.js';

import {
  ORIGIN_VERIFY_HEADER,
  PRODUCTION_TRUSTED_PROXY_HOPS,
  clientAddress,
  resolveClientAddress,
} from '../../../src/platform/http/client-address.js';

const KEY = 'k'.repeat(40);

describe('访客地址解析', () => {
  it('Fastify 适配器从请求头与服务端配置读取校验信息，拒绝伪造源站头', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('DF_CLOUDFRONT_ORIGIN_VERIFY_KEY', KEY);
    resetServerEnvForTests();
    const app = Fastify({ trustProxy: PRODUCTION_TRUSTED_PROXY_HOPS });
    app.get('/ip', async (request) => ({ ip: clientAddress(request) }));
    try {
      for (const [originVerify, expectedIp] of [
        [KEY, '198.51.100.9'],
        ['forged', '130.176.1.1'],
      ]) {
        const response = await app.inject({
          url: '/ip',
          remoteAddress: '10.0.1.20',
          headers: {
            'x-forwarded-for': '6.6.6.6, 198.51.100.9, 130.176.1.1',
            [ORIGIN_VERIFY_HEADER]: originVerify,
          },
        });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ ip: expectedIp });
      }
    } finally {
      await app.close();
      vi.unstubAllEnvs();
      resetServerEnvForTests();
    }
  });

  it('生产只信任一跳：伪造的 X-Forwarded-For 首项不改变 request.ip', async () => {
    const app = Fastify({ trustProxy: PRODUCTION_TRUSTED_PROXY_HOPS });
    app.get('/ip', async (request) => ({ ip: request.ip }));
    const response = await app.inject({
      url: '/ip',
      remoteAddress: '10.0.1.20',
      headers: { 'x-forwarded-for': '6.6.6.6, 203.0.113.7' },
    });

    expect(response.json()).toEqual({ ip: '203.0.113.7' });
    await app.close();
  });

  it('源站校验头一致时取倒数第二项，即 CloudFront 追加的访客地址', () => {
    expect(
      resolveClientAddress({
        ip: '130.176.1.1',
        forwardedFor: '6.6.6.6, 198.51.100.9, 130.176.1.1',
        originVerify: KEY,
        originVerifyKey: KEY,
      }),
    ).toBe('198.51.100.9');
    expect(
      resolveClientAddress({
        ip: '130.176.1.1',
        forwardedFor: ['198.51.100.9', '130.176.1.1'],
        originVerify: KEY,
        originVerifyKey: KEY,
      }),
    ).toBe('198.51.100.9');
  });

  it('校验头缺失、不一致、重复或未配置密钥时按直连处理', () => {
    const base = { ip: '203.0.113.7', forwardedFor: '6.6.6.6, 203.0.113.7' };

    expect(resolveClientAddress({ ...base, originVerify: undefined, originVerifyKey: KEY })).toBe(
      '203.0.113.7',
    );
    expect(
      resolveClientAddress({ ...base, originVerify: 'x'.repeat(40), originVerifyKey: KEY }),
    ).toBe('203.0.113.7');
    expect(resolveClientAddress({ ...base, originVerify: 'short', originVerifyKey: KEY })).toBe(
      '203.0.113.7',
    );
    expect(resolveClientAddress({ ...base, originVerify: [KEY, KEY], originVerifyKey: KEY })).toBe(
      '203.0.113.7',
    );
    expect(resolveClientAddress({ ...base, originVerify: KEY, originVerifyKey: undefined })).toBe(
      '203.0.113.7',
    );
  });

  it('校验通过但只有一跳时退回 request.ip', () => {
    expect(
      resolveClientAddress({
        ip: '130.176.1.1',
        forwardedFor: '130.176.1.1',
        originVerify: KEY,
        originVerifyKey: KEY,
      }),
    ).toBe('130.176.1.1');
    expect(ORIGIN_VERIFY_HEADER).toBe('x-df-origin-verify');
  });
});
