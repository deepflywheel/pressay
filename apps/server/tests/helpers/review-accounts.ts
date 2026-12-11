// For integration testing in production mode, all values are fictional credentials.
export const reviewTestCodes = {
  PRESSAY_IOS_REVIEW_OTP: '024681',
  PRESSAY_PLAY_REVIEW_OTP: '135790',
  PRESSAY_STORE_REVIEW_HARMONYOS_OTP: '097531',
};

export const reviewTestEmails = {
  PRESSAY_IOS_REVIEW_EMAIL: 'ios-review@example.test',
  PRESSAY_PLAY_REVIEW_EMAIL: 'play-review@example.test',
  PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL: 'harmonyos-review@example.test',
};

export const productionWithoutReviewFixture = {
  NODE_ENV: 'production',
  DF_ENVIRONMENT: 'production',
  DATABASE_URL: 'postgres://fixture:fixture@127.0.0.1:5432/fixture',
  AUTH_SESSION_SIGNING_KEY: 'review-test-signing-key'.repeat(2),
  DF_MAIL_PROVIDER: 'resend',
  DF_MAIL_FROM: 'Pressay <message@notify.example.test>',
  DF_MAIL_RESEND_API_KEY: 're_test',
  DF_LLM_PROVIDER: 'bailian',
  DF_LLM_MODEL: 'qwen-plus',
  DF_LLM_API_KEY: 'fixture',
  DF_SPEECH_SONIOX_API_KEY: 'fixture',
} as const;

export const reviewProductionFixture = {
  ...productionWithoutReviewFixture,
  ...reviewTestCodes,
  ...reviewTestEmails,
} as const;
