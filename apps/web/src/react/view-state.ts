/**
 * A small adapter that connects the "Process Controller Rewriting Page" to the React state.
 *
 * Processes for the receiving page, desktop handover page, and desktop completion page (react/claim-pro.ts, lib/desktop-login.ts, lib/desktop-completion.ts)
 * Only a few structured properties are recognized: text, visibility, disabled status, and click. These properties in the browser are implemented by the objects here, and writing to them updates the component state.
 * Pass the DOM node directly in the test. The process doesn't know whether it's dealing with React or DOM.
 */
export function textView(set: (value: string) => void): { textContent: string | null } {
  let value: string | null = null;
  return {
    get textContent() {
      return value;
    },
    set textContent(next) {
      value = next;
      set(next ?? '');
    },
  };
}

export interface ControlState {
  readonly hidden: boolean;
  readonly disabled: boolean;
  /** The request initiated by this control is in progress: The HeroUI button has a pending circle (marked as motion「animation」). */
  readonly pending?: boolean;
}

export interface ControlView {
  hidden: boolean;
  disabled: boolean;
  pending: boolean;
  href: string;
  addEventListener(type: 'click', listener: () => void): void;
}

/** controllable controls that can be displayed, disabled, marked as in transit, or clickable (with link addresses); clicks are forwarded by components to listeners registered in the process. */
export function controlView(
  initial: ControlState,
  set: (state: ControlState & { readonly href: string }) => void,
): ControlView & { press(): void } {
  let state = { pending: false, ...initial, href: '' };
  const listeners: Array<() => void> = [];
  const update = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch };
    set(state);
  };
  return {
    get hidden() {
      return state.hidden;
    },
    set hidden(hidden) {
      update({ hidden });
    },
    get disabled() {
      return state.disabled;
    },
    set disabled(disabled) {
      update({ disabled });
    },
    get pending() {
      return state.pending;
    },
    set pending(pending) {
      update({ pending });
    },
    get href() {
      return state.href;
    },
    set href(href) {
      update({ href });
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    press() {
      for (const listener of listeners) listener();
    },
  };
}
