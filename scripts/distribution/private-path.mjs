import { spawnSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';

// Windows mode bits do not represent the DACL. Resolve names by SID, never by localized names.
// Only path metadata crosses the process boundary. The child does not inherit signing credentials.
function windowsAcl(file, create) {
  const root = process.env.SystemRoot;
  const source = `
    $ErrorActionPreference = 'Stop'
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
    $item = Get-Item -Force -LiteralPath $env:DF_PRIVATE_PATH
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse point' }
    $acl = Get-Acl -LiteralPath $item.FullName
    if ($env:DF_NEW_PRIVATE_PATH -eq '1') {
      $acl.SetOwner($sid)
      $acl.SetAccessRuleProtection($true, $false)
      $inherit = if ($item.PSIsContainer) { 'ObjectInherit, ContainerInherit' } else { 'None' }
      $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        $sid, 'FullControl', $inherit, 'None', 'Allow'))
      Set-Acl -LiteralPath $item.FullName -AclObject $acl
      $acl = Get-Acl -LiteralPath $item.FullName
    }
    if (!$acl.AreAccessRulesProtected -or !$acl.GetOwner([Security.Principal.SecurityIdentifier]).Equals($sid)) { exit 1 }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    if (!$rules.Count) { exit 1 }
    foreach ($rule in $rules) {
      if (!$rule.IdentityReference.Equals($sid) -or $rule.AccessControlType -ne 'Allow') { exit 1 }
    }
    'private'
  `;
  const result = spawnSync(
    path.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(source, 'utf16le').toString('base64'),
    ],
    {
      env: {
        SystemRoot: root,
        WINDIR: root,
        DF_PRIVATE_PATH: path.resolve(file),
        DF_NEW_PRIVATE_PATH: create ? '1' : '0',
      },
      windowsHide: true,
      timeout: 15000,
      encoding: 'utf8',
    },
  );
  return result.status === 0 && result.stdout.trim() === 'private';
}

export function isPrivatePath(file, directory = false) {
  const info = lstatSync(file);
  if (directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) return false;
  return process.platform === 'win32'
    ? windowsAcl(file, false)
    : (info.mode & 0o077) === 0 && info.uid === process.getuid();
}

// Call only on a newly created, empty path, before writing secrets.
export function protectNewPath(file) {
  const info = lstatSync(file);
  if (!info.isDirectory() && (!info.isFile() || info.nlink !== 1 || info.size !== 0)) {
    throw new Error('Expected an empty private file or directory');
  }
  if (process.platform === 'win32' && !windowsAcl(file, true)) {
    throw new Error('Could not restrict access to the current Windows user');
  }
}
