import { reviewTestCodes, reviewTestEmails } from '../../helpers/review-accounts.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';

import { assertDatabaseTransport, loadServerEnv } from '../../../src/config/env.js';

const caDir = mkdtempSync(join(tmpdir(), 'pressay-db-ca-'));
const caFile = join(caDir, 'rds-global-bundle.pem');
writeFileSync(caFile, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n');

afterAll(() => {
  rmSync(caDir, { recursive: true, force: true });
});

const REMOTE = 'postgres://pressay:secret@fixture-db.abc.us-west-2.rds.amazonaws.com:5432/pressay';
const VERIFIED = `${REMOTE}?sslmode=verify-full&sslrootcert=${encodeURIComponent(caFile)}`;

const PRODUCTION_BASE = {
  NODE_ENV: 'production',
  ...reviewTestCodes,
  ...reviewTestEmails,
  AUTH_SESSION_SIGNING_KEY: 'a'.repeat(32),
  DF_REALM: 'global',
  DF_MAIL_PROVIDER: 'resend',
  DF_MAIL_FROM: 'Pressay <message@notify.example.test>',
  DF_MAIL_RESEND_API_KEY: 're_test',
  DF_MAIL_IDEMPOTENCY_DATABASE_FILE: join(caDir, 'mail-idempotency.sqlite'),
  DF_SPEECH_SONIOX_API_KEY: 'soniox-key',
  DF_LLM_PROVIDER: 'bailian',
  DF_LLM_MODEL: 'qwen-plus',
  DF_LLM_API_KEY: 'bailian-key',
};

describe('生产数据库连接的传输安全', () => {
  it('连非本机数据库缺 verify-full 或 CA 时拒绝启动', () => {
    expect(() => loadServerEnv({ ...PRODUCTION_BASE, DATABASE_URL: REMOTE })).toThrow(
      /verify-full/,
    );
    expect(() =>
      loadServerEnv({
        ...PRODUCTION_BASE,
        DATABASE_URL: `${REMOTE}?sslmode=require&sslrootcert=${caFile}`,
      }),
    ).toThrow(/verify-full/);
    expect(() =>
      loadServerEnv({ ...PRODUCTION_BASE, DATABASE_URL: `${REMOTE}?sslmode=verify-full` }),
    ).toThrow(/sslrootcert/);
    expect(loadServerEnv({ ...PRODUCTION_BASE, DATABASE_URL: VERIFIED }).databaseUrl).toBe(
      VERIFIED,
    );
  });

  it('显式配置的邮件幂等库走同一条规则', () => {
    expect(() =>
      loadServerEnv({
        ...PRODUCTION_BASE,
        DATABASE_URL: VERIFIED,
        DF_MAIL_IDEMPOTENCY_DATABASE_URL: REMOTE,
      }),
    ).toThrow(/DF_MAIL_IDEMPOTENCY_DATABASE_URL/);
  });

  it('本机回环与 unix socket 不要求 TLS；非生产不做此校验', () => {
    expect(() =>
      assertDatabaseTransport('DATABASE_URL', 'postgres://p:s@127.0.0.1:5432/pressay'),
    ).not.toThrow();
    expect(() =>
      assertDatabaseTransport('DATABASE_URL', 'postgres://p:s@localhost/pressay'),
    ).not.toThrow();
    expect(() =>
      assertDatabaseTransport('DATABASE_URL', 'postgres://p:s@[::1]:5432/pressay'),
    ).not.toThrow();
    expect(() =>
      assertDatabaseTransport('DATABASE_URL', 'postgres:///pressay?host=/var/run/postgresql'),
    ).not.toThrow();
    expect(() =>
      assertDatabaseTransport('DATABASE_URL', 'postgres:///pressay?host=evil.example'),
    ).toThrow(/verify-full/);
    expect(() => assertDatabaseTransport('DATABASE_URL', 'not a url')).toThrow(/合法/);
    expect(loadServerEnv({ NODE_ENV: 'development', DATABASE_URL: REMOTE }).databaseUrl).toBe(
      REMOTE,
    );
  });

  it('pg 按连接串启用证书校验并读入 CA 文件', () => {
    // Precondition for rules to apply to the connection string: pg actually reads sslmode and sslrootcert from the connection string, rather than silently ignoring them.
    const client = new pg.Client({ connectionString: VERIFIED });
    const ssl = (
      client as unknown as { ssl: { ca?: string; rejectUnauthorized?: boolean } | false }
    ).ssl;

    expect(ssl).not.toBe(false);
    if (ssl === false) return;

    expect(ssl.ca).toContain('BEGIN CERTIFICATE');
    expect(ssl.rejectUnauthorized).not.toBe(false);
  });
});
