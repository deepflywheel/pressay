import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertAwsAccess } from '../../scripts/toolchain/scripts/aws-access.mjs';

const server = { app: 'server', stage: 'dev', isPrivate: true };
const id = 'AWS_ACCESS_KEY_ID=ENC[AES256_GCM,fixture]';
const secret = 'AWS_SECRET_ACCESS_KEY=ENC[AES256_GCM,fixture]';
const pair = [id, secret].join('\n');
const launcher = fileURLToPath(
  new URL('../../scripts/toolchain/scripts/sops-env.mjs', import.meta.url),
);

test('Only the private development server accepts one encrypted AWS key pair', () => {
  assertAwsAccess(pair, server);
  for (const source of [
    '',
    id,
    secret,
    pair + '\n' + id,
    pair.replace('ENC[AES256_GCM,fixture]', 'plain'),
  ]) {
    assert.throws(() => assertAwsAccess(source, server), /credentials/);
  }
  for (const other of ['AWS_PROFILE', 'AWS_SESSION_TOKEN', 'AWS_BEARER_TOKEN_BEDROCK']) {
    assert.throws(() => assertAwsAccess(pair + '\n' + other + '=fixture', server), /credentials/);
  }
  for (const target of [{ stage: 'prod' }, { app: 'web' }, { isPrivate: false }]) {
    for (const source of [id, secret, pair, 'AWS_SESSION_TOKEN=fixture', 'PUBLIC_' + id]) {
      assert.throws(() => assertAwsAccess(source, { ...server, ...target }), /credentials/);
    }
    assertAwsAccess('NODE_ENV=fixture', { ...server, ...target });
  }
});

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'pressay-aws-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'env', 'server');
  mkdirSync(directory, { recursive: true });
  const write = (stage, source) =>
    writeFileSync(path.join(directory, stage + '.private.env'), source);
  const probe = path.join(root, 'probe.mjs');
  writeFileSync(
    probe,
    `
    import assert from 'node:assert/strict';
    const managed = process.argv[2] === 'managed';
    assert.equal(process.env.AWS_ACCESS_KEY_ID, managed ? 'server-id' : 'local-id');
    assert.equal(process.env.AWS_SECRET_ACCESS_KEY, managed ? 'server-secret' : 'local-secret');
    assert.equal(process.env.AWS_SESSION_TOKEN, managed ? undefined : 'local-token');
    assert.equal(process.env.AWS_PROFILE, managed ? undefined : 'local-profile');
  `,
  );
  const run = (action, app, stage, managed = true) =>
    spawnSync(
      process.execPath,
      [
        launcher,
        action,
        'pressay',
        app,
        stage,
        '--',
        process.execPath,
        probe,
        managed ? 'managed' : 'standalone',
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          DF_PRESSAY_PRIVATE_ROOT: managed ? root : undefined,
          DF_PRESSAY_PRIVATE_PATHS: '{}',
          PATH: root + path.delimiter + process.env.PATH,
          AWS_ACCESS_KEY_ID: 'local-id',
          AWS_SECRET_ACCESS_KEY: 'local-secret',
          AWS_SESSION_TOKEN: 'local-token',
          AWS_PROFILE: 'local-profile',
        },
      },
    );
  return { root, run, write };
}

test('The standalone development server retains its configured SDK credentials', (t) => {
  const result = fixture(t).run('run', 'server', 'dev', false);
  assert.equal(result.status, 0, result.stderr);
});

test('Managed launches reject mixed app sets, missing keys and production keys before SOPS', (t) => {
  const { write, run } = fixture(t);
  write('dev', pair);
  write('prod', pair);
  assert.match(run('run-set', 'web,server', 'dev').stderr, /separately/);
  assert.match(run('check', 'server', 'prod').stderr, /restricted/);
  write('dev', 'NODE_ENV=fixture');
  assert.match(run('run', 'server', 'dev').stderr, /Missing development server credentials/);
});

test(
  'Managed runs load only the server ENV without ambient AWS credentials',
  {
    skip: process.platform === 'win32',
  },
  (t) => {
    const { root, write, run } = fixture(t);
    write('dev', pair);
    // Stand in for exec-env, refusing any extra credential file or inherited AWS identity.
    writeFileSync(
      path.join(root, 'sops'),
      `#!/bin/sh
set -eu
test "$1" = exec-env
test "$2" = "\${0%/*}/env/server/dev.private.env"
test -z "\${AWS_ACCESS_KEY_ID-}\${AWS_SECRET_ACCESS_KEY-}\${AWS_SESSION_TOKEN-}\${AWS_PROFILE-}"
export AWS_ACCESS_KEY_ID=server-id AWS_SECRET_ACCESS_KEY=server-secret
exec /bin/sh -c "$3"
`,
      { mode: 0o700 },
    );
    for (const action of ['run', 'run-set']) {
      const result = run(action, 'server', 'dev');
      assert.equal(result.status, 0, result.stderr);
    }
  },
);
