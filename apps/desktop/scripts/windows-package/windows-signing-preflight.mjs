#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { openWindowsHost } from '../../../../scripts/toolchain/scripts/windows-host/channel.mjs';
import {
  encodePowerShell,
  POWERSHELL_BASE_ARGS,
  POWERSHELL_EXECUTABLE,
  POWERSHELL_X86_EXECUTABLE,
} from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';

export const windowsCertificateSubject = 'Beijing Deep Flywheel Technology Development Co., Ltd.';

function quotePowershell(value) {
  return value.replaceAll("'", "''");
}

/**
 * Native PowerShell cannot be installed on Windows ARM64 using SimplySign's x64 CSP/KSP, while the x86 provider works with desktop apps.
 * Install together; x86 PowerShell is also available on x64 Windows, ensuring that the private key probe remains within the process architecture supported by the provider.
 * The execution environment starting from macOS (Parallels Host or remote machine) uses x86 PowerShell exclusively.
 */
function signingPowershellExecutable() {
  if (process.env['PRESSAY_WINDOWS_POWERSHELL']) return process.env['PRESSAY_WINDOWS_POWERSHELL'];
  return process.platform === 'darwin' || process.arch === 'arm64'
    ? POWERSHELL_X86_EXECUTABLE
    : POWERSHELL_EXECUTABLE;
}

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

async function runPowershell(script) {
  const executable = signingPowershellExecutable();
  if (process.platform === 'win32') {
    return execFileSync(
      executable,
      [...POWERSHELL_BASE_ARGS, '-EncodedCommand', encodePowerShell(script)],
      { encoding: 'utf8' },
    );
  }
  const session = await windowsHostSession();
  const result = await session.powershell(script, { executable, timeoutMs: 120_000 });
  if (result.timedOut || result.status !== 0) {
    throw new Error(
      `无法在 ${session.label} 的 Windows 用户会话中执行签名探针；请确认执行机可达且用户已登录\n${result.output}`,
    );
  }
  return result.stdout;
}

async function runCertificateQuery() {
  const expectedSubject =
    process.env['PRESSAY_WINDOWS_CERTIFICATE_SUBJECT'] ?? windowsCertificateSubject;
  const requestedThumbprint = (process.env['PRESSAY_WINDOWS_CERTIFICATE_SHA1'] ?? '').toUpperCase();
  const script = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$expectedSubject = '${quotePowershell(expectedSubject)}'
$requestedThumbprint = '${quotePowershell(requestedThumbprint)}'
$now = Get-Date
$certificates = @(
  Get-ChildItem Cert:\\CurrentUser\\My -CodeSigningCert |
    Where-Object {
      $_.Subject.Contains($expectedSubject) -and
      $_.NotBefore -le $now -and
      $_.NotAfter -gt $now -and
      ($requestedThumbprint.Length -eq 0 -or $_.Thumbprint -eq $requestedThumbprint)
    } |
    ForEach-Object {
      [PSCustomObject]@{
        subject = $_.Subject
        thumbprint = $_.Thumbprint
        notAfter = $_.NotAfter.ToUniversalTime().ToString('o')
        hasPrivateKey = $_.HasPrivateKey
        publicKeyAlgorithm = $_.PublicKey.Oid.FriendlyName
        enhancedKeyUsages = @($_.EnhancedKeyUsageList | ForEach-Object FriendlyName)
      }
    }
)
$result = [PSCustomObject]@{
  simplySignRunning = [bool](Get-Process SimplySignDesktop -ErrorAction SilentlyContinue)
  certificates = $certificates
}
Write-Output 'PRESSAY_SIGNING_JSON_BEGIN'
$result | ConvertTo-Json -Compress -Depth 5
Write-Output 'PRESSAY_SIGNING_JSON_END'
`;
  return runPowershell(script);
}

/**
 * Private Key Availability Probe: Actually signs 3 bytes with the private key.
 *
 * The visibility of a certificate in the certificate store and the availability of the private key are two different things: SimplySign sessions expire after their duration.
 * Certificate check shows everything is normal, but sightool reports "No certificates were found" — 2026-08-08
 * It failed after ten minutes of full build. Culture does not matter (no parsing of localized certutil text).
 * When the session expires, CSP directly throws an exception, with a conclusion reached within a few seconds.
 */
export async function assertPrivateKeyUsable(thumbprint) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$cert = Get-Item ('Cert:\\CurrentUser\\My\\' + '${quotePowershell(thumbprint)}')`,
    '$rsa = [System.Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)',
    '$null = $rsa.SignData([byte[]](1,2,3), [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)',
    "Write-Output 'PRESSAY_KEY_PROBE_OK'",
  ].join('\n');
  let output = '';
  try {
    output = await runPowershell(script);
  } catch (error) {
    throw new Error(
      'SimplySign 私钥不可用（会话失效或 Provider 初始化失败）。请确认 Windows 执行机中的 ' +
        'SimplySign Desktop 已连接虚拟卡后重试。',
      { cause: error },
    );
  }
  if (!output.includes('PRESSAY_KEY_PROBE_OK')) {
    throw new Error('SimplySign 私钥探针没有返回成功标记。请重连 SimplySign 后重试。');
  }
}

function parseQueryOutput(output) {
  const match = /PRESSAY_SIGNING_JSON_BEGIN\r?\n([\s\S]*?)\r?\nPRESSAY_SIGNING_JSON_END/.exec(
    output,
  );
  if (!match) throw new Error('Windows 签名预检没有返回可解析的证书信息');
  return JSON.parse(match[1]);
}

export async function resolveWindowsSigningCertificate() {
  const expectedSubject =
    process.env['PRESSAY_WINDOWS_CERTIFICATE_SUBJECT'] ?? windowsCertificateSubject;
  const result = parseQueryOutput(await runCertificateQuery());
  const certificates = Array.isArray(result.certificates)
    ? result.certificates
    : result.certificates
      ? [result.certificates]
      : [];

  if (!result.simplySignRunning || certificates.length === 0) {
    throw new Error(
      'SimplySign 会话或公司代码签名证书不可用。请在 Windows 中打开 SimplySign Desktop，使用签名账号与手机 Token 登录后重试',
    );
  }
  if (certificates.length !== 1) {
    throw new Error(
      `找到 ${certificates.length} 张有效的公司代码签名证书；请设置 PRESSAY_WINDOWS_CERTIFICATE_SHA1 明确选择一张`,
    );
  }

  const certificate = certificates[0];
  if (!certificate.hasPrivateKey) throw new Error('代码签名证书没有可用私钥');
  if (!/RSA/i.test(certificate.publicKeyAlgorithm ?? '')) {
    throw new Error(`代码签名证书必须是 RSA，当前为 ${certificate.publicKeyAlgorithm || '未知'}`);
  }
  if (!/^[A-F0-9]{40}$/.test(certificate.thumbprint ?? '')) {
    throw new Error('代码签名证书指纹格式无效');
  }
  if (!certificate.subject.includes(expectedSubject)) {
    throw new Error(`代码签名证书主体不属于公司：${certificate.subject}`);
  }

  // Certificate visibility does not equal private key availability: Pre-check must actually be performed with the private key once (within a few seconds).
  // Otherwise, the SimplySign session will not be exposed on the signtool until after the full build is completed.
  await assertPrivateKeyUsable(certificate.thumbprint);

  process.stdout.write(
    `Windows 签名证书：${certificate.subject}\n` +
      `  SHA-1 ${certificate.thumbprint}\n` +
      `  有效期至 ${certificate.notAfter}\n` +
      '  私钥探针：通过\n',
  );
  return certificate;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await resolveWindowsSigningCertificate();
}
