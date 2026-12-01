import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Button, SearchField } from '@heroui/react';
import { CloseIcon } from '../shared/icons.js';
import { searchLanguages, OUTPUT_LANGUAGES } from '@pressay/contracts';
import { bridge } from '../shared/bridge.js';
import { useDesktopLocalization } from '../shared/i18n.js';
import { useSurfaceSize } from '../shared/surface.js';
import { NOTICE_SURFACE_INSET_PX } from '../../shared/surface-motion.js';
import type { TranslationSetupResult } from '../../shared/ipc-contract.js';

const common = ['en-US', 'zh-CN', 'zh-TW', 'ja', 'ko', 'fr-FR', 'de', 'es-ES'];
const languages = [...OUTPUT_LANGUAGES].sort((a, b) => {
  const rank = (code: string): number => {
    const index = common.indexOf(code);
    return index < 0 ? 1000 : index;
  };
  return rank(a.code) - rank(b.code);
});

export function TranslationPicker(): ReactNode {
  const { t } = useDesktopLocalization();
  const root = useRef<HTMLDivElement>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<
    Exclude<TranslationSetupResult, { ok: true }>['reason'] | null
  >(null);
  const saving = useRef(false);
  useSurfaceSize(root);
  useEffect(() => {
    let active = true;
    void bridge()
      .translationSetup.get()
      .then((value) => {
        if (active) setRequestId(value?.requestId ?? null);
      });
    return () => {
      active = false;
    };
  }, []);
  const close = (): void => {
    if (requestId) void bridge().translationSetup.cancel(requestId);
  };
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (requestId) void bridge().translationSetup.cancel(requestId);
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [requestId]);
  const filtered = useMemo(() => searchLanguages(query, languages), [query]);
  const select = async (language: string): Promise<void> => {
    if (!requestId || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await bridge().translationSetup.select(requestId, language);
      if (!result.ok) setError(result.reason);
    } catch {
      setError('save_failed');
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <div ref={root} className="translation-window" style={{ padding: NOTICE_SURFACE_INSET_PX }}>
      <section
        className="translation-picker dark"
        role="dialog"
        aria-modal="false"
        aria-labelledby="translation-title"
        aria-describedby="translation-description"
        aria-busy={busy}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 id="translation-title" className="text-base font-medium tracking-tight">
              {t('translation_setup.title')}
            </h1>
            <p id="translation-description" className="mt-1.5 text-sm text-muted">
              {t('translation_setup.description')}
            </p>
          </div>
          <Button
            isIconOnly
            size="sm"
            variant="ghost"
            aria-label={t('translation_setup.close')}
            onPress={close}
          >
            <CloseIcon />
          </Button>
        </div>
        <SearchField
          className="mt-4"
          fullWidth
          variant="secondary"
          aria-label={t('translation_setup.search')}
          value={query}
          onChange={setQuery}
          isDisabled={busy}
          autoFocus
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input placeholder={t('translation_setup.search')} />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        <div className="translation-options mt-2" aria-label={t('modes.target')}>
          {filtered.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted">{t('translation_setup.empty')}</p>
          ) : (
            filtered.map((language) => (
              <Button
                key={language.code}
                variant="ghost"
                className="h-10 w-full shrink-0 justify-start rounded-xl px-3 text-sm font-medium"
                lang={language.code}
                isDisabled={busy || !requestId}
                onPress={() => void select(language.code)}
              >
                <span data-user-content>{language.native}</span>
              </Button>
            ))
          )}
        </div>
        {error ? (
          <p role="alert" className="mt-3 text-sm text-danger">
            {t(`translation_setup.${error}`)}
          </p>
        ) : null}
      </section>
    </div>
  );
}
