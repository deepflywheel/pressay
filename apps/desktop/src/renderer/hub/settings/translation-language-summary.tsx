import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Chip } from '@heroui/react';
import { findLanguage } from '@pressay/contracts';

/** Retain the full names according to the actual control width, and reserve +N for the remaining languages that cannot be placed. */
export function TranslationLanguageSummary({
  languages,
  emptyLabel,
}: {
  languages: readonly string[];
  emptyLabel: string;
}): ReactNode {
  const names = languages.map((code) => findLanguage(code)?.native ?? code);
  const root = useRef<HTMLSpanElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(names.length);
  const signature = JSON.stringify(names);
  useLayoutEffect(() => {
    const element = root.current;
    const measurements = measure.current;
    if (!element || !measurements) return;
    const update = (): void => {
      const width = element.getBoundingClientRect().width;
      if (width <= 0) return;
      const candidates = [...measurements.querySelectorAll<HTMLElement>('[data-prefix]')];
      const badge =
        measurements.querySelector<HTMLElement>('[data-badge]')?.getBoundingClientRect().width ?? 0;
      let count = candidates.length;
      while (
        count > 1 &&
        candidates[count - 1]!.getBoundingClientRect().width +
          (count < candidates.length ? badge + 8 : 0) >
          width
      )
        count--;
      setVisible(count);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    void document.fonts?.ready.then(update);
    return () => observer.disconnect();
  }, [signature]);
  const count = Math.min(visible, names.length);
  return (
    <span
      ref={root}
      data-user-content
      className="relative flex min-w-0 flex-1 items-center gap-2"
      title={names.join('、')}
    >
      <span data-user-content className="min-w-0 flex-1 truncate">
        {names.length ? names.slice(0, Math.max(1, count)).join('、') : emptyLabel}
      </span>
      {names.length > count ? (
        <Chip size="sm" className="shrink-0" data-testid="translation-language-overflow">
          +{names.length - count}
        </Chip>
      ) : null}
      <span
        ref={measure}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-2 whitespace-nowrap"
      >
        {names.map((_, index) => (
          <span data-prefix key={index}>
            {names.slice(0, index + 1).join('、')}
          </span>
        ))}
        <Chip data-badge size="sm">
          +{Math.max(1, names.length - 1)}
        </Chip>
      </span>
    </span>
  );
}
