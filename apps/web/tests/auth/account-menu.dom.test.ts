// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import AccountMenu, {
  HOVER_CLOSE_DELAY_MS,
  type AccountMenuProps,
} from '../../src/react/account-menu';
import { click, mount, settle, type Mounted } from '../support/react-dom';

/**
 * Page Header Account Entry: Login state is determined only by the same-origin Cookie session;
 * When logged in, the page header downloads, replacing with the user icon. The menu expands on hover, and retracts when leaving the page. Inside, there are options for email and "Log Out".
 * Log out first, cancel the issuance of the request, confirm according to the contract, DELETE, and then refresh on the current page.
 */
const props: AccountMenuProps = {
  accountLabel: 'Account',
  signOutLabel: 'Sign out',
  signOutTitle: 'Sign out of Pressay?',
  signOutBody: 'You can sign in again at any time.',
  signOutConfirm: 'Sign out',
  cancelLabel: 'Cancel',
  avatarEndpoint: '/api/v1/auth/website-sessions/current/avatar',
  sessionEndpoint: '/api/v1/auth/website-sessions/current',
  deleteEndpoint: '/api/v1/auth/website-sessions/current',
  deleteMethod: 'DELETE',
};

let mounted: Mounted | undefined;
let calls: string[];
let reload: ReturnType<typeof vi.fn>;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  calls = [];
  reload = vi.fn();
  document.body.innerHTML =
    '<header><a data-mac-download href="/en/download/">Download</a></header>';
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...window.location, reload },
  });
});
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function session(
  response: () => Promise<Response>,
  onDelete: () => Promise<Response> = async () => new Response(null, { status: 204 }),
) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push(method);
      return method === 'GET' ? response() : onDelete();
    }),
  );
}

const trigger = () => document.querySelector<HTMLButtonElement>('[data-session-menu] button')!;
const download = () => document.querySelector<HTMLElement>('header [data-mac-download]')!;

