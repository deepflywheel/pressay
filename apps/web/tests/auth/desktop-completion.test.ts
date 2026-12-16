// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { mountDesktopCompletion } from '../../src/lib/desktop-completion';
afterEach(() => {
  vi.useRealTimers();
});
const proof = `#oauth_flow=${'f'.repeat(43)}&oauth_ticket=${'t'.repeat(43)}`;
function setup(fragment = proof, app = 'development', host = '127.0.0.1', deletion = false) {
  document.body.innerHTML = '<h1></h1><p></p><button hidden></button>';
  const clear = vi.fn();
  const open = vi.fn();
  mountDesktopCompletion({
    deletion,
    hash: fragment,
    app,
    hostname: host,
    clear,
    open,
    title: document.querySelector('h1')!,
    message: document.querySelector('p')!,
    button: document.querySelector('button')!,
    copy: {
      ready: 'Ready',
      hint: 'Return to app',
      invalid: 'Retry from app',
      failed: 'Failed',
      cancelled: 'Cancelled',
    },
  });
  return { clear, open, button: document.querySelector('button')! };
}
it('pressay-rf-2026-09-22: 在打开固定应用程序前清除证书，并在过期后保持手动备份', () => {
  vi.useFakeTimers();
  const { clear, open, button } = setup();

  expect(clear).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(button.hidden).toBe(false);
  vi.advanceTimersByTime(300);

  expect(open).toHaveBeenCalledWith(`pressay-dev://auth/google${proof}`);
  button.click();

  expect(open).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(60000);

  expect(button.hidden).toBe(false);
  button.click();

  expect(open).toHaveBeenLastCalledWith('pressay-dev://auth/google');
});
it('注销复验回跳沿用五端浏览器协议，清除地址栏票据后才唤起应用', () => {
  vi.useFakeTimers();
  const { clear, open } = setup(proof, 'production', 'pressay.ai', true);
  expect(clear).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(300);
  expect(open).toHaveBeenCalledWith(
    'pressay://auth/browser#flow=' + 'f'.repeat(43) + '&ticket=' + 't'.repeat(43),
  );
});
it('生产模式仅打开生产方案', () => {
  vi.useFakeTimers();
  const { open } = setup(proof, 'production', 'pressay.ai');
  vi.advanceTimersByTime(300);

  expect(open).toHaveBeenCalledWith(`pressay://auth/google${proof}`);
});
it('本地释放完成，恢复后在生产应用中保持', () => {
  vi.useFakeTimers();
  const { clear, open, button } = setup(proof, 'production', '127.0.0.1');

  expect(clear).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(300);

  expect(open).toHaveBeenCalledWith(`pressay://auth/google${proof}`);
  vi.advanceTimersByTime(60000);
  button.click();

  expect(open).toHaveBeenLastCalledWith('pressay://auth/google');
});
it.each([
  [proof, 'development', '127.0.0.2'],
  [proof, 'production', '127.0.0.2'],
  [proof, 'production', 'localhost'],
  [proof, 'development', 'pressay.ai'],
  [proof, 'evil', '127.0.0.1'],
])('不信任的账号无法打开应用', (hash, app, host) => {
  vi.useFakeTimers();
  const { clear, open, button } = setup(hash, app, host);
  vi.runAllTimers();

  expect(clear).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(button.hidden).toBe(true);
});
it.each([
  ['', 'development', '127.0.0.1'],
  [proof + '&next=evil', 'development', '127.0.0.1'],
  ['#oauth_flow=f&oauth_ticket=t', 'production', 'pressay.ai'],
])('过期或无效的证明将手动返回至可信应用', (hash, app, host) => {
  vi.useFakeTimers();
  const { open, button } = setup(hash, app, host);
  vi.runAllTimers();

  expect(open).not.toHaveBeenCalled();
  expect(button.hidden).toBe(false);
  button.click();

  expect(open).toHaveBeenCalledWith(
    `${app === 'development' ? 'pressay-dev' : 'pressay'}://auth/google`,
  );
});
it('取消操作到达应用但未声明成功', () => {
  vi.useFakeTimers();
  const { open } = setup(`#oauth_flow=${'f'.repeat(43)}&oauth_error=cancelled`);

  expect(document.querySelector('h1')!.textContent).toBe('Cancelled');
  vi.advanceTimersByTime(300);

  expect(open).toHaveBeenCalledOnce();
});
it('reports a failed sign-in and still hands the flow back to the app', () => {
  vi.useFakeTimers();
  const failed = `#oauth_flow=${'f'.repeat(43)}&oauth_error=failed`;
  const { open } = setup(failed);

  expect(document.querySelector('h1')!.textContent).toBe('Failed');
  expect(document.querySelector('p')!.textContent).toBe('Retry from app');
  vi.advanceTimersByTime(300);

  expect(open).toHaveBeenCalledWith(`pressay-dev://auth/google${failed}`);
});
