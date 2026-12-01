import { act, createElement, type ComponentType } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';

/**
 * Common foundation for mounting interactive islands (HeroUI / React Aria components) in jsdom.
 *
 * jsdom lacks several browser capabilities, which will be utilized by React Aria and input-otp: `CSS.escape` (read meta)
 * `ResizeObserver` and `elementFromPoint` (dimension tracking for input-otp and password manager avoidance), `PointerEvent` (pressing events, reverts to mouse event if missing).
 * Only the minimum viable proxy is supplemented here; the behavior of the components is not changed.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const cssGlobal = globalThis as { CSS?: { escape?: (value: string) => string } };
cssGlobal.CSS ??= {};
cssGlobal.CSS.escape ??= (value: string) => value.replace(/[^\w-]/gu, (char) => `\\${char}`);
if (typeof document !== 'undefined') document.elementFromPoint ??= () => null;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

export interface Mounted {
  readonly container: HTMLElement;
  readonly root: Root;
  unmount(): Promise<void>;
}

export async function mount<P extends object>(
  component: ComponentType<P>,
  props: P,
): Promise<Mounted> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(createElement(component, props));
  });
  return {
    container,
    root,
    async unmount() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

/**
 * Appearance during build phase (before activation): HTML rendered on the server side by components, without any effects running.
 * To prove that controls with actions only available before activation will not appear as clickable (clicking on them will not trigger any action).
 */
export function prerender<P extends object>(component: ComponentType<P>, props: P): Document {
  return new DOMParser().parseFromString(
    renderToString(createElement(component, props)),
    'text/html',
  );
}

/** Click in the act (React Aria treats clicks without a pointer sequence as virtual clicks, triggering onPress). */
export async function click(element: Element | null): Promise<void> {
  if (!(element instanceof HTMLElement)) throw new Error('要点击的元素不存在');
  await act(async () => {
    element.click();
  });
}

/** Real wait time (cooling down processes that are timed in seconds). */
export async function wait(ms: number): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** Let the suspended Promise and timer callback run through the act. */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

export { act };
