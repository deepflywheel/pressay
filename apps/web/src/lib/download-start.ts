/** User directly triggers the native download; after the request is handed over to the browser, the installation guide continues to be displayed. */
export function connectDownloadReady(root: ParentNode): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[data-download-ready-href]')) {
    link.addEventListener('click', (event) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      const next = link.dataset.downloadReadyHref;
      if (!next) return;
      window.setTimeout(() => window.location.assign(next), 500);
    });
  }
}
