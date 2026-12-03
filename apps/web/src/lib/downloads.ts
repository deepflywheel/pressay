import { SEO_ENTITY } from './seo';

/** The activated download version snapshot has been verified by behavioral testing; it does not follow the client candidate version. iOS has not yet been released. */
const publishedVersions: {
  macOS: string;
  windows: string;
  android: string | null;
  iosListed: boolean;
} = {
  macOS: '1.3.1',
  windows: '1.3.1',
  android: '1.1.0',
  iosListed: false,
};

export const iosListed = publishedVersions.iosListed;

/** The homepage, header, and download page share the same activated version's address structure. */
export function desktopDownloads() {
  const macVersion = process.env.PRESSAY_MACOS_RELEASE_VERSION ?? publishedVersions.macOS;
  const windowsVersion = process.env.PRESSAY_WINDOWS_RELEASE_VERSION ?? publishedVersions.windows;
  return {
    macVersion,
    windowsVersion,
    macUrl: new URL(
      `/releases/desktop/macos/${macVersion}/Pressay-${macVersion}.dmg`,
      SEO_ENTITY.origin,
    ).href,
    windowsUrl: new URL(
      `/releases/desktop/windows/${windowsVersion}/Pressay-${windowsVersion}-windows.exe`,
      SEO_ENTITY.origin,
    ).href,
  };
}

/** The APK entry only links to the activated website APK; no address is provided when there is no activated version. */
export function androidDownload(): { version: string; url: string } | null {
  const version = process.env.PRESSAY_ANDROID_RELEASE_VERSION ?? publishedVersions.android;
  if (!version) return null;
  return {
    version,
    url: new URL(`/releases/android/${version}/Pressay-${version}.apk`, SEO_ENTITY.origin).href,
  };
}

/**
 * The iPhone entrance is the App Store product page registered in the entity table, and no second address is handwritten on the page.
 * The product page is not accessible before release; no download link is provided.
 */
export function iosDownloadUrl(
  listed: boolean = iosListed,
  stores: ReadonlyArray<{ platform: string; url: string }> = SEO_ENTITY.stores,
): string | null {
  if (!listed) return null;
  const store = stores.find((entry) => entry.platform === 'ios');
  if (!store) throw new Error('实体表缺少 iOS App Store 条目');
  return store.url;
}

/** Public TestFlight invitation for the iPhone beta; offered only while the App Store product page is not live. */
export const IOS_TESTFLIGHT_URL = 'https://testflight.apple.com/join/gNFpgVwc';

/** Before the App Store listing, iPhone and iPad visitors join the public TestFlight beta instead; null once listed. */
export function iosTestFlightUrl(listed: boolean = iosListed): string | null {
  return listed ? null : IOS_TESTFLIGHT_URL;
}

/** The publicly available Google Play product page has been verified, and the address is uniformly taken from the entity table. */
export function googlePlayDownloadUrl(
  stores: ReadonlyArray<{ platform: string; url: string }> = SEO_ENTITY.stores,
): string {
  const store = stores.find((entry) => entry.platform === 'android');
  if (!store) throw new Error('实体表缺少 Android Google Play 条目');
  return store.url;
}
