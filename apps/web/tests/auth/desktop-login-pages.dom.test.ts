// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DesktopCompletion from '../../src/react/desktop-completion';
import DesktopLogin from '../../src/react/desktop-login';
import { click, mount, prerender, settle, wait, type Mounted } from '../support/react-dom';

/**
 * Interactive islands on the pricing, collection, desktop handover, and completion pages: The processes are covered by their respective unit tests.
 * This section demonstrates the connection between the HeroUI control and the workflow—when a button is pressed, the registered workflow action is invoked, and the text, visibility, and disabled status of the workflow are reflected in the component.
 */
let mounted: Mounted | undefined;
let assign: ReturnType<typeof vi.fn>;
let replace: ReturnType<typeof vi.fn>;
function at(pathname: string, { hash = '', search = '', hostname = 'pressay.ai' } = {}) {
  assign = vi.fn();
  replace = vi.fn();
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, pathname, hash, search, hostname, assign, replace },
  });
}
beforeEach(() => {
  at('/en/pricing/');
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('桌面登录完成页', () => {
  const copy = {
    title: 'Return to Pressay',
    pending: 'Confirming…',
    ready: 'Ready',
    hint: 'Return to app',
    open: 'Open Pressay',
    invalid: 'Retry from app',
    failed: 'Failed',
    cancelled: 'Cancelled',
  };

  it('注销取消仅把错误交回应用，不触发登录', async () => {
    const flow = 'f'.repeat(43);
    at('/en/login-complete/', {
      hash: '#oauth_flow=' + flow + '&oauth_error=cancelled',
      search: '?app=production&deletion=1',
    });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    mounted = await mount(DesktopCompletion, { copy });
    await wait(300);
    expect(assign).toHaveBeenCalledWith('pressay://auth/browser#flow=' + flow + '&error=cancelled');
  });

  it('读到回跳票据之前是页面级等待：Spinner 配一句短状态，不先说已失效', async () => {
    const before = prerender(DesktopCompletion, { copy });

    expect(before.querySelector('[data-completion-message] .spinner')).not.toBeNull();
    expect(before.querySelector('[data-completion-message]')?.textContent).toBe('Confirming…');
    expect(before.body.textContent).not.toContain('Retry from app');
    at('/en/login-complete/', { search: '?app=production' });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    mounted = await mount(DesktopCompletion, { copy });
    await settle();

    expect(mounted.container.querySelector('[data-completion-message] .spinner')).toBeNull();
    expect(mounted.container.querySelector('[data-completion-message]')?.textContent).toBe(
      'Retry from app',
    );
  });

  it('有效凭证：先清掉地址里的凭证，再唤起 App；手动按钮同样唤起', async () => {
    const proof = `#oauth_flow=${'f'.repeat(43)}&oauth_ticket=${'t'.repeat(43)}`;
    at('/en/login-complete/', { hash: proof, search: '?app=production' });
    const replaceState = vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    mounted = await mount(DesktopCompletion, { copy });
    await settle();
    const $ = (selector: string) => mounted!.container.querySelector<HTMLElement>(selector)!;

    expect(replaceState).toHaveBeenCalled();
    expect($('[data-completion-title]').textContent).toBe('Ready');
    expect($('[data-completion-message]').textContent).toBe('Return to app');
    expect($('[data-completion-open]').hidden).toBe(false);

    await wait(300);

    expect(assign).toHaveBeenCalledWith(`pressay://auth/google${proof}`);

    await click($('[data-completion-open]'));

    expect(assign).toHaveBeenCalledTimes(2);
  });
});

describe('App 发起登录的交接页', () => {
  const user = {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    email: 'test@example.com',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  const props = {
    loginHref: '/en/login/',
    locale: 'en-US',
    title: 'Continue in Pressay',
    body: 'Confirm',
    pending: 'Checking…',
    redirect: 'Opening {provider}…',
    accountTemplate: 'Continue as {email}',
    open: 'Open Pressay',
    change: 'Use another account',
    failed: 'Sign-in could not continue',
  };

  it('已登录：显示账户并给出「打开 Pressay」「换个账户」；按下打开即签票回 App', async () => {
    const flow = 'f'.repeat(43),
      challenge = 'c'.repeat(43);
    at('/en/desktop-login/', { hash: `#flow=${flow}&challenge=${challenge}` });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/handoff-tickets')
          ? new Response(JSON.stringify({ ticket: 't'.repeat(43) }), { status: 200 })
          : new Response(JSON.stringify({ user }), { status: 200 }),
      ),
    );
    mounted = await mount(DesktopLogin, props);
    await settle();
    const $ = (selector: string) => mounted!.container.querySelector<HTMLElement>(selector)!;

    expect($('[data-status]').textContent).toBe('Continue as test@example.com');
    expect($('[data-open]').hidden).toBe(false);
    expect($('[data-change-account]').hidden).toBe(false);
    expect($('[data-return]').hidden).toBe(true);
    await click($('[data-open]'));
    await settle();

    expect(assign).toHaveBeenCalledWith(
      `pressay://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
    );
  });

  it('确认账户是页面级等待（Spinner 配短状态）；按下打开时它自带 pending 转圈，换个账户只禁用', async () => {
    const before = prerender(DesktopLogin, props);

    expect(before.querySelector('[data-status] .spinner')).not.toBeNull();
    expect(before.querySelector('[data-status]')?.textContent).toBe('Checking…');
    const flow = 'f'.repeat(43),
      challenge = 'c'.repeat(43);
    at('/en/desktop-login/', { hash: `#flow=${flow}&challenge=${challenge}` });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    let issue: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) =>
        url.endsWith('/handoff-tickets')
          ? new Promise<Response>((resolve) => {
              issue = resolve;
            })
          : Promise.resolve(new Response(JSON.stringify({ user }), { status: 200 })),
      ),
    );
    mounted = await mount(DesktopLogin, props);
    await settle();
    const $ = (selector: string) => mounted!.container.querySelector<HTMLElement>(selector)!;

    expect($('[data-status] .spinner')).toBeNull();
    await click($('[data-open]'));
    await settle();

    expect($('[data-open]').getAttribute('data-pending')).toBe('true');
    expect($('[data-open] .spinner')).not.toBeNull();
    expect($('[data-change-account]').hasAttribute('data-pending')).toBe(false);
    expect(($('[data-change-account]') as HTMLButtonElement).disabled).toBe(true);
    issue(new Response(JSON.stringify({ ticket: 't'.repeat(43) }), { status: 200 }));
    await settle();

    expect(assign).toHaveBeenCalledWith(
      `pressay://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`,
    );
    expect($('[data-open]').hasAttribute('data-pending')).toBe(false);
  });

  it('交接失败时说明失败并给出回到 App 的链接', async () => {
    at('/en/desktop-login/', { hash: '#bad' });
    vi.spyOn(history, 'replaceState').mockImplementation(() => {});
    mounted = await mount(DesktopLogin, props);
    await settle();
    const $ = (selector: string) => mounted!.container.querySelector<HTMLElement>(selector)!;

    expect($('[data-status]').textContent).toBe('Sign-in could not continue');
    expect($('[data-return]').hidden).toBe(false);
    expect($('[data-return]').getAttribute('href')).toBe('pressay://auth/browser');
  });
});
