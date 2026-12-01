import { useMemo, useState, type ReactNode } from 'react';

import { Checkbox, CheckboxGroup, SearchField } from '@heroui/react';

import { searchLanguages, TRANSCRIPTION_LANGUAGES, type LanguageOption } from '@pressay/contracts';

import { Modal, ModalBody } from './modal.js';
import { useDesktopLocalization } from './i18n.js';

/**
 * Language selection.
 *
 * Since a dropdown list for the language directory makes it difficult to search and compare, a search box and a selected top list are provided.
 * So add a search box + the list selected at the top, and gray out the remaining items when the upper limit is reached.
 * Make the inability to click visible, rather than just a lack of response.
 */
interface LanguagePickerProps {
  open: boolean;
  title: string;
  description?: string;
  selected: readonly string[];
  max: number;
  catalog?: readonly LanguageOption[];
  single?: boolean;
  isDisabled?: boolean;
  onClose: () => void;
  onChange: (next: string[]) => void;
}

export function LanguagePicker(props: LanguagePickerProps): ReactNode {
  return (
    <Modal
      open={props.open}
      onClose={props.onClose}
      title={props.title}
      description={props.description}
    >
      <LanguagePickerContent {...props} />
    </Modal>
  );
}

/** The same language directory can be embedded in the next step of the management pop-up, maintaining a modal layer with the same focus boundary. */
export function LanguagePickerContent({
  title,
  selected,
  max,
  catalog = TRANSCRIPTION_LANGUAGES,
  single = false,
  isDisabled = false,
  onClose,
  onChange,
}: Omit<LanguagePickerProps, 'open' | 'description'>): ReactNode {
  const { t } = useDesktopLocalization();
  const [query, setQuery] = useState('');

  const options = useMemo(() => {
    const matched = searchLanguages(query, catalog);
    // Selected pinned: When the user comes back to modify the settings, they should be able to see at a glance what they have selected.
    const chosen = matched.filter((language) => selected.includes(language.code));
    const rest = matched.filter((language) => !selected.includes(language.code));
    return [...chosen, ...rest];
  }, [catalog, query, selected]);

  const atLimit = !single && selected.length >= max;

  const toggle = (code: string): void => {
    if (single) {
      onChange([code]);
      onClose();
      return;
    }
    if (selected.includes(code)) {
      onChange(selected.filter((item) => item !== code));
      return;
    }
    if (atLimit) return;
    onChange([...selected, code]);
  };

  return (
    <>
      <div className="mt-4">
        <SearchField
          fullWidth
          variant="secondary"
          aria-label={t('language.search_count', { count: catalog.length })}
          value={query}
          onChange={setQuery}
          isDisabled={isDisabled}
          autoFocus
        >
          <SearchField.Group>
            <SearchField.SearchIcon />
            <SearchField.Input
              placeholder={t('language.search_count', { count: catalog.length })}
            />
            <SearchField.ClearButton />
          </SearchField.Group>
        </SearchField>
        {single ? null : (
          <div className="mt-2 flex items-center justify-between text-xs text-muted">
            <span>{t('language.selected_count', { count: selected.length, max })}</span>
            {atLimit ? <span>{t('language.at_limit')}</span> : null}
          </div>
        )}
      </div>

      <ModalBody className="mt-2 max-h-[320px]">
        {options.length === 0 ? (
          <p className="px-3 py-10 text-center text-sm text-muted">{t('language.empty')}</p>
        ) : (
          <CheckboxGroup
            aria-label={title}
            value={[...selected]}
            onChange={(next) => {
              // Only one option can be checked or unchecked at a time: identify the changed option and apply the same switching rule (upper limit, single selection, or off).
              const changed =
                next.find((code) => !selected.includes(code)) ??
                selected.find((code) => !next.includes(code));
              if (changed) toggle(changed);
            }}
            isDisabled={isDisabled}
            variant="secondary"
            className="gap-0.5"
          >
            {options.map((language) => (
              <LanguageRow
                key={language.code}
                language={language}
                disabled={atLimit && !selected.includes(language.code)}
              />
            ))}
          </CheckboxGroup>
        )}
      </ModalBody>
    </>
  );
}

/**
 * In the HeroUI checkbox group, `Checkbox` is the entire label for the checkbox; you can switch between them by clicking on any of them.
 * Selected options are only represented by the HeroUI checkbox, with a hover effect applied at the bottom (Selected options do not have a neutral background).
 */
function LanguageRow({
  language,
  disabled,
}: {
  language: LanguageOption;
  disabled: boolean;
}): ReactNode {
  return (
    <Checkbox value={language.code} isDisabled={disabled} className="mt-0 w-full">
      <Checkbox.Content className="w-full gap-3 rounded-2xl px-3 py-2.5 transition-colors hover:bg-default">
        <Checkbox.Control>
          <Checkbox.Indicator />
        </Checkbox.Control>
        {/* One language per line, only write its own name; the English name is only used for searching. */}
        <span
          data-user-content
          lang={language.code}
          className="min-w-0 flex-1 truncate text-sm font-medium text-foreground"
        >
          {language.native}
        </span>
      </Checkbox.Content>
    </Checkbox>
  );
}
