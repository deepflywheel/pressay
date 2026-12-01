import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { resolvePersonalAwsAccess } from '../../scripts/toolchain/scripts/aws-access.mjs';

test('Pressay Dev 自动发现唯一的个人密文，多个候选要求明确指定，Prod 忽略', (t) => {
  const homeDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-aws-access-'));
  t.after(() => rmSync(homeDirectory, { recursive: true, force: true }));
  const resolve = (environment = {}, stage = 'dev') =>
    resolvePersonalAwsAccess({ environment, stage });
  assert.equal(resolve(), null);
  const directory = path.join(homeDirectory, 'aws');
  const configured = { DF_PRESSAY_AWS_ACCESS_DIRECTORY: directory };
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  assert.equal(resolve(), null);
  const cipher =
    'AWS_ACCESS_KEY_ID=ENC[AES256_GCM,fixture]\nAWS_SECRET_ACCESS_KEY=ENC[AES256_GCM,fixture]\nsops_age__list_0__map_recipient=fixture\n';
  const file = path.join(directory, 'member.env');
  writeFileSync(file, cipher, { mode: 0o600 });
  assert.equal(resolve(configured), file);
  assert.equal(resolve({ DF_PRESSAY_AWS_ACCESS_FILE: file }, 'prod'), null);
  writeFileSync(path.join(directory, 'other.env'), cipher, { mode: 0o600 });
  assert.throws(() => resolve(configured), /多份个人密文/);
  assert.equal(resolve({ DF_PRESSAY_AWS_ACCESS_FILE: file }), file);
  assert.throws(
    () => resolve({ DF_PRESSAY_AWS_ACCESS_FILE: path.join(directory, 'missing.env') }),
    /文件不存在/,
  );
});
