import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@heroui/react';
import { ChevronDownIcon, ChevronUpIcon } from '../shared/icons.js';
import { findLanguage } from '@pressay/contracts';
import { useDesktopLocalization } from '../shared/i18n.js';

/** The list is located in the window layout, and the expanded size is reported through the same SurfaceSize route, without extending beyond the window to create a portal. */
export function CapsuleTranslationTarget({
  language,
  languages,
  onSelect,
}: {
  language: string;
  languages: readonly string[];
  onSelect: (language: string) => Promise<boolean>;
}): ReactNode {
  const { t } = useDesktopLocalization();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = surface.current;
    const inner = content.current;
    if (!outer || !inner) return;
    const measure = (): void => {
      const rect = inner.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      outer.style.width = `${rect.width}px`;
      outer.style.height = `${rect.height}px`;
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(inner);
    return () => observer.disconnect();
  }, [open, language, languages, failed]);
  const name = (code: string) => findLanguage(code)?.native ?? code;
  const select = async (code: string): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      if (await onSelect(code)) setOpen(false);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div ref={surface} className="capsule-translation-target dark" data-expanded={open}>
      <div ref={content} className="capsule-translation-content">
        {open ? (
          <>
            <div className="flex items-center justify-between gap-4 px-2 pb-1">
              <span className="text-sm">{t('modes.target_heading')}</span>
              <Button
                size="sm"
                variant="ghost"
                isIconOnly
                aria-label={t('modes.target')}
                aria-expanded={true}
                isDisabled={busy}
                onPress={() => setOpen(false)}
              >
                <ChevronUpIcon size={14} />
              </Button>
            </div>
            <div className="flex flex-col gap-1" role="group" aria-label={t('modes.target')}>
              {languages.map((code) => (
                <Button
                  key={code}
                  size="sm"
                  variant="ghost"
                  fullWidth
                  className="capsule-translation-option justify-start"
                  isDisabled={busy}
                  aria-pressed={code === language}
                  onPress={() => void select(code)}
                >
                  <bdi data-user-content lang={code}>
                    {name(code)}
                  </bdi>
                </Button>
              ))}
            </div>
          </>
        ) : (
          <Button
            size="sm"
            variant="ghost"
            aria-label={t('modes.target')}
            aria-expanded={false}
            isDisabled={busy}
            onPress={() => setOpen(!open)}
          >
            {t('modes.target_value', { language: name(language) })}
            <ChevronDownIcon size={14} />
          </Button>
        )}
        {failed ? (
          <p role="alert" className="max-w-64 px-2 pt-2 text-sm text-danger">
            {t('translation_setup.save_failed')}
          </p>
        ) : null}
      </div>
    </div>
  );
}
