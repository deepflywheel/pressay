import { COUNT_WEBSITE_TRAFFIC_ENDPOINT, type WebsiteTrafficEvent } from '@pressay/contracts';

const DOWNLOAD_LINK =
  'a[href]:is([data-download-file], [data-download-apk], [data-download-store])';

function count(event: WebsiteTrafficEvent): void {
  void fetch(`/api${COUNT_WEBSITE_TRAFFIC_ENDPOINT.path}`, {
    method: COUNT_WEBSITE_TRAFFIC_ENDPOINT.method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event }),
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    keepalive: true,
    redirect: 'error',
  }).catch(() => {
    // The failure of the count does not affect access or download, and no retrying will be performed.
  });
}

export function mountWebsiteTraffic(): void {
  try {
    // Clear the original website analysis of the local identity and make a selection when accessing the new version.
    localStorage.removeItem('pressay.website-analytics');
    localStorage.removeItem('pressay.website-analytics-consent');
  } catch {
    // The browser may block local storage access.
  }
  if (document.querySelector('[data-count-website-view]')) count('page_view');

  const countDownload = (event: MouseEvent) => {
    if (
      !event.isTrusted ||
      !(event.target instanceof Element) ||
      !event.target.closest(DOWNLOAD_LINK)
    )
      return;
    count('download_click');
  };
  document.addEventListener('click', countDownload);
  document.addEventListener('auxclick', (event) => {
    if (event.button === 1) countDownload(event);
  });
}
