import { randomUUID } from 'node:crypto';

export const WINDOWS_TEST_AUTHENTICODE_STATUSES = Object.freeze([
  'Valid',
  'NotTrusted',
  'UnknownError',
]);

export function createWindowsTestCertificateIdentity(runId = randomUUID().replaceAll('-', '')) {
  if (!/^[a-zA-Z0-9]+$/u.test(runId)) throw new Error('Windows 测试证书 run id 无效');
  const commonName = `Pressay Offline Test Signing ${runId}`;
  return { commonName, distinguishedName: `CN=${commonName}` };
}

export function ownedWindowsTestCertificatePaths(thumbprint) {
  if (!/^[A-F0-9]{40}$/u.test(thumbprint)) throw new Error('Windows 测试证书指纹无效');
  return ['My', 'Root', 'TrustedPublisher'].map(
    (store) => `Cert:\\CurrentUser\\${store}\\${thumbprint}`,
  );
}

function certificateKeyName(identity) {
  if (!/^CN=Pressay Offline Test Signing [a-zA-Z0-9]+$/u.test(identity.distinguishedName)) {
    throw new Error('Windows 测试证书 identity 无效');
  }
  return identity.distinguishedName.slice(3);
}

export function createWindowsTestCertificatePowerShell(identity, { legacySubject = false } = {}) {
  const keyName = certificateKeyName(identity);
  const subject = legacySubject ? 'CN=Pressay Offline Test Signing' : identity.distinguishedName;
  // CertificateRequest directly uses the named software CNG key; the CertEnroll command may wait for a third-party UI even if a KSP is specified.
  return String.raw`
$ErrorActionPreference = 'Stop'
$subject = '${subject}'
$keyName = '${keyName}'
$key = $null; $rsa = $null; $cert = $null; $store = $null; $stored = $false
try {
  $parameters = [Security.Cryptography.CngKeyCreationParameters]::new()
  $parameters.Provider = [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider
  $parameters.KeyUsage = [Security.Cryptography.CngKeyUsages]::Signing
  $parameters.ExportPolicy = [Security.Cryptography.CngExportPolicies]::None
  $parameters.Parameters.Add([Security.Cryptography.CngProperty]::new('Length', [BitConverter]::GetBytes(2048), [Security.Cryptography.CngPropertyOptions]::None))
  $key = [Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa, $keyName, $parameters)
  $rsa = [Security.Cryptography.RSACng]::new($key)
  $request = [Security.Cryptography.X509Certificates.CertificateRequest]::new($subject, $rsa, [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $usages = [Security.Cryptography.OidCollection]::new()
  $null = $usages.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.3'))
  $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usages, $false))
  $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509KeyUsageExtension]::new([Security.Cryptography.X509Certificates.X509KeyUsageFlags]::DigitalSignature, $true))
  $cert = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(2))
  $cert.FriendlyName = $keyName
  $store = [Security.Cryptography.X509Certificates.X509Store]::new('My', 'CurrentUser')
  $store.Open([Security.Cryptography.X509Certificates.OpenFlags]::ReadWrite)
  $store.Add($cert)
  $stored = $true
  Write-Output ('PRESSAY_TEST_CERT:' + $cert.Thumbprint)
} finally {
  if ($store) { $store.Dispose() }
  if ($cert) { $cert.Dispose() }
  if ($rsa) { $rsa.Dispose() }
  if ($key) { $key.Dispose() }
  if (-not $stored -and [Security.Cryptography.CngKey]::Exists($keyName, [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)) {
    $owned = [Security.Cryptography.CngKey]::Open($keyName, [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
    try { $owned.Delete() } finally { $owned.Dispose() }
  }
}
`;
}

/** Failure before creating a callback can still be cleaned up with a unique name; the old subject sentinel is bound to the current ownership through FriendlyName. */
export function cleanupWindowsTestCertificatePowerShell(identity) {
  const keyName = certificateKeyName(identity);
  return String.raw`
$ErrorActionPreference = 'Stop'
$subject = '${identity.distinguishedName}'
$keyName = '${keyName}'
foreach ($store in @('My', 'Root', 'TrustedPublisher')) {
  Get-ChildItem ("Cert:\CurrentUser\" + $store) -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $subject -or $_.FriendlyName -eq $keyName } |
    ForEach-Object { Remove-Item -LiteralPath $_.PSPath -Force -ErrorAction Stop }
}
if ([Security.Cryptography.CngKey]::Exists($keyName, [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)) {
  $owned = [Security.Cryptography.CngKey]::Open($keyName, [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)
  try { $owned.Delete() } finally { $owned.Dispose() }
}
$remaining = @(
  foreach ($store in @('My', 'Root', 'TrustedPublisher')) {
    Get-ChildItem ("Cert:\CurrentUser\" + $store) -ErrorAction SilentlyContinue |
      Where-Object { $_.Subject -eq $subject -or $_.FriendlyName -eq $keyName }
  }
)
if ($remaining.Count -ne 0) { throw ('owned_certificate_residue:' + $subject) }
if ([Security.Cryptography.CngKey]::Exists($keyName, [Security.Cryptography.CngProvider]::MicrosoftSoftwareKeyStorageProvider)) { throw 'owned_software_key_residue' }
`;
}

/** Proven for behavioral testing: Cleanup is owned by fingerprints, not by a reusable subject. */
export function removeOwnedCertificateFromInventory(certificates, ownedThumbprint) {
  return certificates.filter((certificate) => certificate.thumbprint !== ownedThumbprint);
}
