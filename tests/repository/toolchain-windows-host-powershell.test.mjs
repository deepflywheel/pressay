import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertShellNeutralTokens,
  encodePowerShell,
  filePowerShellArgs,
  inlinePowerShellArgs,
  isShellNeutralToken,
  POWERSHELL_INLINE_LIMIT,
  powerShellFileSource,
  powerShellQuote,
  scpPath,
  windowsJoin,
  withUtf8Console,
} from '../../scripts/toolchain/scripts/windows-host/powershell.mjs';

test('内联脚本以 UTF-16LE base64 传递，且总是先切 UTF-8 控制台', () => {
  const script = "Write-Output '你好'";
  const args = inlinePowerShellArgs(withUtf8Console(script));
  assert.deepEqual(args.slice(0, 4), [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
  ]);
  assert.equal(args[4], '-EncodedCommand');
  const decoded = Buffer.from(args[5], 'base64').toString('utf16le');
  assert.match(
    decoded,
    /^\$ErrorActionPreference = 'Stop'\n\$ProgressPreference = 'SilentlyContinue'\n\[Console\]::OutputEncoding = \[Text\.Encoding\]::UTF8\n/u,
  );
  assert.ok(decoded.endsWith(script));
  assert.equal(encodePowerShell('a'), Buffer.from('a', 'utf16le').toString('base64'));
});

test('base64 与不含空格的路径都是 shell 中立片段，空格与引号不是', () => {
  for (const token of [
    'powershell.exe',
    '-EncodedCommand',
    'QQBiAGMA==',
    'D:\\dev\\x\\exec-001.ps1',
    'C:/x/y+z',
  ]) {
    assert.ok(isShellNeutralToken(token), token);
  }
  for (const token of ['a b', "it's", 'x"y', '$env:TEMP', 'a;b', 'a|b', '', 'x&y']) {
    assert.equal(isShellNeutralToken(token), false, token);
  }
  assert.throws(() => assertShellNeutralTokens(['ok', 'not ok']), /无法中立传递/u);
  assert.deepEqual(filePowerShellArgs('D:\\x\\a.ps1').at(-2), '-File');
});

test('内联上限低于 cmd 命令行上限', () => {
  assert.ok(POWERSHELL_INLINE_LIMIT < 8191);
  assert.ok(POWERSHELL_INLINE_LIMIT >= 4000);
});

test('执行机路径拼接只走反斜杠，拒绝 .. 逃逸', () => {
  assert.equal(
    windowsJoin('D:\\dev\\gate\\', 'desktop/scripts', 'x.mjs'),
    'D:\\dev\\gate\\desktop\\scripts\\x.mjs',
  );
  assert.equal(windowsJoin('\\\\Mac\\Home\\Documents\\a', 'b'), '\\\\Mac\\Home\\Documents\\a\\b');
  assert.equal(windowsJoin('D:\\root'), 'D:\\root');
  assert.throws(() => windowsJoin('D:\\root', '..\\etc'), /不得含/u);
  assert.equal(scpPath('D:\\dev\\gate\\x.txt'), 'D:/dev/gate/x.txt');
});

test('PowerShell 引号转义与 .ps1 BOM', () => {
  assert.equal(powerShellQuote("it's"), "'it''s'");
  assert.equal(powerShellFileSource('x').charCodeAt(0), 0xfeff);
});
