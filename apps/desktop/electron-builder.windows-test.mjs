import semver from 'semver';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

const appRoot = path.dirname(fileURLToPath(import.meta.url));
const config = parse(readFileSync(path.join(appRoot, 'electron-builder.yml'), 'utf8'));
const certificateSubjectName = process.env.PRESSAY_WINDOWS_TEST_CERT_SUBJECT;
const version = process.env.PRESSAY_WINDOWS_TEST_VERSION;
const output = process.env.PRESSAY_WINDOWS_TEST_OUTPUT;
if (!/^Pressay Offline Test Signing [a-zA-Z0-9]+$/u.test(certificateSubjectName ?? '')) {
  throw new Error('离线 Windows 测试构建缺少本轮唯一证书 subject');
}
if (!semver.valid(version)) {
  throw new Error('离线 Windows 测试构建版本必须是完整 semver');
}
if (!output || !path.isAbsolute(output)) {
  throw new Error('离线 Windows 测试构建输出必须是绝对路径');
}
config.extraMetadata = { ...(config.extraMetadata ?? {}), version };
config.directories.output = output;
config.win.artifactName = 'Pressay-${version}-windows-test.${ext}';
config.win.forceCodeSigning = true;
config.win.signtoolOptions = {
  sign: 'scripts/windows-package/sign-windows-test.mjs',
  certificateSubjectName,
  publisherName: certificateSubjectName,
  signingHashAlgorithms: ['sha256'],
};

export default config;
