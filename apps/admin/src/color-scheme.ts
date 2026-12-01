export const ADMIN_DARK_SCHEME_QUERY = '(prefers-color-scheme: dark)';

/**
 * Admin follows the system appearance.
 *
 * All theme variables are declared as `@heroui/styles`. HeroUI only recognizes `light` / `dark` classes on `<html>`.
 * Only classes are switched here; color values are no longer written as inline variables individually.
 * Two classes are mutually exclusive, and one of them is always present: styles.css takes precedence over the browser canvas in the absence of both (when the script has not been executed).
 */
export function applyAdminColorScheme(dark: boolean): void {
  const { classList } = document.documentElement;
  classList.toggle('dark', dark);
  classList.toggle('light', !dark);
}

/** Both the initial load and real-time changes in the system appearance follow the same switching path. */
export function installAdminColorScheme(): () => void {
  const media =
    typeof window.matchMedia === 'function' ? window.matchMedia(ADMIN_DARK_SCHEME_QUERY) : null;
  applyAdminColorScheme(media?.matches ?? false);

  if (!media) return () => undefined;

  const onChange = (event: MediaQueryListEvent): void => applyAdminColorScheme(event.matches);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}
