import { execFileSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { sourceArchive } from '../../../../../scripts/development/cache/native-source-cache.mjs';

// Meta publishes the device symbols separately from the prebuilt CocoaPods binaries.
// Pin both the download and the extracted DWARF so that even a matching UUID with
// empty or damaged debug data cannot pass the offline upload check.
const react = '0.86.3';
const hermes = '250829098.0.17';
const rn = `react/react-native-artifacts/${react}/react-native-artifacts-${react}-reactnative`;
const releases = [
  {
    name: 'React',
    pod: `React-Core-prebuilt (${react})`,
    artifact: `${rn}-core`,
    slice: 'ios-arm64',
    sha256: 'defa7f6a83f266cdd09638e70ab653633f62155df49fbcdc2b55a7abf4a3e159',
    dwarf: '138e667dd1c1f9d959717e0bb57e8baf8e3ad12c30fd0630f45f007f0163f505',
  },
  {
    name: 'ReactNativeDependencies',
    pod: `ReactNativeDependencies (${react})`,
    artifact: `${rn}-dependencies`,
    slice: 'ios-arm64',
    sha256: '31271791d3c1efbc2a02e3f2c9c66406efffdf738917825654f7059f79d514bb',
    dwarf: '587b561e9ea846994facf857b14b057da467c761d843739d82437ed2f0c6bb4a',
  },
  {
    name: 'hermesvm',
    pod: `hermes-engine (${hermes})`,
    artifact: `hermes/hermes-ios/${hermes}/hermes-ios-${hermes}-hermes-framework`,
    slice: 'iphoneos',
    sha256: '5cea3dd57ecadb42c40d1cc8acf2e178dbfbe6a230410742d997ff3fe313a9c0',
    dwarf: 'dbbd2a06d0f91298fa207015777a1e718dc157fffb91f8c1e940e211957a5e24',
  },
];

export function checkFrameworkPins(lock) {
  for (const { pod } of releases) {
    if (!lock.includes(`\n  - ${pod}`))
      throw new Error(`Review iOS symbols and Hermes privacy before upgrading ${pod}`);
  }
}

function deviceUuid(binary) {
  const text = execFileSync('xcrun', ['dwarfdump', '--uuid', binary], { encoding: 'utf8' });
  const match = /^UUID: ([\dA-F-]{36}) \(arm64\) /imu.exec(text);
  if (!match) throw new Error(`Missing arm64 UUID in ${binary}`);
  return match[1].toUpperCase();
}

export function verifyFrameworks(archive, application) {
  const frameworks = path.join(application, 'Frameworks');
  const manifest = path.join(frameworks, 'hermesvm.framework', 'PrivacyInfo.xcprivacy');
  const audited = new URL(`../../../ios/Hermes/${hermes}/PrivacyInfo.xcprivacy`, import.meta.url);
  if (!readFileSync(manifest).equals(readFileSync(audited)))
    throw new Error('Hermes privacy manifest differs from the audited SDK declaration');
  for (const { name, dwarf } of releases) {
    const binary = path.join(frameworks, `${name}.framework`, name);
    const symbols = path.join(
      archive,
      'dSYMs',
      `${name}.framework.dSYM`,
      'Contents/Resources/DWARF',
      name,
    );
    if (hash('sha256', readFileSync(symbols)) !== dwarf)
      throw new Error(`Invalid Release DWARF for ${name}`);
    if (deviceUuid(binary) !== deviceUuid(symbols))
      throw new Error(`Release dSYM UUID mismatch for ${name}`);
  }
}

export async function installFrameworkSymbols(archive) {
  checkFrameworkPins(readFileSync(new URL('../../../ios/Podfile.lock', import.meta.url), 'utf8'));
  const directory = path.join(archive, 'dSYMs');
  mkdirSync(directory, { recursive: true });
  for (const { name, artifact, sha256, slice } of releases) {
    const url = `https://repo.maven.apache.org/maven2/com/facebook/${artifact}-dSYM-release.tar.gz`;
    const file = await sourceArchive({ url, sha256 });
    execFileSync('/usr/bin/tar', [
      '-xzf',
      file,
      '-C',
      directory,
      '--strip-components=2',
      `./${slice}/${name}.framework.dSYM`,
    ]);
  }
}
