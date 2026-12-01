import { useEffect, useState } from 'react';

/**
 * Is the interactive component activated in the browser?
 *
 * Both during the build phase and before activation, it's false: during this period, the button is just HTML, and pressing it doesn't trigger any processing; the click is silently ignored.
 * A control that only acts after activation. This keeps HeroUI disabled, allowing users to see that "it's still in preparation". The first click after activation will take effect.
 * Controls that are already links (`href`) do not require it: navigation can still occur before activation.
 */
export function useHydrated(): boolean {
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  return hydrated;
}
