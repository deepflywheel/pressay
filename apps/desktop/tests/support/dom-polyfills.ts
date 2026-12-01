/**
 * Two sets of browser APIs missing from jsdom.
 *
 * The React Aria dependency of HeroUI directly calls the selection indicator and the pop-up entry/exit functions in the segmented control.
 * `element.getAnimations()`: Whether the ResizeObserver event queue overflows for HeroUI's segmented controls.
 * Both browsers and Electron exist, but the testing environment is missing. Here, it is added: "No animations in progress" and "Size never changes".
 * Empty implementation, affecting only the jsdom environment; product code is unaffected.
 */
if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    value: (): Animation[] => [],
  });
}

if (typeof window !== 'undefined' && typeof window.ResizeObserver !== 'function') {
  class InertResizeObserver {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  }
  Object.defineProperty(window, 'ResizeObserver', {
    configurable: true,
    value: InertResizeObserver,
  });
  Object.defineProperty(globalThis, 'ResizeObserver', {
    configurable: true,
    value: InertResizeObserver,
  });
}

/** HeroUI Toast uses media queries to determine the layout; jsdom does not have system media environments. */
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener(): void {},
      removeListener(): void {},
      addEventListener(): void {},
      removeEventListener(): void {},
      dispatchEvent(): boolean {
        return true;
      },
    }),
  });
}
