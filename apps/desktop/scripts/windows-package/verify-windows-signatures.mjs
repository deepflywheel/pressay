#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { encodePowerShell } from '../../../../scripts/toolchain/scripts/windows-host/powershell.mjs';
import {
  assertCurrentWindowsPackage,
  packageRoot,
  windowsInstaller,
} from './windows-package-provenance.mjs';
import { resolveLocalSignTool } from './windows-signtool.mjs';

const expectedSigner = 'Beijing Deep Flywheel Technology Development Co., Ltd.';
export const MICROSOFT_REDISTRIBUTABLE_SIGNER = 'Microsoft Windows';
const unpackedTargets = [
  { architecture: 'x64', directory: path.join(packageRoot, 'win-unpacked'), machine: 0x8664 },
  {
    architecture: 'arm64',
    directory: path.join(packageRoot, 'win-arm64-unpacked'),
    machine: 0xaa64,
  },
];
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

/**
 * The official Windows product performs native signature verification: checked one by one using the Windows native trust library.
 * Host no longer performs channel round-trip authentication.
 */
if (isMain) {
  if (process.platform !== 'win32') {
    throw new Error('正式 Windows 签名在 Windows 执行机本机验证；宿主入口是 package-windows.mjs');
  }
  assertCurrentWindowsPackage();

  if (!existsSync(windowsInstaller)) throw new Error(`找不到 Windows 安装包：${windowsInstaller}`);
  for (const target of unpackedTargets) {
    if (!existsSync(target.directory)) {
      throw new Error(`缺少 ${target.directory}；Universal 包必须同时来自 x64 与 ARM64 构建`);
    }
    for (const relative of [
      'Pressay.exe',
      'resources/native/pressay-windows-helper.exe',
      'resources/native/pressay-opusenc.dll',
    ]) {
      assertPeArchitecture(path.join(target.directory, relative), target);
    }
  }

  const binaries = [
    windowsInstaller,
    ...unpackedTargets.flatMap((target) => walkPeFiles(target.directory)),
  ].sort();
  if (binaries.length < 2) throw new Error('win-unpacked 中没有可验证的 PE 文件');

  const signTool = await resolveLocalSignTool();
  let microsoft = 0;
  for (const binary of binaries) {
    const signer = assessWindowsSignature(binary, readAuthenticodeSignature(binary), (file) =>
      verifyEmbeddedSignature(signTool, file),
    );
    if (signer === MICROSOFT_REDISTRIBUTABLE_SIGNER) microsoft += 1;
    process.stdout.write(`  ✓ ${path.relative(packageRoot, binary)} — ${signer}\n`);
  }
  process.stdout.write(
    `[pressay] Windows Authenticode 验证通过（${binaries.length} 个文件，其中微软再分发组件 ${microsoft} 个）\n`,
  );
}

function walkPeFiles(directory) {
  const result = [];
  for (const entry of readdirSync(directory)) {
    const target = path.join(directory, entry);
    if (statSync(target).isDirectory()) result.push(...walkPeFiles(target));
    else if (/\.(?:dll|exe)$/i.test(entry)) result.push(target);
  }
  return result;
}

function assertPeArchitecture(binary, target) {
  if (!existsSync(binary)) throw new Error(`${target.architecture} 构建缺少 ${binary}`);
  const bytes = readFileSync(binary);
  if (bytes.length < 0x40 || bytes.toString('ascii', 0, 2) !== 'MZ') {
    throw new Error(`${binary} 不是 Windows PE 文件`);
  }
  const peOffset = bytes.readUInt32LE(0x3c);
  if (peOffset + 6 > bytes.length || bytes.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0') {
    throw new Error(`${binary} 的 PE 头无效`);
  }
  const machine = bytes.readUInt16LE(peOffset + 4);
  if (machine !== target.machine) {
    throw new Error(
      `${binary} 不是 ${target.architecture} PE（machine=0x${machine.toString(16)}）`,
    );
  }
}

