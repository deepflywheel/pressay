import { describe, expect, it } from 'vitest';
import { loadReviewAccounts } from '../../src/config/app-review.js';
import { loadServerEnv } from '../../src/config/env.js';
import {
  productionWithoutReviewFixture,
  reviewProductionFixture as production,
  reviewTestCodes,
  reviewTestEmails,
} from '../helpers/review-accounts.js';

describe('应用商店审核配置', () => {
  it('starts production with review sign-in and the review billing sandbox disabled when omitted', () => {
    const env = loadServerEnv(productionWithoutReviewFixture);
    expect(env.reviewAccounts.size).toBe(0);
    expect(env.storeBilling.reviewSandboxEnabled).toBe(false);
  });

  it('rejects each of the four settings on its own, including an empty assignment', () => {
    const settings = {
      PRESSAY_STORE_REVIEW_IOS_EMAIL: reviewTestEmails.PRESSAY_IOS_REVIEW_EMAIL,
      PRESSAY_STORE_REVIEW_IOS_OTP: reviewTestCodes.PRESSAY_IOS_REVIEW_OTP,
      PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL: reviewTestEmails.PRESSAY_PLAY_REVIEW_EMAIL,
      PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP: reviewTestCodes.PRESSAY_PLAY_REVIEW_OTP,
    };
    for (const [key, value] of Object.entries(settings)) {
      expect(() => loadServerEnv({ ...productionWithoutReviewFixture, [key]: value })).toThrow(
        /REVIEW_(EMAIL|OTP)/,
      );
      expect(() => loadServerEnv({ ...productionWithoutReviewFixture, [key]: '' })).toThrow(
        /REVIEW_(EMAIL|OTP)/,
      );
    }
  });

  it('生产身份仅有 iOS 与 Play，保留验证码的前导零', () => {
    const env = loadServerEnv(production);

    expect([...env.reviewAccounts]).toEqual([
      [reviewTestEmails.PRESSAY_IOS_REVIEW_EMAIL, reviewTestCodes.PRESSAY_IOS_REVIEW_OTP],
      [reviewTestEmails.PRESSAY_PLAY_REVIEW_EMAIL, reviewTestCodes.PRESSAY_PLAY_REVIEW_OTP],
    ]);
    expect(env.storeBilling.reviewSandboxEnabled).toBe(true);
  });

  it('每个平台的码都必填且必须是六位数字，两个码不能相同', () => {
    for (const key of Object.keys(reviewTestCodes)) {
      for (const value of [undefined, '', '12345', '1234567', 'review']) {
        expect(() => loadServerEnv({ ...production, [key]: value })).toThrow(key);
      }
    }

    expect(() =>
      loadServerEnv({ ...production, PRESSAY_PLAY_REVIEW_OTP: production.PRESSAY_IOS_REVIEW_OTP }),
    ).toThrow('必须不同');
  });

  it('审核邮箱必填、有效且归一化后互不相同', () => {
    for (const key of Object.keys(reviewTestEmails)) {
      for (const value of [undefined, '', 'invalid-address']) {
        expect(() => loadServerEnv({ ...production, [key]: value })).toThrow(key);
      }
    }
    expect(() =>
      loadServerEnv({
        ...production,
        PRESSAY_PLAY_REVIEW_EMAIL: ` ${production.PRESSAY_IOS_REVIEW_EMAIL.toUpperCase()} `,
      }),
    ).toThrow('审核邮箱必须不同');
  });

  it('开发和 Staging 均不启用生产审核身份', () => {
    for (const overrides of [
      { NODE_ENV: 'development' },
      { DF_ENVIRONMENT: 'staging' },
      { RUN_MODE: 'staging' },
    ]) {
      expect(loadReviewAccounts({ ...production, ...overrides }).size).toBe(0);
    }
  });
});
