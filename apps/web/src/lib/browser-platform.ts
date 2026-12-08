/** Browser signal inference system; does not indicate product support or launch status on the platform. */
export type BrowserPlatform = 'android' | 'ios' | 'harmonyos' | 'windows' | 'macos' | 'unknown';

export interface BrowserPlatformInput {
  userAgent?: string | null;
  platform?: string | null;
  maxTouchPoints?: number | null;
  userAgentData?: {
    platform?: string | null;
    mobile?: boolean | null;
  } | null;
}

/**
 * Pure functions: Clear evidence for mobile platforms is preferred; Client Hints is prioritized over the old platform field.
 * If the system cannot be determined due to only mobile signal availability, return "unknown" to avoid mistakenly recommending the desktop version.
 * Keep the function self-contained to allow static pages to synchronize with the same compiled implementation.
 */
export function detectBrowserPlatform(input?: BrowserPlatformInput | null): BrowserPlatform {
  const ua = input?.userAgent ?? '';
  const hintsPlatform = input?.userAgentData?.platform || '';
  const platform = hintsPlatform || input?.platform || '';
  if (/Android/i.test(ua) || /^Android$/i.test(platform)) return 'android';
  // HarmonyOS 5 and later run only native apps and say OpenHarmony without Android; HarmonyOS 4 and
  // earlier also say Android and install the APK, so the Android check above keeps them.
  if (/OpenHarmony/i.test(ua) || /^(HarmonyOS|OpenHarmony)$/i.test(platform)) return 'harmonyos';
  if (
    /iPhone|iPad|iPod/i.test(ua) ||
    /^(iOS|iPhone|iPad|iPod)$/i.test(platform) ||
    ((/Mac/i.test(platform) || /Macintosh|Mac OS X/i.test(ua)) && (input?.maxTouchPoints ?? 0) > 1)
  )
    return 'ios';
  if (input?.userAgentData?.mobile) return 'unknown';
  // The explicit structured platform signals are no longer covered by desktop UA; platforms that are not supported retain a common entry point.
  if (hintsPlatform) {
    if (/^Windows$/i.test(hintsPlatform)) return 'windows';
    if (/^macOS$/i.test(hintsPlatform)) return 'macos';
    return 'unknown';
  }
  if (/Windows NT/i.test(ua) || /^win/i.test(platform)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua) || /^Mac/i.test(platform)) return 'macos';
  return 'unknown';
}

/** Same as language gateway: inject compiled functions to avoid inline scripts and maintain a separate set of algorithms. */
export const BROWSER_PLATFORM_RUNTIME_SOURCE = `const detectBrowserPlatform = ${detectBrowserPlatform.toString()};`;
