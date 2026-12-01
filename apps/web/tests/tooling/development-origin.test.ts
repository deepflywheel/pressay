import { describe, expect, it } from 'vitest';
import { devServerOrigin } from '../../scripts/dev-server-origin.mjs';
import astroConfig from '../../astro.config.mjs';

describe('Web 开发 API Origin', () => {
  it('缺省按公司规范端口，显式worktree地址保留受限loopback端口', () => {
    expect(devServerOrigin({ NODE_ENV: 'development' })).toBe('http://127.0.0.1:10040');
    expect(devServerOrigin({ PRESSAY_SERVER_ORIGIN: 'http://127.0.0.1:23450' })).toBe(
      'http://127.0.0.1:23450',
    );
    expect(devServerOrigin({ PRESSAY_SERVER_ORIGIN: 'http://localhost:23450/' })).toBe(
      'http://localhost:23450',
    );
    expect(devServerOrigin({ PRESSAY_SERVER_ORIGIN: 'http://[::1]:23450' })).toBe(
      'http://[::1]:23450',
    );
  });
  it.each([
    'https://api.pressay.ai',
    'http://evil.test',
    'http://localhost.evil.test',
    'http://user:pass@127.0.0.1:23450',
    'http://127.0.0.1:23450/api',
    'http://127.0.0.1:23450?token=x',
    'http://127.0.0.1:23450#x',
    'invalid',
  ])('拒绝非Origin或外部来源 %s', (value) => {
    expect(() => devServerOrigin({ PRESSAY_SERVER_ORIGIN: value })).toThrow(
      'PRESSAY_SERVER_ORIGIN',
    );
  });
  it('Production不消费开发override，不能改变部署API目的地', () => {
    expect(
      devServerOrigin({ NODE_ENV: 'production', PRESSAY_SERVER_ORIGIN: 'http://evil.test' }),
    ).toBe('http://127.0.0.1:10040');
  });
});

describe('Pressay Web 开发 Origin', () => {
  it('pressay-rf-2026-09-22：Google 登录完成页可通过 127.0.0.1 连接开发站点', () => {
    expect(astroConfig.server?.host).toBe('127.0.0.1');
  });
});
