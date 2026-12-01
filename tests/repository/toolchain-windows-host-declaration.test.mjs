import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';

import {
  declarationExample,
  missingDeclarationMessage,
  parseWindowsHostDeclaration,
  SHELL_NEUTRAL_WINDOWS_PATH,
  windowsHostLabel,
} from '../../scripts/toolchain/scripts/windows-host/declaration.mjs';

const directory = '/Users/dev/.config/deepflywheel/windows-host';

test('ssh 声明按字段推断 kind，并给出密钥、known_hosts 与端口默认值', () => {
  const declaration = parseWindowsHostDeclaration(
    JSON.stringify({
      host: '192.0.2.10',
      user: 'developer',
      stagingRoot: 'D:\\dev\\pressay-gate',
      repoRoot: 'D:\\dev\\deepflywheel',
    }),
    { directory },
  );
  assert.equal(declaration.kind, 'ssh');
  assert.equal(declaration.port, 22);
  assert.equal(declaration.identityFile, path.join(directory, 'id_ed25519'));
  assert.equal(declaration.knownHostsFile, path.join(directory, 'known_hosts'));
  assert.equal(declaration.stagingRoot, 'D:\\dev\\pressay-gate');
  assert.equal(declaration.repoRoot, 'D:\\dev\\deepflywheel');
  assert.equal(windowsHostLabel(declaration), 'SSH developer@192.0.2.10');
});

test('parallels 声明只需要 vm', () => {
  const declaration = parseWindowsHostDeclaration('{"vm":"Windows 11"}');
  assert.deepEqual(declaration, { kind: 'parallels', vm: 'Windows 11' });
  assert.equal(windowsHostLabel(declaration), 'Parallels 客机「Windows 11」');
});

test('显式 kind 必须与字段一致，host 与 vm 并存时无法推断', () => {
  assert.throws(
    () => parseWindowsHostDeclaration('{"host":"a","vm":"b","user":"u","stagingRoot":"D:\\\\x"}'),
    /恰好声明一个/u,
  );
  assert.throws(
    () => parseWindowsHostDeclaration('{"kind":"vmware","vm":"x"}'),
    /只能是 ssh 或 parallels/u,
  );
  assert.throws(
    () => parseWindowsHostDeclaration('{"kind":"parallels","host":"x"}'),
    /未知字段：host/u,
  );
});

test('未知字段与坏 JSON 都是声明无效，不得静默取默认值', () => {
  assert.throws(
    () =>
      parseWindowsHostDeclaration(
        JSON.stringify({
          host: 'h',
          user: 'u',
          stagingRoot: 'D:\\x',
          stagingroot: 'D:\\y',
        }),
      ),
    /未知字段：stagingroot/u,
  );
  assert.throws(() => parseWindowsHostDeclaration('{'), /不是有效 JSON/u);
  assert.throws(() => parseWindowsHostDeclaration('[]'), /必须是 JSON 对象/u);
});

test('stagingRoot 与 repoRoot 只接受 shell 中立的 Windows 绝对路径', () => {
  for (const bad of [
    'D:\\dev\\pressay gate',
    'D:/dev/x',
    '\\\\server\\share',
    'D:\\dev\\..\\x',
    'dev\\x',
  ]) {
    assert.throws(
      () => parseWindowsHostDeclaration(JSON.stringify({ host: 'h', user: 'u', stagingRoot: bad })),
      /stagingRoot/u,
      bad,
    );
  }
  assert.ok(SHELL_NEUTRAL_WINDOWS_PATH.test('C:\\Users\\dev\\gate-1.2_x'));
  assert.throws(
    () =>
      parseWindowsHostDeclaration(
        JSON.stringify({ host: 'h', user: 'u', stagingRoot: 'D:\\x', repoRoot: 'D:\\a b' }),
      ),
    /repoRoot/u,
  );
});

test('host 不得含空白，port 必须是合法端口，identityFile 相对路径按声明目录解析', () => {
  assert.throws(
    () =>
      parseWindowsHostDeclaration(JSON.stringify({ host: 'a b', user: 'u', stagingRoot: 'D:\\x' })),
    /host 不得含空白/u,
  );
  assert.throws(
    () =>
      parseWindowsHostDeclaration(
        JSON.stringify({ host: 'h', user: 'u', stagingRoot: 'D:\\x', port: 70000 }),
      ),
    /port 无效/u,
  );
  const declaration = parseWindowsHostDeclaration(
    JSON.stringify({
      host: 'h',
      user: 'u',
      stagingRoot: 'D:\\x',
      port: '2222',
      identityFile: 'keys/gate',
    }),
    { directory },
  );
  assert.equal(declaration.port, 2222);
  assert.equal(declaration.identityFile, path.join(directory, 'keys', 'gate'));
});

test('缺少声明时的提示同时给出两种形态的可粘贴样例', () => {
  const message = missingDeclarationMessage('/tmp/config.json');
  assert.match(message, /声明文件 \/tmp\/config\.json/u);
  assert.ok(message.includes(declarationExample('ssh')));
  assert.ok(message.includes(declarationExample('parallels')));
  assert.doesNotThrow(() => parseWindowsHostDeclaration(declarationExample('ssh')));
  assert.doesNotThrow(() => parseWindowsHostDeclaration(declarationExample('parallels')));
});
