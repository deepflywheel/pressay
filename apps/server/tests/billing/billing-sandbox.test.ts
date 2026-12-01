import { describe, expect, it } from 'vitest';

import { sandboxOptions } from '../../scripts/billing-sandbox.mjs';

const sandbox = {
  PRESSAY_STRIPE_ENVIRONMENT: 'sandbox',
  PRESSAY_STRIPE_SECRET_KEY: 'sk_test_fixture',
  PRESSAY_STRIPE_ACCOUNT_ID: 'acct_fixture',
};

describe('Sandbox 环境隔离', () => {
  it('显式 Sandbox 和测试凭据允许执行验证命令', () => {
    const options = sandboxOptions(sandbox, ['--verify']);

    expect(options.mode).toBe('verify');
  });

  it('显式 Sandbox 和测试凭据允许配置 Portal', () => {
    const options = sandboxOptions(sandbox, ['--configure-portal']);

    expect(options.mode).toBe('configure-portal');
  });

  it('Stripe Live 环境拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, PRESSAY_STRIPE_ENVIRONMENT: 'live' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('Stripe 环境未指定时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, PRESSAY_STRIPE_ENVIRONMENT: '' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('使用 Stripe Live 密钥时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, PRESSAY_STRIPE_SECRET_KEY: 'sk_live_fixture' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('NODE_ENV 指向生产时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, NODE_ENV: 'production' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('DF_ENVIRONMENT 指向生产时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, DF_ENVIRONMENT: 'production' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('RUN_MODE 指向生产时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, RUN_MODE: 'prod' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('CN Realm 拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, DF_REALM: 'cn' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });

  it('缺少 Stripe 账户时拒绝验证和配置 Portal', () => {
    const environment = { ...sandbox, PRESSAY_STRIPE_ACCOUNT_ID: '' };

    expect(() => sandboxOptions(environment, ['--verify'])).toThrow();
    expect(() => sandboxOptions(environment, ['--configure-portal'])).toThrow();
  });
});

it('Sandbox 验证接受测试 Restricted key', () => {
  const options = sandboxOptions({ ...sandbox, PRESSAY_STRIPE_SECRET_KEY: 'rk_test_fixture' }, [
    '--verify',
  ]);

  expect(options.config.secretKey).toBe('rk_test_fixture');
});

it('Sandbox 验证拒绝 Live Restricted key', () => {
  expect(() =>
    sandboxOptions({ ...sandbox, PRESSAY_STRIPE_SECRET_KEY: 'rk_live_fixture' }, ['--verify']),
  ).toThrow();
});

it.each([
  { name: '没有动作', args: [] },
  { name: '创建资源时没有指定税码', args: ['--provision'] },
  { name: '同时验证和探测', args: ['--verify', '--probe'] },
  { name: '税码参数没有值', args: ['--provision', '--tax-code'] },
  { name: '只有强制参数', args: ['--force'] },
  { name: '指定了不支持的税码', args: ['--provision', '--tax-code', 'txcd_10103100'] },
])('billing-sandbox-explicit-action: $name 时拒绝执行', ({ args }) => {
  expect(() => sandboxOptions(sandbox, args)).toThrow();
});

it('显式提供受支持的税码时允许创建资源', () => {
  const options = sandboxOptions(sandbox, ['--provision', '--tax-code', 'txcd_10105003']);

  expect(options).toMatchObject({ mode: 'provision', taxCode: 'txcd_10105003' });
});

it('默认 Sandbox 探测使用关闭 Alipay 自动续费的配置', () => {
  const options = sandboxOptions(sandbox, ['--probe']);

  expect(options.config.alipayRecurringEnabled).toBe(false);
});
