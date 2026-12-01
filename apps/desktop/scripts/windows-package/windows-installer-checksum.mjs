import { createHash } from 'node:crypto';
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** Only after the provenance has passed both verification for the current input and installer will a checksum that can be transmitted externally be generated. */
export function writeCurrentWindowsInstallerChecksum({
  installer,
  assertPackage,
  checksumPath = `${installer}.sha256`,
}) {
  const manifest = assertPackage();
  const bytes = readFileSync(installer);
  const checksum = createHash('sha256').update(bytes).digest('hex');
  if (
    manifest.installerSha256 !== checksum ||
    manifest.installerBytes !== statSync(installer).size
  ) {
    throw new Error('Windows 安装器在 provenance 验证后发生变化，拒绝写入 checksum');
  }
  const name = path.basename(installer);
  writeFileSync(checksumPath, `${checksum}  ${name}\n`, 'utf8');
  return checksum;
}
