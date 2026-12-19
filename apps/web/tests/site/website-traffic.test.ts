// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';

import { COUNT_WEBSITE_TRAFFIC_ENDPOINT } from '@pressay/contracts';
import { mountWebsiteTraffic } from '../../src/lib/website-traffic';

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('清除旧分析状态，只在标记页面记录无凭据的汇总访问', () => {
  localStorage.setItem('pressay.website-analytics', 'old');
  localStorage.setItem('pressay.website-analytics-consent', 'old');
  document.body.innerHTML = '<main data-count-website-view></main>';
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(document, 'addEventListener').mockImplementation(() => {});
  mountWebsiteTraffic(COUNT_WEBSITE_TRAFFIC_ENDPOINT);

  expect(localStorage.length).toBe(0);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/website-traffic',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ event: 'page_view' }),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      keepalive: true,
    }),
  );
});

it('标记页面仍在解析时等待 DOM 就绪，重复就绪事件只记一次访问', () => {
  const page = document.implementation.createHTMLDocument();
  page.body.setAttribute('data-count-website-view', '');
  vi.spyOn(page, 'readyState', 'get').mockReturnValue('loading');
  vi.stubGlobal('document', page);
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);

  mountWebsiteTraffic(COUNT_WEBSITE_TRAFFIC_ENDPOINT);
  expect(fetch).not.toHaveBeenCalled();
  page.dispatchEvent(new Event('DOMContentLoaded'));
  page.dispatchEvent(new Event('DOMContentLoaded'));
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    '/api/v1/website-traffic',
    expect.objectContaining({ body: JSON.stringify({ event: 'page_view' }) }),
  );
});

it('储存禁用时仍记录真实下载操作，过滤合成事件及非下载链接', async () => {
  document.body.innerHTML =
    '<a href="/installer" data-download-file><span>Download</span></a><a href="/pricing">Pricing</a>';
  const download = document.querySelector('span')!;
  const otherLink = document.querySelector('a[href="/pricing"]')!;
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new Error('storage denied');
  });
  const fetch = vi.fn().mockRejectedValue(new Error('offline'));
  vi.stubGlobal('fetch', fetch);
  const listeners = vi.spyOn(document, 'addEventListener').mockImplementation(() => {});
  mountWebsiteTraffic(COUNT_WEBSITE_TRAFFIC_ENDPOINT);
  const listener = (type: 'click' | 'auxclick') =>
    listeners.mock.calls.find(([name]) => name === type)?.[1] as EventListener;
  function fire(
    type: 'click' | 'auxclick',
    target: EventTarget,
    button: number,
    isTrusted: boolean,
  ) {
    // jsdom does not generate trusted pointer events; it directly passes the browser's event fields to the registered processor.
    listener(type)({ target, button, isTrusted } as MouseEvent);
  }
  fire('click', download, 0, false);
  fire('click', document, 0, true);
  fire('click', otherLink, 0, true);
  fire('auxclick', download, 2, true);

  expect(fetch).not.toHaveBeenCalled();
  fire('click', download, 0, true);
  fire('auxclick', download, 1, true);
  await Promise.resolve();

  expect(fetch).toHaveBeenCalledTimes(2);
  for (const [, init] of fetch.mock.calls)
    expect(init.body).toBe(JSON.stringify({ event: 'download_click' }));
});
