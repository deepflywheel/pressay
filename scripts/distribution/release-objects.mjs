import path from 'node:path';

// Public update source, stable download path, and release HTTP metadata.
export const FEED_KEYS = [
  'releases/desktop/macos/latest-mac.yml',
  'releases/desktop/windows/latest.yml',
  'releases/android/latest-android.yml',
];
export const STABLE_KEYS = [
  'downloads/Pressay-latest.dmg',
  'downloads/Pressay-latest.exe',
  'downloads/Pressay-latest.apk',
];

const RELEASE_TYPES = {
  dmg: 'application/x-apple-diskimage',
  zip: 'application/zip',
  blockmap: 'application/octet-stream',
  exe: 'application/vnd.microsoft.portable-executable',
  apk: 'application/vnd.android.package-archive',
  yml: 'text/yaml',
  yaml: 'text/yaml',
  sha256: 'text/plain',
};
const ATTACHMENT = [
  /^releases\/desktop\/macos\/[^/]+\/Pressay-[^/]+\.dmg$/,
  /^releases\/desktop\/windows\/[^/]+\/Pressay-[^/]+-windows\.exe$/,
  /^releases\/android\/[^/]+\/Pressay-[^/]+\.apk$/,
];

/**
 * Release metadata: short cache for feed, other objects cached permanently for /releases/.
 * Only the installation package in the version directory comes with an attachment for download; stable download with a 5-minute cache and fixed-file-name attachment for download.
 */
export function releaseObjectHeaders(key) {
  if (FEED_KEYS.includes(key))
    return { contentType: 'text/yaml', cacheControl: 'public, max-age=60' };
  if (STABLE_KEYS.includes(key)) {
    const name = key.slice('downloads/'.length);
    const contentType = name.endsWith('.apk') ? RELEASE_TYPES.apk : 'application/octet-stream';
    return {
      contentType,
      cacheControl: 'public, max-age=300',
      contentDisposition: `attachment; filename="${name}"`,
    };
  }
  if (!key.startsWith('releases/') || key.endsWith('/'))
    throw new Error(`不是发布物对象键：${key}`);
  const ext = path.extname(key).slice(1).toLowerCase();
  const headers = {
    contentType: RELEASE_TYPES[ext] ?? 'application/octet-stream',
    cacheControl: 'public, max-age=31536000, immutable',
  };
  if (ATTACHMENT.some((pattern) => pattern.test(key))) headers.contentDisposition = 'attachment';
  return headers;
}
