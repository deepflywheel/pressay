import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import {
  spawnWithResourceLocks,
  assertResourceLockContext,
} from '../../../../scripts/toolchain/scripts/agent-delivery/resource-locks.mjs';

const file = fileURLToPath(import.meta.url),
  root = path.resolve(path.dirname(file), '../../../..');
if (!process.argv.includes('--locked')) {
  const result = spawnWithResourceLocks(process.execPath, [file, '--locked'], {
    cwd: root,
    resources: ['windows-host', 'worktree'],
  });
  process.exit(result.status ?? 1);
}
assertResourceLockContext(['windows-host', 'worktree'], root);
const output = path.join(root, 'artifacts/commands/verify/build-cache/windows-report.json');
fs.rmSync(output, { force: true });
const session = await openWindowsHost();
let staging;
try {
  await session.assertInteractiveSession();
  await session.assertStagingRoundTrip();
  staging = session.createStaging('df-build-cache');
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    { cwd: root, encoding: 'utf8' },
  ).split('\0');
  for (const file of files) {
    if (!file || file.endsWith('/CLAUDE.md') || file === 'CLAUDE.md') continue;
    if (
      !/^(?:apps|packages|scripts|config|tests|theme)\//u.test(file) &&
      ![
        '.gitignore',
        '.npmrc',
        '.nvmrc',
        '.product-root',
        'package.json',
        'pnpm-lock.yaml',
        'pnpm-workspace.yaml',
        'turbo.json',
        'repository.json',
      ].includes(file)
    )
      continue;
    const source = path.join(root, file);
    if (!fs.existsSync(source) || fs.lstatSync(source).isSymbolicLink()) continue;
    const target = staging.hostPath(`source/${file}`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  }
  await staging.push();
  const script = `
# cmd.exe cannot inherit a PATH that is too long. This acceptance check only focuses on cleaning up invalid and duplicate directories within the process.
if ($env:Path.Length -gt 8191) {
  $env:Path = @($env:Path -split ';' | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique) -join ';'
}
$base = Join-Path $env:SystemDrive ('dfbc' + [guid]::NewGuid().ToString('N').Substring(0,8))
try {
  New-Item -ItemType Directory -Path $base | Out-Null
  Copy-Item -LiteralPath ${powerShellQuote(staging.guestPath('source'))} -Destination (Join-Path $base 'a') -Recurse
  Copy-Item -LiteralPath (Join-Path $base 'a') -Destination (Join-Path $base 'b') -Recurse
  $env:TURBO_CACHE_DIR = Join-Path $base 'cache'
  foreach ($name in @('a','b')) {
    $repo = Join-Path $base $name
    & git -C $repo init --quiet
    if ($LASTEXITCODE -ne 0) { throw 'git init failed' }
    & node (Join-Path $repo 'scripts/runtime/product-command.mjs') install --ignore-scripts --skip-test-machine-prep
    if ($LASTEXITCODE -ne 0) { throw 'product install failed' }
  }
  $env:PRESSAY_WINDOWS_NATIVE_ARM64 = if ((Get-CimInstance Win32_Processor | Select-Object -First 1).Architecture -eq 12) { '1' } else { '' }
  & node (Join-Path $base 'a/apps/desktop/scripts/verification/build-cache-windows-probe.mjs') $base
  if ($LASTEXITCODE -ne 0) { throw 'cache workload failed' }
  $report = Join-Path $base 'report.json'
  Copy-Item -LiteralPath $report -Destination ${powerShellQuote(staging.guestPath('report.json'))}
} finally {
  if (Test-Path -LiteralPath $base) { Remove-Item -LiteralPath $base -Recurse -Force }
}`;
  await session.run(script, {
    label: 'Windows 构建缓存真实验证',
    interactive: true,
    echo: true,
    timeoutMs: 1_800_000,
  });
  fs.mkdirSync(path.dirname(output), { recursive: true });
  await staging.pull('report.json', output);
  console.log(`[build-cache] Windows 证据：${output}`);
} finally {
  try {
    if (staging) await staging.remove();
  } finally {
    await session.close();
  }
}