function authenticodeScript(binary) {
  const escapedBinary = binary.replaceAll("'", "''");
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    `$signature = Get-AuthenticodeSignature -LiteralPath '${escapedBinary}'`,
    '$certificate = $signature.SignerCertificate',
    "Write-Output 'PRESSAY_SIGNATURE_JSON_BEGIN'",
    '[pscustomobject]@{ Status = [string]$signature.Status; SignatureType = [string]$signature.SignatureType; Subject = if ($null -eq $certificate) { "" } else { $certificate.Subject }; PublicKeyOid = if ($null -eq $certificate) { "" } else { $certificate.PublicKey.Oid.Value }; HasTimestamp = $null -ne $signature.TimeStamperCertificate } | ConvertTo-Json -Compress',
    "Write-Output 'PRESSAY_SIGNATURE_JSON_END'",
  ].join('; ');
}

export function isMicrosoftWindowsSigner(subject) {
  return (
    typeof subject === 'string' &&
    subject.startsWith('CN=Microsoft Windows, O=Microsoft Corporation')
  );
}

function readAuthenticodeSignature(binary) {
  const result = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-EncodedCommand',
      encodePowerShell(authenticodeScript(binary)),
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) throw commandError(binary, result);
  const match = /PRESSAY_SIGNATURE_JSON_BEGIN\r?\n([\s\S]*?)\r?\nPRESSAY_SIGNATURE_JSON_END/.exec(
    result.stdout,
  );
  if (!match) throw new Error(`无法解析 ${binary} 的 Windows Authenticode 验证结果`);
  return JSON.parse(match[1]);
}

/** signtool without /a only recognizes embedded signatures in files, without using the system Catalog. */
function verifyEmbeddedSignature(signTool, binary) {
  const result = spawnSync(signTool, ['verify', '/pa', binary], { encoding: 'utf8' });
  return result.status === 0 && result.stdout.includes('Successfully verified');
}

/**
 * Single PE signature verification; `verifyEmbedded` only used for Microsoft redistribution components.
 * The Get-AuthenticodeSignature on the execution host may first hit the system Catalog (SignatureType=Catalog).
 * And distribution to other machines relies solely on the embedded signature in the file, so Microsoft components are additionally verified using the signtool /pa to check the embedded signature.
 */
export function assessWindowsSignature(binary, signature, verifyEmbedded) {
  if (signature.Status !== 'Valid') {
    throw new Error(`${binary} 的 Authenticode 状态不是 Valid：${signature.Status || 'Unknown'}`);
  }
  // The Microsoft redistribution components in the Electron distribution package come with a Microsoft signature from the factory. The original signature is retained according to the desktop file.
  if (isMicrosoftWindowsSigner(signature.Subject)) {
    if (!verifyEmbedded(binary))
      throw new Error(`${binary} 的内嵌微软签名未通过 signtool verify /pa`);
    return MICROSOFT_REDISTRIBUTABLE_SIGNER;
  }
  if (signature.SignatureType !== 'Authenticode') {
    throw new Error(
      `${binary} 不是文件内嵌的 Authenticode 签名：${signature.SignatureType || 'Unknown'}`,
    );
  }
  if (signature.PublicKeyOid !== '1.2.840.113549.1.1.1') {
    throw new Error(`${binary} 没有使用 Smart App Control 支持的 RSA 签名证书`);
  }
  if (!signature.HasTimestamp) throw new Error(`${binary} 的 Authenticode 签名缺少可信时间戳`);
  return assertCompanySigner(binary, signature.Subject);
}

function assertCompanySigner(binary, subject) {
  if (!subject.includes(expectedSigner)) {
    throw new Error(`${binary} 的发布者不是公司可信身份：${subject || '无发布者'}`);
  }
  return subject;
}

function commandError(binary, result) {
  const detail = `${result.stderr ?? ''}\n${result.stdout ?? ''}`.trim();
  return new Error(`验证 ${binary} 失败${detail ? `：${detail}` : ''}`);
}
