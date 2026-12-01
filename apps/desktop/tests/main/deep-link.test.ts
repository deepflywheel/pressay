import { describe, expect, it } from 'vitest';

import {
  findDeepLinkInArgv,
  parseDeepLink,
  parseHandoffTicket,
} from '../../src/main/runtime/deep-link.js';

/**
 * Deep Chain Analysis.
 *
 * This code was completely non-existent before: `setAsDefaultProtocolClient` registered the protocol, but there was no actual implementation.
 * Receiver, so when macOS returns the link, the application remains silent. Therefore, it is necessary to cover the aspect of "what is parsed".
 * Also cover "where it was received" – missing one of the two delivery paths means nothing.
 */
describe('parseDeepLink', () => {
  it('auth 链接进账号分支', () => {
    expect(parseDeepLink('pressay://auth/callback?token=abc')).toEqual({ kind: 'auth' });
  });

  it('已知的 Hub 分区映射成路由', () => {
    expect(parseDeepLink('pressay://settings')).toEqual({ kind: 'hub', route: '/settings' });
    expect(parseDeepLink('pressay://history')).toEqual({ kind: 'hub', route: '/history' });
    expect(parseDeepLink('pressay://dictionary')).toEqual({ kind: 'hub', route: '/dictionary' });
  });

  it('onboarding 单独一条路径', () => {
    expect(parseDeepLink('pressay://onboarding')).toEqual({ kind: 'onboarding' });
  });

  it('三斜杠写法与两斜杠等价', () => {
    // It's common for the backend to add an extra slash when concatenating links, and this shouldn't cause the link to fail to open.
    expect(parseDeepLink('pressay:///settings')).toEqual({ kind: 'hub', route: '/settings' });
  });

  it('大写 Settings 深链仍打开设置路由', () => {
    expect(parseDeepLink('pressay://Settings')).toEqual({ kind: 'hub', route: '/settings' });
  });

  it('不认识的分区回主页而不是打不开', () => {
    expect(parseDeepLink('pressay://whatever')).toEqual({ kind: 'hub', route: '/home' });
    expect(parseDeepLink('pressay://')).toEqual({ kind: 'hub', route: '/home' });
  });

  it('别的协议一律不处理', () => {
    // Never open windows from any https links as if they were internal links of your own company.
    expect(parseDeepLink('https://pressay.ai/settings')).toBeNull();
    expect(parseDeepLink('pressayx://settings')).toBeNull();
    expect(parseDeepLink('不是链接')).toBeNull();
  });
});

describe('findDeepLinkInArgv', () => {
  it('从一串启动参数里挑出深链', () => {
    // Location is not fixed: Electron inserts the switches into the argv itself, and the number of parameters before and after packaging also differs.
    const argv = [
      '/path/to/Pressay',
      '--user-data-dir=/tmp/x',
      'pressay://auth/callback',
      '--no-sandbox',
    ];

    expect(findDeepLinkInArgv(argv)).toBe('pressay://auth/callback');
  });

  it('没有深链时返回 null', () => {
    expect(findDeepLinkInArgv(['/path/to/Pressay', '--no-sandbox'])).toBeNull();
  });

  it('不把只是提到 pressay 的参数当成深链', () => {
    expect(findDeepLinkInArgv(['--user-data-dir=/tmp/pressay-e2e'])).toBeNull();
  });
});

/**
 * Website ticket: Compare protocol, host, and path item by item. Credentials are read only from the fragment.
 * Any extra query, username, password, or second fragment key has no legitimate source, and will be rejected.
 */
describe('parseHandoffTicket', () => {
  const ticket = 'T'.repeat(43);

  it('只接受 auth/handoff 且 fragment 里恰好一个 43 位票据', () => {
    expect(parseHandoffTicket(`pressay://auth/handoff#ticket=${ticket}`)).toBe(ticket);
    expect(parseHandoffTicket(`pressay-dev://auth/handoff#ticket=${ticket}`, 'pressay-dev:')).toBe(
      ticket,
    );
  });

  it('协议、host、path 任一不符即拒绝', () => {
    expect(parseHandoffTicket(`pressay-dev://auth/handoff#ticket=${ticket}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://auth/google#ticket=${ticket}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://handoff#ticket=${ticket}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://auth/handoff/extra#ticket=${ticket}`)).toBeNull();
  });

  it('票据不在 fragment、形状不对、带 query 或第二个键都拒绝', () => {
    expect(parseHandoffTicket(`pressay://auth/handoff?ticket=${ticket}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://auth/handoff#ticket=${'t'.repeat(42)}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://auth/handoff#ticket=${ticket}&next=evil`)).toBeNull();
    expect(parseHandoffTicket(`pressay://auth/handoff#other=${ticket}`)).toBeNull();
    expect(parseHandoffTicket(`pressay://user:pass@auth/handoff#ticket=${ticket}`)).toBeNull();
    expect(parseHandoffTicket('pressay://auth/handoff')).toBeNull();
    expect(parseHandoffTicket('not a url')).toBeNull();
  });
});
