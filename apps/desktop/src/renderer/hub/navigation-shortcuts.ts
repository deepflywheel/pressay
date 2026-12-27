import { HUB_SHORTCUTS } from '../../shared/hub-shortcuts.js';

export function listenForHubShortcuts(
  platform: string,
  navigate: (route: string) => void,
): () => void {
  if (platform !== 'win32') return () => {};
  const handle = (event: KeyboardEvent): void => {
    if (
      !event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      event.metaKey ||
      event.repeat ||
      event.isComposing ||
      event.defaultPrevented ||
      document.querySelector('[aria-modal="true"], [role="dialog"], [role="alertdialog"]')
    )
      return;
    const route = Object.entries(HUB_SHORTCUTS).find(([, key]) => key === event.key)?.[0];
    if (!route) return;
    event.preventDefault();
    navigate(route);
  };
  window.addEventListener('keydown', handle);
  return () => window.removeEventListener('keydown', handle);
}
