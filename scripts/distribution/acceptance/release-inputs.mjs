import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

export function candidateClients(candidate) {
  return candidate.platforms.filter((p) => ['macos', 'windows', 'android'].includes(p));
}

export function assertPressayReleaseSupport(candidate) {
  if (candidate.platforms.includes('ios'))
    throw new Error('iOS 尚未接入独立发布候选，不授予发布资格');
  if (
    candidate.platforms.some(
      (platform) => !['macos', 'windows', 'android', 'backend', 'web'].includes(platform),
    )
  ) {
    throw new Error('Pressay 发布平台无效');
  }
  for (const platform of candidate.platforms) {
    if (platform === 'android') {
      const files = candidate.platformInputs?.android?.files;
      if (!['apk', 'checksum', 'feed'].every((key) => typeof files?.[key] === 'string'))
        throw new Error('缺少 android 实际候选输入 files（apk、checksum、feed）');
      continue;
    }
    const key = ['backend', 'web'].includes(platform) ? 'archive' : 'manifest';
    if (typeof candidate.platformInputs?.[platform]?.[key] !== 'string')
      throw new Error(`缺少 ${platform} 实际候选输入 ${key}`);
  }
}

// Read-only tar content, does not unpack the website to the file system, and does not execute the code within the archive.
export function verifyWebsiteArchive(archive) {
  const tar = (args) => execFileSync('tar', [...args, archive], { maxBuffer: 128 * 1024 * 1024 });
  // Windows bsdtar writes CRLF for listings. Keep archive contents byte-exact.
  const listing = (flag) => tar([flag]).toString().trim().split(/\r?\n/u);
  const entries = listing('-tzf');
  if (listing('-tvzf').some((line) => !['-', 'd'].includes(line[0]))) {
    throw new Error('官网归档不能包含链接或特殊文件');
  }
  const files = new Map();
  for (const entry of entries.filter((name) => !name.endsWith('/'))) {
    const name = entry.replace(/^\.\//u, '');
    if (!name || name.startsWith('/') || name.split('/').includes('..') || files.has(name))
      throw new Error('官网归档路径无效或重复');
    files.set(name, entry);
  }
  if (!files.has('index.html') || !files.has('checksums.sha256'))
    throw new Error('官网归档缺少入口或校验清单');
  const read = (name) =>
    execFileSync('tar', ['-xOzf', archive, files.get(name)], { maxBuffer: 128 * 1024 * 1024 });
  const expected = new Map();
  for (const line of read('checksums.sha256').toString().trim().split('\n')) {
    const match = /^([a-f0-9]{64}) {2}(.+)$/u.exec(line);
    if (!match || expected.has(match[2])) throw new Error('官网校验清单格式无效或重复');
    expected.set(match[2], match[1]);
  }
  const actual = [...files.keys()].filter((name) => name !== 'checksums.sha256');
  if (expected.size !== actual.length || actual.some((name) => !expected.has(name)))
    throw new Error('官网校验清单没有穷尽归档文件');
  for (const name of actual) {
    if (createHash('sha256').update(read(name)).digest('hex') !== expected.get(name))
      throw new Error(`官网归档摘要不符：${name}`);
  }
}

export async function verifyReleaseArchives(candidate, owned) {
  if (candidate.platforms.includes('backend')) {
    const { inspectPackage } =
      await import('../../../scripts/toolchain/scripts/deployment/release-core.mjs');
    const manifest = inspectPackage(owned(candidate.platformInputs.backend.archive));
    if (manifest.product !== 'pressay' || manifest.gitRef !== candidate.head)
      throw new Error('后台发布包不是当前产品与候选 HEAD');
  }
  if (candidate.platforms.includes('web'))
    verifyWebsiteArchive(owned(candidate.platformInputs.web.archive));
}