describe('页头账户入口', () => {
  it('重新聚焦已确认登出时忽略之前才返回的头像和邮箱，即使页头没有下载按钮', async () => {
    let resolve!: (response: Response) => void;
    const pending = new Promise<Response>((done) => {
      resolve = done;
    });
    download().remove();
    session(() => pending);
    mounted = await mount(AccountMenu, props);
    session(async () => json(401, {}));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    await act(async () =>
      resolve(json(200, { user: { email: 'late@example.com', avatarVersion: 'old' } })),
    );
    await settle();
    expect(trigger()).toBeNull();
  });

  it('官网只加载同源头像，重新聚焦发现会话失效后移除账户入口', async () => {
    vi.stubGlobal(
      'Image',
      class extends EventTarget {
        complete = true;
        naturalWidth = 16;
        src = '';
      },
    );
    session(async () => json(200, { user: { email: 'a@example.com', avatarVersion: 'v1' } }));
    mounted = await mount(AccountMenu, props);
    await settle();
    expect(trigger().querySelector('img')?.getAttribute('src')).toBe(
      props.avatarEndpoint + '?v=v1',
    );
    session(async () => json(401, {}));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    await settle();
    expect(trigger()).toBeNull();
  });

  it('未登录或会话接口不可用时保持公开站形态：不渲染用户图标，下载 CTA 照旧', async () => {
    session(async () => json(401, { code: 'unauthorized' }));
    mounted = await mount(AccountMenu, props);
    await settle();

    expect(document.querySelector('[data-session-menu]')).toBeNull();
    expect(download().hidden).toBe(false);
    await mounted.unmount();
    session(async () => {
      throw new TypeError('offline');
    });
    mounted = await mount(AccountMenu, props);
    await settle();

    expect(document.querySelector('[data-session-menu]')).toBeNull();
  });

  it('已登录：下载 CTA 让位给用户图标，悬停展开邮箱与登出，离开一拍后收起', async () => {
    session(async () => json(200, { user: { id: 'u1', email: 'owner@example.com' } }));
    mounted = await mount(AccountMenu, props);
    await settle();

    expect(trigger().getAttribute('aria-label')).toBe('Account');
    expect(download().hidden).toBe(true);
    const menu = document.querySelector<HTMLElement>('[data-session-menu]')!;
    await act(async () => {
      menu.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }),
      );
    });
    await settle();

    expect(document.querySelector('[data-session-email]')?.textContent).toBe('owner@example.com');
    expect(document.querySelector('[data-sign-out]')?.textContent).toBe('Sign out');
    // Pointer slides from profile to menu: After leaving the profile, enter the menu within a delay, with the menu remaining expanded.
    vi.useFakeTimers();
    await act(async () => {
      menu.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
      );
    });
    const popover = document.querySelector<HTMLElement>('[data-slot="dropdown-popover"]')!;
    await act(async () => {
      popover.dispatchEvent(
        new MouseEvent('mouseover', { bubbles: true, relatedTarget: document.body }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS * 2);
    });

    expect(document.querySelector('[data-session-email]')).not.toBeNull();
    await act(async () => {
      popover.dispatchEvent(
        new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }),
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(HOVER_CLOSE_DELAY_MS);
    });
    vi.useRealTimers();
    await settle();

    expect(document.querySelector('[data-session-email]')).toBeNull();
  });

  it('会话体缺邮箱或不是 JSON 时仍切到已登录形态，只是不显示邮箱', async () => {
    session(async () => new Response('not json', { status: 200 }));
    mounted = await mount(AccountMenu, props);
    await settle();
    await click(trigger());

    expect(document.querySelector('[data-session-email]')?.textContent).toBe('');
    await mounted.unmount();
    session(async () => json(200, { user: { id: 'u1' } }));
    mounted = await mount(AccountMenu, props);
    await settle();
    await click(trigger());

    expect(document.querySelector('[data-session-email]')?.textContent).toBe('');
  });

  it('登出先确认：取消不发请求；确认才 DELETE，成功或会话已失效都留在当前页刷新', async () => {
    for (const status of [204, 401]) {
      calls = [];
      session(
        async () => json(200, { user: { email: 'owner@example.com' } }),
        async () => new Response(null, { status }),
      );
      const changed = vi.fn();
      window.addEventListener('pressay:auth-changed', changed);
      mounted = await mount(AccountMenu, props);
      await settle();
      await click(trigger());
      await click(document.querySelector('[data-sign-out]'));
      await settle();
      expect(document.querySelector('[data-sign-out-dialog]')).not.toBeNull();
      expect(document.querySelector('[data-sign-out-dialog]')?.textContent).toContain(
        'Sign out of Pressay?',
      );
      await click(document.querySelector('[data-sign-out-cancel]'));
      await settle();
      expect(document.querySelector('[data-sign-out-dialog]')).toBeNull();
      expect(calls).toEqual(['GET']);
      await click(trigger());
      await click(document.querySelector('[data-sign-out]'));
      await settle();
      await click(document.querySelector('[data-sign-out-confirm]'));
      await settle();
      expect(calls).toEqual(['GET', 'DELETE']);
      expect(changed).toHaveBeenCalledOnce();
      expect(reload).toHaveBeenCalled();
      window.removeEventListener('pressay:auth-changed', changed);
      reload.mockClear();
      await mounted.unmount();
      mounted = undefined;
    }
  });

  it('确认框照 HeroUI AlertDialog 的 Sign out 示例：宽 400、右上关闭、accent 状态图标；提交中登出按钮转圈且不可再按', async () => {
    let finish: (response: Response) => void = () => undefined;
    session(
      async () => json(200, { user: { email: 'owner@example.com' } }),
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    mounted = await mount(AccountMenu, props);
    await settle();
    await click(trigger());
    await click(document.querySelector('[data-sign-out]'));
    await settle();
    const dialog = document.querySelector<HTMLElement>('[data-sign-out-dialog]')!;

    expect(dialog.className).toContain('sm:max-w-[400px]');
    expect(dialog.querySelector('[data-slot="alert-dialog-close-trigger"]')).not.toBeNull();
    expect(dialog.querySelector('[data-slot="alert-dialog-icon"]')?.className).toContain(
      'alert-dialog__icon--accent',
    );
    const confirm = () => document.querySelector<HTMLButtonElement>('[data-sign-out-confirm]')!;

    expect(confirm().className).toContain('button--primary');
    expect(confirm().querySelector('[data-slot="spinner"], .spinner')).toBeNull();
    await click(confirm());
    await settle();

    expect(confirm().getAttribute('data-pending')).toBe('true');
    expect(confirm().querySelector('.spinner')).not.toBeNull();
    await click(confirm());
    await settle();

    expect(calls).toEqual(['GET', 'DELETE']);
    await act(async () => {
      finish(new Response(null, { status: 500 }));
    });
    await settle();

    expect(confirm().hasAttribute('data-pending')).toBe(false);
    expect(confirm().querySelector('.spinner')).toBeNull();
  });

  it('登出失败（服务端错误或断网）保留登录态，确认按钮恢复可点', async () => {
    for (const fail of [
      async () => new Response(null, { status: 500 }),
      async () => {
        throw new TypeError('offline');
      },
    ]) {
      session(async () => json(200, { user: { email: 'owner@example.com' } }), fail);
      mounted = await mount(AccountMenu, props);
      await settle();
      await click(trigger());
      await click(document.querySelector('[data-sign-out]'));
      await settle();
      await click(document.querySelector('[data-sign-out-confirm]'));
      await settle();
      expect(reload).not.toHaveBeenCalled();
      expect(document.querySelector<HTMLButtonElement>('[data-sign-out-confirm]')!.disabled).toBe(
        false,
      );
      await mounted.unmount();
      mounted = undefined;
    }
  });
});

it('账户菜单账单入口直达当前语言页面，不触发退出确认', async () => {
  session(async () => json(200, { user: { email: 'owner@example.com' } }));
  mounted = await mount(AccountMenu, {
    ...props,
    billingLabel: 'Billing & subscription',
    billingHref: '/en/billing-subscription/',
  });
  await settle();
  await click(trigger());
  await settle();
  const billing = document.querySelector('[data-key="billing"]')!;

  expect(billing.getAttribute('href')).toBe('/en/billing-subscription/');
  await click(billing);
  await settle();

  expect(document.querySelector('[data-sign-out-dialog]')).toBeNull();
  expect(calls).toEqual(['GET']);
});
