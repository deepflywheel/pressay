import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DF_DEV_TEST_ACCOUNT_EMAIL,
  DF_DEV_BILLING_TEST_ACCOUNT_EMAIL,
  DF_DEV_TEST_ACCOUNT_PHONE,
  DF_DEV_TEST_ACCOUNT_OTP,
  isDfDevTestAccountCredential,
  isDfDevTestAccountEmail,
  isDfDevTestAccountEnabled,
  resolveDfDevTestAccountOtp,
} from '../dist/esm/index.js';

test('exports the company dev identities', () => {
  assert.equal(DF_DEV_TEST_ACCOUNT_EMAIL, 'dev@df.test');
  assert.equal(DF_DEV_BILLING_TEST_ACCOUNT_EMAIL, 'billing@df.test');
  assert.equal(DF_DEV_TEST_ACCOUNT_PHONE, '19900000000');
  assert.equal(DF_DEV_TEST_ACCOUNT_OTP, '123456');
});

test('resolves only the national and E.164 dev phone in development', () => {
  for (const phone of ['19900000000', '+8619900000000', ' 19900000000 ']) {
    assert.equal(
      resolveDfDevTestAccountOtp({
        phone,
        signals: { runMode: 'development' },
      }),
      '123456',
    );
  }
  for (const phone of ['19900000001', '+119900000000', '8619900000000', '']) {
    assert.equal(
      resolveDfDevTestAccountOtp({
        phone,
        signals: { runMode: 'development' },
      }),
      null,
    );
  }
});

test('disables the dev phone for missing, unknown and conflicting mode signals', () => {
  for (const signals of [
    {},
    { runMode: 'production' },
    { runMode: 'staging' },
    { runMode: 'test' },
    { runMode: 'preview' },
    { runMode: 'development', nodeEnv: 'production' },
    { runMode: 'development', environment: 'staging' },
    { runMode: 'development', nodeEnv: 'test' },
  ]) {
    for (const phone of ['19900000000', '+8619900000000']) {
      assert.equal(resolveDfDevTestAccountOtp({ phone, signals }), null);
    }
  }
});

test('requires an explicit development signal', () => {
  assert.equal(isDfDevTestAccountEnabled({}), false);
  assert.equal(isDfDevTestAccountEnabled({ nodeEnv: 'test' }), false);
  assert.equal(isDfDevTestAccountEnabled({ runMode: 'development' }), true);
});

test('production and staging signals override development', () => {
  assert.equal(
    isDfDevTestAccountEnabled({
      runMode: 'development',
      nodeEnv: 'production',
    }),
    false,
  );
  assert.equal(
    isDfDevTestAccountEnabled({
      runMode: 'development',
      environment: 'staging',
    }),
    false,
  );
});

test('unknown or conflicting runtime signals fail closed', () => {
  assert.equal(isDfDevTestAccountEnabled({ runMode: 'development', nodeEnv: 'test' }), false);
  assert.equal(
    isDfDevTestAccountEnabled({ runMode: 'development', environment: 'preview' }),
    false,
  );
});

test('only resolves the exact normalized company dev email', () => {
  const signals = { runMode: 'development' };
  assert.equal(
    isDfDevTestAccountEmail({
      email: ' DEV@DF.TEST ',
      signals,
    }),
    true,
  );
  assert.equal(
    resolveDfDevTestAccountOtp({
      email: 'dev@df.test',
      signals,
    }),
    '123456',
  );
  assert.equal(
    resolveDfDevTestAccountOtp({
      email: 'other@deepflywheel.test',
      signals,
    }),
    null,
  );
});

test('matches only the exact dev credential pair in development', () => {
  const signals = { runMode: 'development' };
  assert.equal(
    isDfDevTestAccountCredential({
      email: ' DEV@DF.TEST ',
      otp: '123456',
      signals,
    }),
    true,
  );
  assert.equal(
    isDfDevTestAccountCredential({
      email: 'dev@df.test',
      otp: '654321',
      signals,
    }),
    false,
  );
  assert.equal(
    isDfDevTestAccountCredential({
      email: 'dev@df.test',
      otp: '123456',
      signals: { runMode: 'production' },
    }),
    false,
  );
});

test('requires an explicit opt-in for the billing identity', () => {
  const input = { email: ' BILLING@DF.TEST ', signals: { runMode: 'development' } };
  assert.equal(isDfDevTestAccountEmail(input), false);
  assert.equal(resolveDfDevTestAccountOtp(input), null);
  assert.equal(isDfDevTestAccountCredential({ ...input, otp: '123456' }), false);

  const optedIn = { ...input, allowBillingTestAccount: true };
  assert.equal(isDfDevTestAccountEmail(optedIn), true);
  assert.equal(resolveDfDevTestAccountOtp(optedIn), '123456');
  assert.equal(isDfDevTestAccountCredential({ ...optedIn, otp: '123456' }), true);
  assert.equal(isDfDevTestAccountCredential({ ...optedIn, otp: '654321' }), false);
  assert.equal(resolveDfDevTestAccountOtp({ ...optedIn, email: 'dev@df.test' }), '123456');
  assert.equal(resolveDfDevTestAccountOtp({ ...optedIn, email: 'other@df.test' }), null);
});

test('keeps the billing identity disabled without unambiguous Development signals', () => {
  for (const signals of [
    {},
    { runMode: 'production' },
    { runMode: 'staging' },
    { runMode: 'preview' },
    { runMode: 'development', environment: 'production' },
    { runMode: 'development', nodeEnv: 'staging' },
  ]) {
    const input = { email: 'billing@df.test', allowBillingTestAccount: true, signals };
    assert.equal(resolveDfDevTestAccountOtp(input), null);
    assert.equal(isDfDevTestAccountCredential({ ...input, otp: '123456' }), false);
  }
});
