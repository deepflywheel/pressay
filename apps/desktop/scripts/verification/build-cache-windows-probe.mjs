import { desktopArtifactsRelative } from '../desktop-artifacts.mjs';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';

if (process.platform !== 'win32') throw new Error('该 workload 只在 Windows 执行');
const base = process.argv[2],
  records = [];
const arm64 = process.env.PRESSAY_WINDOWS_NATIVE_ARM64 === '1';
const environments = {};
for (const checkout of ['a', 'b']) {
  const codeRoot = path.join(base, checkout);
  const { localEnvironment } = await import(
    pathToFileURL(path.join(codeRoot, 'scripts/runtime/local-environment.mjs'))
  );
  environments[checkout] = localEnvironment(process.env, codeRoot);
}

const run = (command, args, cwd, env) => {
  const start = performance.now();
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 600_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(`${command} failed: ${result.error ?? ''}\n${result.stdout}\n${result.stderr}`);
  return { seconds: (performance.now() - start) / 1000, output: result.stdout + result.stderr };
};
for (const [name, script, args] of [
  ['codec', 'build-recording-codec.mjs', []],
  ['helper', 'build-native-helper.mjs', ['--windows']],
]) {
  for (const [trial, checkout] of [
    ['populate', 'a'],
    ['hot', 'a'],
    ['restore', 'b'],
  ]) {
    const cwd = path.join(base, checkout, 'apps/desktop');
    const result = run(
      process.execPath,
      [path.join(cwd, 'scripts', 'native-build', script), ...args],
      cwd,
      environments[checkout],
    );
    assert.match(
      result.output,
      new RegExp(
        `\\[native-cache\\] ${trial === 'hot' ? 'materialized' : trial === 'restore' ? 'restored' : 'built'} ${name}`,
      ),
    );
    records.push({ name, trial, seconds: result.seconds });
    console.log(name, trial, result.seconds);
  }
}
const code =
  "import('../../scripts/toolchain/scripts/library-build.mjs').then(m=>m.runLibraryBuild()).then(result=>console.log('RESULT='+JSON.stringify(result)))";
for (const [trial, checkout] of [
  ['populate', 'a'],
  ['hot', 'a'],
  ['restore', 'b'],
]) {
  const cwd = path.join(base, checkout, 'packages/word-count');
  const result = run(
    process.execPath,
    ['--input-type=module', '-e', code],
    cwd,
    environments[checkout],
  );
  const record = JSON.parse(result.output.match(/RESULT=(.+)/u)[1]);
  assert.equal(record.cached, trial !== 'populate');
  assert.equal(record.materialized === true, trial === 'hot');
  run(
    process.execPath,
    ['--input-type=module', '-e', "await import('./dist/index.js')"],
    cwd,
    environments[checkout],
  );
  records.push({ name: 'word-count', trial, seconds: result.seconds });
}
// After actual recovery, the helper runs the original dual-architecture protocol, hooks, and injection contracts. It is not sufficient to rely solely on the existence of the PE file.
const desktop = path.join(base, 'b/apps/desktop');
const helper = run(
  process.execPath,
  [path.join(desktop, 'scripts/verification/windows-helper-probe.mjs')],
  desktop,
  { ...environments.b, PRESSAY_WINDOWS_NATIVE_ARM64: arm64 ? '1' : '' },
);
console.log(helper.output);
if (arm64) assert.match(helper.output, /arm64 \+ x64/u);
// The actual x64/ARM64 process of .NET loads the restored codec and calls the export function.
const smoke = path.join(base, 'codec-smoke');
fs.mkdirSync(smoke);
fs.writeFileSync(
  path.join(smoke, 'smoke.csproj'),
  '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework></PropertyGroup></Project>',
);
fs.writeFileSync(
  path.join(smoke, 'Program.cs'),
  `using System; using System.Runtime.InteropServices;
class P { [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate IntPtr Create();
[UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate void Destroy(IntPtr p);
static void Main(string[] args) { var lib=NativeLibrary.Load(args[0]);
var p=Marshal.GetDelegateForFunctionPointer<Create>(NativeLibrary.GetExport(lib,"ope_comments_create"))();
if(p==IntPtr.Zero)throw new Exception("codec allocation failed");
Marshal.GetDelegateForFunctionPointer<Destroy>(NativeLibrary.GetExport(lib,"ope_comments_destroy"))(p);
NativeLibrary.Free(lib); Console.WriteLine("codec-loaded"); } }`,
);
for (const arch of arm64 ? ['x64', 'arm64'] : ['x64']) {
  const output = path.join(smoke, arch);
  run(
    'dotnet',
    [
      'publish',
      path.join(smoke, 'smoke.csproj'),
      '-c',
      'Release',
      '-r',
      `win-${arch}`,
      '--self-contained',
      'true',
      '-o',
      output,
    ],
    smoke,
    environments.b,
  );
  const result = run(
    path.join(output, 'smoke.exe'),
    [
      path.join(
        desktop,
        desktopArtifactsRelative,
        `native/recording-codec/win-${arch}/pressay-opusenc.dll`,
      ),
    ],
    smoke,
    environments.b,
  );
  assert.match(result.output, /codec-loaded/u);
}
// The temporary storage area only contains the source code required for this round of workload; the registration of all components is the responsibility of the host's complete checkout structure.
const regression = run(
  process.execPath,
  [
    '--test',
    '--test-name-pattern=真实 Turbo',
    path.join(base, 'a/tests/repository/product-layout.test.mjs'),
  ],
  path.join(base, 'a'),
  environments.a,
);
console.log(regression.output);
fs.writeFileSync(
  path.join(base, 'report.json'),
  JSON.stringify(
    {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      records,
      helper: 'passed',
      helperArchitectures: arm64 ? ['arm64', 'x64'] : ['x64'],
      codecs: arm64 ? ['x64', 'arm64'] : ['x64'],
      regression: 'passed',
      status: 'passed',
    },
    null,
    2,
  ),
);
