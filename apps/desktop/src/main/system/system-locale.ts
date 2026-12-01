import { normalizeDisplayLocaleOrDefault, type DisplayLocale } from '@pressay/contracts';
import { app } from 'electron';

interface SystemLocaleApplication {
  getLocale(): string;
  getPreferredSystemLanguages?(): string[];
}

/**
 * Parse the preferred interface language of the operating system.
 *
 * `app.getLocale()` is the locale selected by Electron for application content; the development shell is not packaged for macOS.
 * Localized resources will fall back to en-US. `getPreferredSystemLanguages()` is the one that is not affected by application resources.
 * The system language order is affected by the collection, so it is used preferentially. For the old Electron environment, getLocale() is used as a fallback.
 */
export function resolveSystemDisplayLocale(
  application: SystemLocaleApplication = app,
): DisplayLocale {
  const preferred = application.getPreferredSystemLanguages?.()[0];
  return normalizeDisplayLocaleOrDefault(preferred ?? application.getLocale());
}
