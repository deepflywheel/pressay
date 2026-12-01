import { assertPackageVersion } from '../update-version.mjs';

export function createMacUpdateSmokeConfig(baseConfiguration, { lane, version, output }) {
  if (lane !== 'old' && lane !== 'new') throw new Error(`macOS update lane 无效：${String(lane)}`);
  assertPackageVersion(version);
  if (!output) throw new Error('PRESSAY_UPDATE_SMOKE_OUTPUT 不能为空');

  const config = structuredClone(baseConfiguration);
  config.extraMetadata = { ...(config.extraMetadata ?? {}), version };
  config.directories.output = output;
  config.mac.target = [
    ...(lane === 'old' ? [{ target: 'dmg', arch: ['universal'] }] : []),
    { target: 'zip', arch: ['universal'] },
  ];
  config.mac.timestamp = 'none';
  config.mac.notarize = false;
  config.mac.artifactName = `Pressay-update-smoke-${version}-\${arch}.\${ext}`;
  config.mac.publish = {
    provider: 'generic',
    url: 'http://127.0.0.1:48219',
    channel: 'latest',
  };
  config.dmg.artifactName = `Pressay-update-smoke-${version}.dmg`;
  return config;
}
