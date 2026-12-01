import { describe, expect, it, vi } from 'vitest';
import { createDesktopOAuth } from '../src/desktop.js';

describe('desktop OAuth', () => {
  function setup() {
    let request: { flowId: string; codeChallenge: string; returnUrl: string };
    const accept = vi.fn();
    const discard = vi.fn(async () => {});
    const open = vi.fn(async () => {});
    const complete = vi.fn(async () => 'session');
    const flow = createDesktopOAuth({
      returnUrl: 'example://auth/google',
      start: async (input) => {
        request = input;
        return { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' };
      },
      open,
      complete,
      accept,
      discard,
    });
    return {
      flow,
      accept,
      discard,
      open,
      complete,
      callback: () =>
        `example://auth/google#oauth_flow=${request.flowId}&oauth_ticket=${'t'.repeat(43)}`,
    };
  }
  it('accepts only the current exact callback once', async () => {
    const s = setup();
    await s.flow.start();
    expect(await s.flow.receive(s.callback().replace('auth/google', 'auth/other'))).toBe(false);
    expect(s.complete).not.toHaveBeenCalled();
    expect(await s.flow.receive(s.callback())).toBe(true);
    await s.flow.receive(s.callback());
    expect(s.complete).toHaveBeenCalledTimes(1);
    expect(s.accept).toHaveBeenCalledWith('session');
  });
  it('does not accept a late session after cancellation', async () => {
    const s = setup();
    let finish!: (s: string) => void;
    s.complete.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await s.flow.start();
    const pending = s.flow.receive(s.callback());
    s.flow.cancel();
    finish('late');
    await pending;
    expect(s.accept).not.toHaveBeenCalled();
    expect(s.discard).toHaveBeenCalledWith('late');
  });
  it('does not let old cancellation terminate a new login', async () => {
    const s = setup();
    await s.flow.start();
    const old = s.callback().replace(/oauth_ticket=.*/, 'oauth_error=cancelled');
    await s.flow.start();
    expect(await s.flow.receive(old)).toBe(false);
    await s.flow.receive(s.callback());
    expect(s.accept).toHaveBeenCalledOnce();
  });
  it('rejects expired flows without exchanging', async () => {
    vi.useFakeTimers();
    try {
      const s = setup();
      await s.flow.start();
      vi.advanceTimersByTime(600_001);
      expect(await s.flow.receive(s.callback())).toBe(false);
      expect(s.complete).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
it('an obsolete exchange rejection does not fail the replacement flow', async () => {
  let input: { flowId: string };
  let reject!: (error: Error) => void;
  const accept = vi.fn();
  const flow = createDesktopOAuth({
    returnUrl: 'example://auth/google',
    start: async (value) => {
      input = value;
      return { authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' };
    },
    open: async () => {},
    complete: () =>
      new Promise<string>((_, fail) => {
        reject = fail;
      }),
    accept,
    discard: async () => {},
  });
  await flow.start();
  const receiving = flow.receive(
    `example://auth/google#oauth_flow=${input!.flowId}&oauth_ticket=${'t'.repeat(43)}`,
  );
  await flow.start();
  reject(new Error('old network failure'));
  await expect(receiving).resolves.toBe(false);
  flow.cancel();
});
it('a cancelled start failure cannot disturb the next login', async () => {
  let reject!: (error: Error) => void;
  const open = vi.fn(async () => {});
  const start = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    )
    .mockResolvedValue({ authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth' });
  const flow = createDesktopOAuth({
    returnUrl: 'example://auth/google',
    start,
    open,
    complete: async () => 'session',
    accept: () => {},
    discard: async () => {},
  });
  const old = flow.start();
  await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
  await flow.start();
  reject(new Error('obsolete network error'));
  await expect(old).resolves.toBeUndefined();
  expect(open).toHaveBeenCalledOnce();
  flow.cancel();
});
