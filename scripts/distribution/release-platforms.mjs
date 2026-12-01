export function parsePressayReleasePlatforms(value) {
  if (value === undefined || value === null) return null;
  if (value === 'none') return [];
  const platforms = String(value).split(',');
  if (
    !platforms.length ||
    new Set(platforms).size !== platforms.length ||
    platforms.some((platform) => !['macos', 'windows', 'android', 'ios'].includes(platform))
  ) {
    throw new Error('Pressay 发布平台只接受 macos、windows、android、ios 的不重复列表，或 none');
  }
  return platforms.sort();
}

export const selectedPressayReleasePlatforms = () =>
  parsePressayReleasePlatforms(process.env.DF_PRESSAY_RELEASE_PLATFORMS);
