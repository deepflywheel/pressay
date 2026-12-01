import { useEffect, type ReactNode, type RefObject } from 'react';

import { Avatar, Card, TextArea } from '@heroui/react';

import type { DisplayLocale } from '@pressay/contracts';

import { t } from '../../shared/i18n.js';

import type { PracticeExample } from './practice-examples.js';

/**
 * Practice host: Editable draft or read-only article selection area.
 *
 * Seven exercises share this window; write scenarios to insert or replace, read-only articles only provide selected areas.
 * The input box is real—the voice shortcut keys read the selected area here, and the replacements written back occur within this textarea.
 * Not a piece of fabricated text. The read-only results are delivered through official notification, and the article is not overwritten.
 */
export function PracticeHost({
  locale,
  example,
  fieldRef,
  value,
  onChange,
  onSelect,
  readOnly = false,
  contentLanguage,
}: {
  locale: DisplayLocale;
  example: PracticeExample;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChange: (value: string) => void;
  onSelect?: () => void;
  readOnly?: boolean;
  /** Practice materials declare the text language for screen readers, without changing the interface language. */
  contentLanguage?: string;
}): ReactNode {
  useEffect(() => {
    fieldRef.current?.focus({ preventScroll: true });
  }, [fieldRef]);
  // Only one message response is provided in Slack, informing the user of what will be returned this time.
  const incoming =
    example.id === 'fillers'
      ? {
          name: t(locale, 'onboarding.fillers_incoming_name'),
          text: t(locale, 'onboarding.fillers_incoming_text'),
        }
      : null;

  return (
    <Card
      data-testid="onboarding-practice-host"
      className="onboarding-practice-host min-h-0 gap-0 overflow-hidden p-0"
    >
      <Card.Header
        data-testid="practice-app-header"
        className="min-h-12 shrink-0 flex-row items-center gap-2.5 border-b border-separator px-5 py-3"
      >
        <img
          data-testid="practice-app-icon"
          src={`./app-icons/${example.icon}.webp`}
          alt=""
          width={28}
          height={28}
          className="size-7 shrink-0 object-contain"
          draggable={false}
        />
        <span className="text-sm font-semibold text-foreground">{example.app}</span>
      </Card.Header>

      <Card.Content className="min-h-0 flex-1 gap-0 px-5 py-5">
        {incoming ? <IncomingMessage name={incoming.name} text={incoming.text} /> : null}
        {/* Text skipped for the document translator; accessible tags are product copywriting, translated explicitly in the current language. The practice box is actually a HeroUI text field. */}
        <TextArea
          id="practice-message"
          ref={fieldRef}
          data-user-content
          lang={contentLanguage}
          data-testid="onboarding-practice-field"
          aria-label={t(locale, `onboarding.scene_${example.scene}_field`)}
          variant="secondary"
          fullWidth
          className="practice-field min-h-20 flex-1 resize-none overscroll-contain px-4 py-3 text-base leading-[1.8]"
          value={value}
          spellCheck={false}
          readOnly={readOnly}
          onChange={(event) => onChange(event.currentTarget.value)}
          onSelect={onSelect}
        />
      </Card.Content>
    </Card>
  );
}

/** Letter: HeroUI's first character avatar, personal names, and a sentence; the avatar does not use photos or third-party images, and changes with the interface language's names. */
function IncomingMessage({ name, text }: { name: string; text: string }): ReactNode {
  return (
    <div data-testid="practice-incoming-message" className="mb-4 flex shrink-0 items-center gap-3">
      <Avatar aria-hidden>
        <Avatar.Fallback className="text-base font-semibold text-muted">
          {Array.from(name)[0]}
        </Avatar.Fallback>
      </Avatar>
      <div className="min-w-0 leading-snug">
        <p className="text-sm font-semibold text-foreground">{name}</p>
        <p className="text-sm text-muted">{text}</p>
      </div>
    </div>
  );
}

/**
 * Replace a piece of code into the input box, and notify the host's undo stack of this action.
 *
 * Go to `execCommand('insertText')` instead of directly changing the value: Only in this way can ⌘Z return to the text before selection.
 *. If the command is unavailable, return to `setRangeText` and manually send an input event.
 * Synchronize controlled components.
 */
export function replaceFieldRange(
  field: HTMLTextAreaElement,
  start: number,
  end: number,
  replacement: string,
): void {
  field.focus({ preventScroll: true });
  field.setSelectionRange(start, end);
  let inserted = false;
  try {
    inserted =
      typeof document.execCommand === 'function' &&
      document.execCommand('insertText', false, replacement);
  } catch {
    inserted = false;
  }
  if (!inserted) {
    field.setRangeText(replacement, start, end, 'end');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

/**
 * Replace the selected text in the practice box with the rewritten result.
 *
 * Use the location recorded during reporting first, and then search according to the original text; if neither method works, it indicates that the user has changed the text before the results are returned.
 * Append to the end, without guessing a position to overwrite other characters.
 */
export function applyPracticeEdit(
  field: HTMLTextAreaElement,
  selection: string,
  replacement: string,
  hint: { readonly start: number; readonly end: number } | null,
): void {
  const value = field.value;
  let start = -1;
  let end = -1;
  if (hint && value.slice(hint.start, hint.end) === selection) {
    start = hint.start;
    end = hint.end;
  } else {
    const at = value.indexOf(selection);
    if (at >= 0) {
      start = at;
      end = at + selection.length;
    }
  }
  if (start < 0) {
    start = value.length;
    end = value.length;
    replacement = value.length > 0 ? `\n${replacement}` : replacement;
  }
  replaceFieldRange(field, start, end, replacement);
}

/** No selection, click still oral: The text is written at the cursor position, following the same rules as other parts of the product. */
export function insertAtCaret(field: HTMLTextAreaElement, text: string): void {
  const start = Math.min(field.selectionStart, field.selectionEnd);
  const end = Math.max(field.selectionStart, field.selectionEnd);
  replaceFieldRange(field, start, end, text);
}
