import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync } from 'node:fs';
import path from 'node:path';

import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import { powerShellQuote } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import { resolveLocalSignTool, selectWindowsSignTool } from './windows-signtool.mjs';

/**
 * electron-builder calls sign once for each PE within the same process: the execution environment session enters only once.
 * When the process is finalized, it restores to the previous state. The session enters via package-windows-test.mjs, and what you see here must be in a ready state.
 */
let sessionPromise = null;
function windowsHostSession() {
  if (!sessionPromise) {
    sessionPromise = openWindowsHost();
    process.once('beforeExit', () => {
      sessionPromise.then((session) => session.close()).catch(() => {});
    });
  }
  return sessionPromise;
}

/**
 * The offline gate uses temporary code signing certificates that are valid for two days within the execution machine. They are completely different from the company's production certificates.
 * Separate, without a timestamp, and must never be included in the release directory; its only purpose is to verify the PE, NSIS, and source code build.
 * Installation/startup/uninstallation and tampering rejection behavior.
 */
export async function sign(configuration, packager) {
  const thumbprint = process.env['PRESSAY_WINDOWS_TEST_CERT_SHA1'];
  if (!/^[A-F0-9]{40}$/u.test(thumbprint ?? '')) {
    throw new Error('缺少离线 Windows 测试证书指纹；必须通过 package-windows-test.mjs 构建');
  }
  // Device Build Execution (the verification rules「Device Build Execution」): The certificate is located in the local certificate store.
  // Directly call the local signtool, instead of transporting each PE around.
  if (process.platform === 'win32') {
    execFileSync(
      await resolveLocalSignTool(packager),
      ['sign', '/fd', 'SHA256', '/sha1', thumbprint, configuration.path],
      {
        stdio: 'inherit',
      },
    );
    return;
  }
  const session = await windowsHostSession();
  const signTool = await selectWindowsSignTool(session, packager);
  const staging = session.createStaging('pressay-windows-test-sign');
  try {
    const fileName = path.basename(configuration.path);
    mkdirSync(staging.hostPath('payload'), { recursive: true });
    copyFileSync(configuration.path, staging.hostPath(`payload/${fileName}`));
    if (signTool.bundledDirectory) {
      cpSync(signTool.bundledDirectory, staging.hostPath('tool'), { recursive: true });
    }
    await staging.push();
    // The private key is only provided to the Windows local process; it is copied back to the temporary storage after the execution machine's TEMP is signed.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$ProgressPreference = 'SilentlyContinue'",
      "$work = Join-Path $env:TEMP ('pressay-offline-sign-' + [guid]::NewGuid().ToString('N'))",
      'New-Item -ItemType Directory -Path $work -Force | Out-Null',
      'try {',
      ...signTool.setupLines(staging.guestPath('tool')).map((line) => `  ${line}`),
      `  $source = ${powerShellQuote(staging.guestPath(`payload/${fileName}`))}`,
      `  $target = Join-Path $work ${powerShellQuote(fileName)}`,
      '  Copy-Item -LiteralPath $source -Destination $target -Force',
      `  & $tool sign /fd SHA256 /sha1 ${thumbprint} $target`,
      '  if ($LASTEXITCODE -ne 0) { throw "offline signtool failed:$LASTEXITCODE" }',
      '  Copy-Item -LiteralPath $target -Destination $source -Force',
      '} finally {',
      '  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue',
      '}',
      'exit 0',
    ].join('\n');
    await session.run(script, { label: `离线签名 ${fileName}`, timeoutMs: 120_000, echo: true });
    const signed = path.join(staging.hostRoot, 'signed.bin');
    await staging.pull(`payload/${fileName}`, signed);
    copyFileSync(signed, configuration.path);
  } finally {
    await staging.remove();
  }
}
