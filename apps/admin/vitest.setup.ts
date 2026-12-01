/**
 * The missing browser API for jsdom only affects the testing environment; the product code is not affected. In the node environment, it is an empty operation.
 *
 * - `ResizeObserver`: The list container for HeroUI Tabs uses ScrollShadow to detect overflow, and it is directly constructed during mounting.
 *   "Without any size changes."
 * - `element.getAnimations()`: React Aria reads the ongoing animations in the segmented selection indicators and pop-up transitions.
 *   "No ongoing animations."
 * - `CSS.escape`: React Aria uses `data-key` to position collection items based on selectors. Complies with the CSSOM specification.
 *   (https://drafts.csswg.org/cssom/#serialize-an-identifier) Implementation, consistent with browser behavior.
 * - `document.elementFromPoint`: After mounting HeroUI InputOTP (input-otp), it checks whether the password manager logo covers the input box.
 *   Treat the missing result as no element at that point, following the website test helper in apps/web/tests/support/react-dom.ts.
 */
if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
}

if (typeof Element !== 'undefined' && typeof Element.prototype.getAnimations !== 'function') {
  Object.defineProperty(Element.prototype, 'getAnimations', {
    configurable: true,
    value: (): Animation[] => [],
  });
}

/** CSSOM「serialize an identifier」。 */
function cssEscape(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x0000) {
      result += '�';
    } else if (
      (code >= 0x0001 && code <= 0x001f) ||
      code === 0x007f ||
      (index === 0 && code >= 0x0030 && code <= 0x0039) ||
      (index === 1 && code >= 0x0030 && code <= 0x0039 && value.charCodeAt(0) === 0x002d)
    ) {
      result += `\\${code.toString(16)} `;
    } else if (index === 0 && value.length === 1 && code === 0x002d) {
      result += `\\${value.charAt(index)}`;
    } else if (
      code >= 0x0080 ||
      code === 0x002d ||
      code === 0x005f ||
      (code >= 0x0030 && code <= 0x0039) ||
      (code >= 0x0041 && code <= 0x005a) ||
      (code >= 0x0061 && code <= 0x007a)
    ) {
      result += value.charAt(index);
    } else {
      result += `\\${value.charAt(index)}`;
    }
  }
  return result;
}

if (typeof window !== 'undefined' && typeof globalThis.CSS?.escape !== 'function') {
  Object.defineProperty(globalThis, 'CSS', {
    configurable: true,
    value: { ...globalThis.CSS, escape: cssEscape },
  });
}

if (typeof document !== 'undefined') document.elementFromPoint ??= () => null;
