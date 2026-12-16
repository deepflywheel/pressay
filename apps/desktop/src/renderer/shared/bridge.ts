import { useEffect, useState } from 'react';

import type { DesktopBridge } from '../../shared/ipc-contract.js';

/**
 * The only entry for the rendering layer to access the main process.
 *
 * The use of `window.pressay` is not direct, in order to provide a clear failure point for "Bridge Does Not Exist" –
 * When debugging a specific page in the browser, the cause can be immediately identified.
 * Instead of getting undefined in some deep component.
 */
export function bridge(): DesktopBridge {
  const instance = window.pressay;
  if (!instance) {
    throw new Error('Pressay 桥未注入：这个页面必须在 Electron 窗口中运行。');
  }
  return instance;
}

/**
 * Convert the recurring pattern of "first taking the current value, then subscribing to subsequent changes" into a hook.
 * The subscription function must return a subscription cancellation function; otherwise, repeated window openings will accumulate listeners.
 */
export function useBridgeState<TValue>(
  read: (api: DesktopBridge) => Promise<TValue>,
  subscribe: (api: DesktopBridge, listener: (value: TValue) => void) => () => void,
  initial: TValue,
): TValue {
  const [value, setValue] = useState<TValue>(initial);

  useEffect(() => {
    let active = true;
    const api = bridge();

    // A logout or account switch can arrive before the initial IPC read resolves.
    let receivedUpdate = false;
    void read(api).then((next) => {
      if (active && !receivedUpdate) setValue(next);
    });
    const unsubscribe = subscribe(api, (next) => {
      receivedUpdate = true;
      if (active) setValue(next);
    });

    return () => {
      active = false;
      unsubscribe();
    };
    // The read/subscribe operation is passed in by the caller with a stable reference (module-level function), and does not enter the dependency array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return value;
}

/** Read-only data (list type), with a manual refresh function. */
export function useBridgeQuery<TValue>(
  read: (api: DesktopBridge) => Promise<TValue>,
  initial: TValue,
): [TValue, () => void] {
  const [value, setValue] = useState<TValue>(initial);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let active = true;
    void read(bridge()).then((next) => {
      if (active) setValue(next);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  return [value, () => setNonce((current) => current + 1)];
}
