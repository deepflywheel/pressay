/**
 * Follow the system's depth (product constitution "system appearance").
 *
 * HeroUI only recognizes `<html class="dark">`, does not read `prefers-color-scheme`: The rendering layer must define the system appearance itself.
 * Create this class, and add/remove it when the system switches. CSP prohibits inline scripts, so it should be called by each entry module before the first render.
 * The background color of the first frame is set using the inline style in `*.html`. It does not turn white before the script takes over.
 */
export function followSystemColorScheme(root: HTMLElement = document.documentElement): () => void {
  if (typeof window.matchMedia !== 'function') return () => undefined;
  const query = window.matchMedia('(prefers-color-scheme: dark)');
  const apply = (): void => {
    root.classList.toggle('dark', query.matches);
  };
  apply();
  query.addEventListener('change', apply);
  return () => query.removeEventListener('change', apply);
}
