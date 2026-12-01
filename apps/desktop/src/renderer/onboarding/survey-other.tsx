import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type CompositionEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';

import { Radio, TextArea } from '@heroui/react';

/** The upper limit of the "Other" self-filled description is the same number as the string(1..28) of contract `otherText`. */
export const SURVEY_OTHER_MAX_LENGTH = 28;

/**
 * Questionnaire Option Card: Following the official 「Delivery & Payment」example of HeroUI RadioGroup——
 * `surface` With a white background, transparent borders, `rounded-xl`. A single-choice dot remains within the card; when selected, take the `accent` border, and use the HeroUI semantic derived `accent-soft` for the background.
 * (The example is in light blue background, like in 'color' with 'light blue' emphasized), the keyboard focus is also highlighted with `accent` borders.)
 * Selected, hovered, and focus-related data-* state written on the label in React Aria.
 */
export const SURVEY_CHOICE_CLASS = [
  'flex min-h-[42px] w-full min-w-0 items-center gap-3 rounded-xl border border-transparent bg-surface py-2 pr-3 pl-4',
  'text-sm font-medium leading-[1.3] text-foreground transition-colors',
  'data-[selected=true]:border-accent data-[selected=true]:bg-accent-soft',
  'data-[focus-visible=true]:border-accent',
].join(' ');

/**
 * "Other" in the questionnaire (onboarding "Questionnaire", as typed): Click it to transform into a HeroUI input box in its original position.
 *
 * Three states: When not filling in, it shows an icon with "Other"; when selected and inputting, the same cell is replaced with HeroUI `TextArea`.
 * When filling in characters but not during input, the selected sentence is displayed on the card instead of the label. Choose another option and select it back; the text will still be displayed.
 *
 * The input field cannot be embedded within the radio button tag: In React Aria, pressing a radio button shifts the focus back to the radio button itself, preventing the input field from receiving focus.
 * So when entering, the single-choice option only takes visual precedence (still within the reading tree, still selected), and the input box appears as its sibling.
 * Maximum word count is friendly to input methods: No truncation during character combination, and truncation occurs only at the end of the character combination.
 */
export function SurveyOtherChoice({
  icon,
  label,
  placeholder,
  selected,
  text,
  onTextChange,
}: {
  icon: ReactNode;
  label: string;
  placeholder: string;
  selected: boolean;
  text: string;
  onTextChange: (text: string) => void;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  /** Before starting the group character, it should not be truncated. At the end of the group, it should be determined whether to truncate or not based on that situation. */
  const beforeComposition = useRef<string | null>(null);

  const hasText = text.trim().length > 0;
  const showInput = selected && editing;
  const showText = hasText && !showInput;

  useEffect(() => {
    if (!showInput) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [showInput]);

  // The selected option is a radio group; it only determines whether to enter the input after pressing it.
  const activate = (): void => {
    if (!selected) {
      // Enter directly without typing any characters; if you type a character, it will only be selected back, and you need to press again to make a change.
      setEditing(!hasText);
      return;
    }
    if (!editing) setEditing(true);
  };

  const change = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const next = event.target.value.replace(/[\r\n]+/gu, ' ');
    if (beforeComposition.current === null && next.length > SURVEY_OTHER_MAX_LENGTH) return;
    onTextChange(next);
  };

  const compositionStart = (event: CompositionEvent<HTMLTextAreaElement>): void => {
    beforeComposition.current = event.currentTarget.value;
  };

  const compositionEnd = (event: CompositionEvent<HTMLTextAreaElement>): void => {
    const before = beforeComposition.current ?? '';
    beforeComposition.current = null;
    const composed = event.currentTarget.value.replace(/[\r\n]+/gu, ' ');
    if (composed.length <= SURVEY_OTHER_MAX_LENGTH) onTextChange(composed);
    else
      onTextChange(
        before.length >= SURVEY_OTHER_MAX_LENGTH
          ? before
          : composed.slice(0, SURVEY_OTHER_MAX_LENGTH),
      );
  };

  const keyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    // Note: There is only one sentence: Enter without a new line; the Enter key in the input method acts as confirmation, and it is handled as usual by the input method.
    if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault();
  };

  return (
    <div className="onboarding-survey-other">
      <Radio
        value="other"
        aria-label={label}
        onPress={activate}
        className={showInput ? 'sr-only' : 'onboarding-survey-option'}
      >
        <Radio.Content
          data-survey-choice="other"
          data-editing={showInput ? 'true' : undefined}
          className={SURVEY_CHOICE_CLASS}
        >
          {showText ? (
            // User-written text: Do not translate the interface entry; writing "other" will not be translated as "Other".
            <span data-user-content className="onboarding-survey-other-text">
              {text}
            </span>
          ) : (
            <>
              {icon}
              <span className="line-clamp-2 min-w-0 flex-1 text-balance">{label}</span>
            </>
          )}
          <Radio.Control>
            <Radio.Indicator />
          </Radio.Control>
        </Radio.Content>
      </Radio>
      {showInput ? (
        <TextArea
          ref={input}
          data-survey-other-input
          rows={1}
          value={text}
          placeholder={placeholder}
          aria-label={label}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          fullWidth
          className="onboarding-survey-other-input"
          onChange={change}
          onCompositionStart={compositionStart}
          onCompositionEnd={compositionEnd}
          onKeyDown={keyDown}
          onFocus={() => setEditing(true)}
          onBlur={() => {
            setEditing(false);
            beforeComposition.current = null;
          }}
        />
      ) : null}
    </div>
  );
}
