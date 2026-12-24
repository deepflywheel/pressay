import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  checkFrameworkPins,
  verifyFrameworks,
} from '../../scripts/store/ios-review/frameworks.mjs';

const lock = readFileSync(new URL('../../ios/Podfile.lock', import.meta.url), 'utf8');
const declaration = readFileSync(
  new URL('../../ios/Hermes/250829098.0.17/PrivacyInfo.xcprivacy', import.meta.url),
);
let archive: string;
let app: string;
let manifest: string;
beforeEach(() => {
  archive = mkdtempSync(path.join(tmpdir(), 'ios-frameworks-'));
  app = path.join(archive, 'Products/Applications/Pressay.app');
  manifest = path.join(app, 'Frameworks/hermesvm.framework/PrivacyInfo.xcprivacy');
  mkdirSync(path.dirname(manifest), { recursive: true });
});
afterEach(() => rmSync(archive, { recursive: true, force: true }));

it.each(['React-Core-prebuilt', 'ReactNativeDependencies', 'hermes-engine'])(
  '升级 %s 时须重新核对设备符号和隐私声明',
  (pod) => {
    checkFrameworkPins(lock);
    const next = lock.replace(`\n  - ${pod} (`, `\n  - ${pod} (next-`);
    expect(() => checkFrameworkPins(next)).toThrow(pod);
  },
);

it('仅主应用有隐私清单时不能替代 Hermes 框架自己的声明', () => {
  writeFileSync(path.join(app, 'PrivacyInfo.xcprivacy'), declaration);
  expect(() => verifyFrameworks(archive, app)).toThrow(/PrivacyInfo\.xcprivacy/u);
});

it('Hermes 框架清单被改动后阻止上传', () => {
  writeFileSync(manifest, declaration.toString().replace('<false/>', '<true/>'));
  expect(() => verifyFrameworks(archive, app)).toThrow(/Hermes privacy/u);
});

it('归档中缺失或损坏的 React 符号不能通过离线复核', () => {
  writeFileSync(manifest, declaration);
  expect(() => verifyFrameworks(archive, app)).toThrow(/React\.framework\.dSYM/u);
  const file = path.join(archive, 'dSYMs/React.framework.dSYM/Contents/Resources/DWARF/React');
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '');
  expect(() => verifyFrameworks(archive, app)).toThrow(/DWARF for React/u);
});
