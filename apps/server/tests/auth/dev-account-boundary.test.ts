import { describe, expect, it } from 'vitest';

import {
  isPressayDevTestAccountEmail,
  resolvePressayDevTestAccountOtp,
} from '../../src/modules/auth/dev-account.js';

describe('公司 Development 测试账号边界', () => {
  it('仅在明确 development 且无否决信号时启用', () => {
    const development = { NODE_ENV: 'development' as const };

    expect(isPressayDevTestAccountEmail(' DEV@DF.TEST ', development)).toBe(true);
    expect(resolvePressayDevTestAccountOtp('dev@df.test', development)).toBe('123456');
    expect(resolvePressayDevTestAccountOtp(' BILLING@DF.TEST ', development)).toBe('123456');
    expect(isPressayDevTestAccountEmail('billing@df.test', development)).toBe(false);
  });

  it('production、staging、未知或冲突信号一律禁用固定凭据', () => {
    expect(
      resolvePressayDevTestAccountOtp('billing@df.test', { NODE_ENV: 'production' }),
    ).toBeNull();
    expect(
      resolvePressayDevTestAccountOtp('billing@df.test', {
        NODE_ENV: 'development',
        DF_ENVIRONMENT: 'staging',
      }),
    ).toBeNull();
    expect(resolvePressayDevTestAccountOtp('dev@df.test', { NODE_ENV: 'production' })).toBeNull();
    expect(
      resolvePressayDevTestAccountOtp('dev@df.test', {
        NODE_ENV: 'development',
        DF_ENVIRONMENT: 'staging',
      }),
    ).toBeNull();
    expect(
      resolvePressayDevTestAccountOtp('dev@df.test', {
        NODE_ENV: 'test',
      }),
    ).toBeNull();
    expect(
      resolvePressayDevTestAccountOtp('dev@df.test', {
        NODE_ENV: 'development',
        RUN_MODE: 'production',
      }),
    ).toBeNull();
  });
});
