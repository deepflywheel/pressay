import { spawnSync } from 'node:child_process';
import { resolveAppleReleaseCredentials } from '../../../scripts/toolchain/scripts/store-release/apple-credentials.mjs';

const [profileName, command, ...args] = process.argv.slice(2);
if (!profileName || !command) {
  throw new Error(
    '用法：with-apple-api-credentials.mjs <app-store|notarization> <command> [...args]',
  );
}

const credentials = resolveAppleReleaseCredentials(profileName);
if (profileName === 'notarization') {
  const validation = spawnSync(
    'xcrun',
    ['notarytool', 'history', ...credentials.notaryArgs, '--output-format', 'json'],
    {
      encoding: 'utf8',
      timeout: 120_000,
    },
  );
  if (validation.error || validation.status !== 0) {
    throw new Error(`Apple 公证认证验证失败（exit=${String(validation.status)}），未开始构建`);
  }
}
process.stdout.write(`Apple 发布档案：${profileName}（${credentials.source}）\n`);
const result = spawnSync(command, args, {
  env: {
    ...process.env,
    ...credentials.env,
  },
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
