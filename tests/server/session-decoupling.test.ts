import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

/**
 * Session Decoupling Access Control.
 *
 * The principle is replaceability: the server-side authentication implementation can be completely replaced. For the published clients, the worst-case scenario is just a single login again.
 * It relies on two facts to hold true—the failure signal is frozen (the client returns to the login interface based on it).
 * Credentials and intermediate credentials are not transparent to the client (the client only stores, carries, and clears them, without parsing them).
 * If either side breaks, the old client installed on the user device will become unusable on the day of the backend replacement, and that is irreversible.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = join(HERE, '../..');

/** The contract package cannot be read on the native side, so this sample must be relied upon. Both ends of the access control must actually reference it; otherwise, it will freeze on the native side and cause a disconnection. */
const NATIVE_SIGNAL_GATES = [
  'apps/mobile/ios/PressayMobileTests/PressayNativeSemanticsTests.swift',
  'apps/mobile/android/app/src/test/java/com/deepflywheel/pressay/PressayVoiceSemanticsTest.kt',
];

/** Client Source Code Root: `challengeToken` Can only be copied as is in these directories. */
const CLIENT_SOURCE_ROOTS = [
  'apps/desktop/src',
  'apps/mobile/src',
  'apps/web/src',
  'apps/admin/src',
];

/** Decoder's proper residence: The server consumes it, and the contract package defines it. Any appearance on the client side is considered an out-of-bounds situation. */
/**
 * Decoder only has one owner on the server side.
 *
 * It was also once included in the contract package—that implementation must be able to be imported by the browser and the Electron renderer.
 * It can only be unsigned bare base64url, and anyone can create one for any email address. After changing the token to a deployed Secret signed,
 * Neither signing nor verification can be performed off the server side. The contract package will be deleted accordingly. The client has only the right to handle this token.
 */
const DECODER_OWNERS = ['apps/server/src'];

const SKIPPED_DIRS = new Set(['node_modules', '.turbo', '.git']);
const SOURCE_FILE = /\.(ts|tsx|astro|swift|kt)$/u;
const TEST_FILE = /\.(test|spec)\.[a-z]+$/u;

function listSourceFiles(root: string): string[] {
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir)) {
      if (SKIPPED_DIRS.has(entry) || entry === 'dist' || entry.startsWith('dist-')) continue;
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (SOURCE_FILE.test(entry) && !TEST_FILE.test(entry)) files.push(path);
    }
  };
  walk(root);
  return files.sort();
}

describe('失效信号', () => {
  it('两个原生端都从同一份失效样本消费信号（原生端读不到契约包）', () => {
    const missing = NATIVE_SIGNAL_GATES.filter(
      (gate) => !readFileSync(join(PRODUCT_ROOT, gate), 'utf8').includes('reauth-signal.json'),
    );

    expect(missing, `原生门禁没有引用失效样本，冻结在原生侧断链：${missing.join(', ')}`).toEqual(
      [],
    );
  });
});

describe('中间凭据不透明', () => {
  it('[auth.challenge-token-opaque-to-clients] 客户端不解码 challengeToken，只原样回传', () => {
    const decoderLeaks: string[] = [];
    for (const root of CLIENT_SOURCE_ROOTS) {
      for (const file of listSourceFiles(join(PRODUCT_ROOT, root))) {
        if (readFileSync(file, 'utf8').includes('decodeChallengeToken')) {
          decoderLeaks.push(relative(PRODUCT_ROOT, file));
        }
      }
    }

    expect(
      decoderLeaks,
      `challengeToken 解码器越过服务端边界，出现在：${decoderLeaks.join(', ')}`,
    ).toEqual([]);

    // The decoder must truly exist within its owner, otherwise the above assertion will silently fail after the symbol is renamed.
    const owners = DECODER_OWNERS.filter((root) =>
      listSourceFiles(join(PRODUCT_ROOT, root)).some((file) =>
        readFileSync(file, 'utf8').includes('decodeChallengeToken'),
      ),
    );

    expect(owners, '找不到 challengeToken 解码器，断言已失去对象').toEqual(DECODER_OWNERS);

    // Even without naming the decoder, it is still considered decoding: the client has only the right to transfer this token.
    const decodeCalls =
      /(?:atob|JSON\s*\.\s*parse|Buffer\s*\.\s*from)\s*\(\s*[A-Za-z.]*challengeToken|challengeToken\s*\.\s*(?:split|slice|substring|replace)\s*\(/u;
    const parseLeaks: string[] = [];
    for (const root of CLIENT_SOURCE_ROOTS) {
      for (const file of listSourceFiles(join(PRODUCT_ROOT, root))) {
        if (decodeCalls.test(readFileSync(file, 'utf8')))
          parseLeaks.push(relative(PRODUCT_ROOT, file));
      }
    }

    expect(parseLeaks, `客户端拆解了 challengeToken：${parseLeaks.join(', ')}`).toEqual([]);
  });
});
