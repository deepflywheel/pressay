import { describe, expect, it } from 'vitest';

import {
  cleanupWindowsTestCertificatePowerShell,
  createWindowsTestCertificateIdentity,
  createWindowsTestCertificatePowerShell,
  ownedWindowsTestCertificatePaths,
  removeOwnedCertificateFromInventory,
  WINDOWS_TEST_AUTHENTICODE_STATUSES,
} from '../../../scripts/windows-package/windows-test-certificate.mjs';

describe('Windows 离线测试证书 ownership', () => {
  it('每轮生成唯一 subject，清理只指向本轮 thumbprint', () => {
    const identity = createWindowsTestCertificateIdentity('run20260826');

    expect(identity).toEqual({
      commonName: 'Pressay Offline Test Signing run20260826',
      distinguishedName: 'CN=Pressay Offline Test Signing run20260826',
    });
    expect(ownedWindowsTestCertificatePaths('A'.repeat(40))).toEqual([
      `Cert:\\CurrentUser\\My\\${'A'.repeat(40)}`,
      `Cert:\\CurrentUser\\Root\\${'A'.repeat(40)}`,
      `Cert:\\CurrentUser\\TrustedPublisher\\${'A'.repeat(40)}`,
    ]);
  });

  it('只在 CurrentUser My 创建本轮叶证书，不修改信任根', () => {
    const identity = createWindowsTestCertificateIdentity('run20260827');
    const script = createWindowsTestCertificatePowerShell(identity);

    expect(script).toContain("X509Store]::new('My', 'CurrentUser')");
    // The test certificate only uses the local software KSP, and third-party key-providing programs on the execution machine are not allowed to participate.
    expect(script).toContain('CngProvider]::MicrosoftSoftwareKeyStorageProvider');
    expect(script).toContain('CngExportPolicies]::None');
    expect(script).toContain('CertificateRequest]::new');
    expect(script).not.toContain('New-SelfSignedCertificate');
    expect(script).toContain("Write-Output ('PRESSAY_TEST_CERT:' + $cert.Thumbprint)");
    expect(script).not.toContain('Import-Certificate');
    expect(script).not.toContain('certutil');
    expect(script).not.toContain('TrustedPublisher');
    expect(script).not.toContain('CurrentUser\\Root');
    expect(WINDOWS_TEST_AUTHENTICODE_STATUSES).toEqual(['Valid', 'NotTrusted', 'UnknownError']);
    expect(() =>
      createWindowsTestCertificatePowerShell({
        distinguishedName: "CN=Pressay Offline Test Signing run'; Remove-Item C:\\",
      }),
    ).toThrow('identity 无效');
  });

  it('旧 subject 哨兵仍以唯一软件密钥与 FriendlyName 绑定本轮', () => {
    const identity = createWindowsTestCertificateIdentity('sentinel123');
    const script = createWindowsTestCertificatePowerShell(identity, { legacySubject: true });

    expect(script).toContain("$subject = 'CN=Pressay Offline Test Signing'");
    expect(script).toContain("$keyName = 'Pressay Offline Test Signing sentinel123'");
    expect(script).toContain('$cert.FriendlyName = $keyName');
    const cleanup = cleanupWindowsTestCertificatePowerShell(identity);

    expect(cleanup).toContain('FriendlyName -eq $keyName');
    expect(cleanup).toContain('CngKey]::Open($keyName');
    expect(cleanup).toContain('$owned.Delete()');
    expect(cleanup).toContain('owned_software_key_residue');
  });

  it('预置的旧同类 subject 证书在本轮清理后仍保留', () => {
    const preexisting = {
      subject: 'CN=Pressay Offline Test Signing',
      thumbprint: 'B'.repeat(40),
    };
    const owned = {
      subject: 'CN=Pressay Offline Test Signing run20260826',
      thumbprint: 'A'.repeat(40),
    };

    expect(removeOwnedCertificateFromInventory([preexisting, owned], owned.thumbprint)).toEqual([
      preexisting,
    ]);
  });
});
