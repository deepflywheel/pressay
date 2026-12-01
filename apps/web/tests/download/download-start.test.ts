// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { connectDownloadReady } from '../../src/lib/download-start';
afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});
it('两平台原生下载点击后各自安排就绪页导航', () => {
  document.body.innerHTML =
    '<a data-download-ready-href="/en/download/ready/"></a><a data-download-ready-href="/en/download/windows/ready/"></a>';
  const timer = vi.spyOn(window, 'setTimeout').mockImplementation(() => 1);
  connectDownloadReady(document);
  const links = document.querySelectorAll('a');
  for (const link of links) link.addEventListener('click', (event) => event.preventDefault());
  links[0]!.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));
  links[1]!.dispatchEvent(new MouseEvent('click', { button: 0, bubbles: true, cancelable: true }));

  expect(timer.mock.calls.filter(([, delay]) => delay === 500)).toHaveLength(2);
  timer.mockClear();
  links[0]!.dispatchEvent(new MouseEvent('click', { button: 0, ctrlKey: true, bubbles: true }));

  expect(timer.mock.calls.filter(([, delay]) => delay === 500)).toHaveLength(0);
});
it('就绪页导航延迟执行，缺少目标时不安排导航', () => {
  document.body.innerHTML =
    '<a data-download-ready-href="/en/download/ready/"></a><a data-download-ready-href=""></a>';
  const assign = vi.fn();
  const timer = vi.fn((fn: () => void) => {
    fn();
    return 1;
  });
  vi.stubGlobal('window', { location: { assign }, setTimeout: timer });
  try {
    connectDownloadReady(document);
    for (const link of document.querySelectorAll('a')) {
      link.addEventListener('click', (event) => event.preventDefault());
      link.dispatchEvent(new MouseEvent('click', { button: 0, cancelable: true }));
    }

    expect(assign).toHaveBeenCalledExactlyOnceWith('/en/download/ready/');
    expect(timer).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
