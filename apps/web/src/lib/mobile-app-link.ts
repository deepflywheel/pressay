import qrcode from 'qrcode-generator';

import type { BrowserPlatform } from './browser-platform';
import {
  googlePlayDownloadUrl,
  harmonyOSDownloadUrl,
  iosDownloadUrl,
  iosListed,
  iosTestFlightUrl,
} from './downloads';
import { SEO_ENTITY } from './seo';

/**
 * Mobile Scanning Entrance: The QR code encodes only this fixed address.
 * Splitting to the corresponding store based on the scanning device on the landing page; no code changes are required when the store's listing status changes.
 */
export const MOBILE_APP_PATH = '/get/';

/** The content of the QR code takes the official site origin from the entity table. The code printed locally matches that of the public site. */
export function mobileAppLinkUrl(): string {
  return new URL(MOBILE_APP_PATH, SEO_ENTITY.origin).href;
}

export interface MobileAppStores {
  /** The publicly available Google Play product page has been verified. */
  googlePlay: string;
  /** Entity table registered App Store product page; null when not listed. */
  appStore: string | null;
  /** Public TestFlight invitation while the App Store page is not live; null once listed. */
  testFlight: string | null;
  /** Public AppGallery beta invitation for HarmonyOS 5 and later; null until it is live. */
  harmonyOS: string | null;
}

/**
 * Use the same store URLs for landing-page routing and download links, based on the entity registry and store availability.
 * After launching on the App Store, simply change the listing status and republish the website. The printed code does not need to be replaced.
 */
export function mobileAppStores(listed: boolean = iosListed): MobileAppStores {
  return {
    googlePlay: googlePlayDownloadUrl(),
    appStore: iosDownloadUrl(listed),
    testFlight: iosTestFlightUrl(listed),
    harmonyOS: harmonyOSDownloadUrl(),
  };
}

/**
 * Pure functions: Android goes to Google Play, iPhone/iPad goes to the App Store product page, mobile phones only go to the store.
 * Before the App Store listing, iPhone/iPad go to the public TestFlight invitation instead of a product page that cannot be opened.
 * Null only when neither exists: stay on the landing page to see "Coming Soon".
 * HarmonyOS 5 and later go to the AppGallery beta invitation; without one they land on the download page.
 * Device that cannot be recognized as a mobile phone (such as desktop browsers) lands on the download page.
 * Keep the function self-contained so that the landing page can synchronize the same compiled implementation.
 */
export function mobileAppTarget(platform: BrowserPlatform, stores: MobileAppStores): string | null {
  if (platform === 'android') return stores.googlePlay;
  if (platform === 'ios') return stores.appStore ?? stores.testFlight;
  if (platform === 'harmonyos') return stores.harmonyOS ?? '/download/';
  return '/download/';
}

/** Same as device identification: Inject compiled functions to avoid inline scripts and maintain a separate set of algorithms. */
export const MOBILE_APP_TARGET_RUNTIME_SOURCE = `const mobileAppTarget = ${mobileAppTarget.toString()};`;

/** Waiting period from when the landing page loads until automatically navigating to the store; if the user leaves this page during this time (the store has been opened), no redirection will occur. */
export const MOBILE_APP_REDIRECT_DELAY_MS = 200;

/** Standard requirements for static areas: Leave 4 blank spaces around each module. */
const QUIET_ZONE = 4;

/**
 * SVG path for generating QR codes during build time (error correction level M), no loading of QR code script or external images on the page.
 * `size` represents the side length including static areas (number of modules), which is directly used for viewBox.
 */
export function mobileAppQr(text: string = mobileAppLinkUrl()): { size: number; path: string } {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const count = code.getModuleCount();
  let path = '';
  for (let row = 0; row < count; row += 1) {
    for (let col = 0; col < count; col += 1) {
      if (code.isDark(row, col)) path += `M${col + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`;
    }
  }
  return { size: count + QUIET_ZONE * 2, path };
}
