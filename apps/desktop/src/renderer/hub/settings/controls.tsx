import type { ReactNode } from 'react';

import { Button, Label, ListBox, Select as HeroSelect } from '@heroui/react';

import { useSettingControlLabel } from './setting-row.js';
import { ExternalLinkIcon } from '../../shared/icons.js';

/**
 * Set the control format on the right side of the interface.
 *
 * Only these are intentional: Any entry that requires "selecting a value" is a trigger box for HeroUI `Select` — the dropdown for in-place list expansion.
 * The pop-up selector and shortcut key recording box are designed in the same format; the in-app action uses HeroUI buttons to navigate the entire line of text in the browser, ending with an upward-pointing arrow.
 * The button at the end is set to a smaller size of 32px using HeroUI. The entry button is set to the default large size of 36px using HeroUI `Select`. Both buttons are aligned to the same line on the right edge.
 */

/** Select entrance with uniform width: The dropdown menu, pop-up selector, and shortcut key recording box have the same width, with the right edge aligned to form a straight line. */
export const PICKER_WIDTH = 228;

/**
 * Set actions within a line: check for updates, start boot, upgrade, delete accounts. Three color schemes for HeroUI small buttons:
 * Use the primary button for upgrades within the account pane.
 * The destruction entry is taken from `danger-soft`, and the actual destruction is confirmed in `danger`; the rest is `tertiary`.
 */
export function PillButton({
  label,
  tone = 'default',
  disabled = false,
  onClick,
}: {
  label: string;
  tone?: 'default' | 'upsell' | 'danger' | 'update';
  disabled?: boolean;
  onClick: () => void;
}): ReactNode {
  const settingLabel = useSettingControlLabel();

  return (
    <Button
      data-tone={tone}
      isDisabled={disabled}
      variant={
        tone === 'upsell' || tone === 'update'
          ? 'primary'
          : tone === 'danger'
            ? 'danger-soft'
            : 'tertiary'
      }
      size="sm"
      aria-label={settingLabel && settingLabel !== label ? `${settingLabel}：${label}` : label}
      onPress={onClick}
      className="shrink-0"
    >
      {label}
    </Button>
  );
}

/**
 * Click on another layer to select an entry (pop up selector, shortcut key recording): Trigger the same HeroUI `Select` trigger box as the adjacent dropdown.
 *, same width, same height, same rounded corners, same background color, content aligned left, truncated for extra length.
 *
 * It does not expand the list in place: The opening and closing are controlled by a switch. Pressing (clicking, entering a newline, pressing space, using direction keys) only hands the "to open" task to `onPress`.
 * Open their respective popups; there are no list items, so explicitly allow an empty collection. Otherwise, React Aria will swallow the press.
 * After the pop-up closes, React Aria returns the focus to this trigger box. `chevron` Finalizing the HeroUI down arrow, no recording box.
 */
export function PickerButton({
  label,
  chevron = true,
  onPress,
  children,
}: {
  /** Barrier-free name; the visual content represents the value itself, and the name should convey the meaning of "which one this is". */
  label: string;
  chevron?: boolean;
  onPress: () => void;
  children: ReactNode;
}): ReactNode {
  return (
    <HeroSelect
      data-picker-trigger
      aria-label={label}
      variant="secondary"
      allowsEmptyCollection
      isOpen={false}
      onOpenChange={(open) => {
        if (open) onPress();
      }}
      style={{ width: PICKER_WIDTH }}
      className="shrink-0"
    >
      {/* What is displayed is a pop-up instead of a list: Screen reader reports the pop-up type as 'dialog'. */}
      <HeroSelect.Trigger aria-haspopup="dialog">
        {/* Without list items, React Aria will mark the value as placeholder: The actual value is the current setting, and the field's foreground color is set as normal, not the placeholder gray. */}
        <HeroSelect.Value className="min-w-0 overflow-hidden text-field-foreground">
          {() => (
            <span className="flex min-w-0 flex-1 items-center gap-2 truncate">{children}</span>
          )}
        </HeroSelect.Value>
        {chevron ? <HeroSelect.Indicator /> : null}
      </HeroSelect.Trigger>
    </HeroSelect>
  );
}

/** The entrance of the pop-up selector. The same width as the dropdown: clicking on it should always result in "select one," not two different options. */
export function ValueBox({
  value,
  overflowCount = 0,
  onClick,
}: {
  value: string;
  /** The number of items that cannot be displayed is represented by `+N` to avoid stretching the display box. */
  overflowCount?: number;
  onClick: () => void;
}): ReactNode {
  const settingLabel = useSettingControlLabel();

  return (
    <PickerButton label={settingLabel ? `${settingLabel}：${value}` : value} onPress={onClick}>
      <span className="min-w-0 flex-1 truncate">{value}</span>
      {overflowCount > 0 ? (
        <span className="shrink-0 text-xs text-muted">+{overflowCount}</span>
      ) : null}
    </PickerButton>
  );
}

/**
 * sm dropdown in HeroUI Pro toolbar (Dashboard「Last 2 weeks»): The same `Select` trigger box receives 32px, 12/500.
 * HeroUI `Select` does not have size options; the Pro template simply folds the trigger box like this.
 */
const SMALL_TRIGGER_CLASS = 'h-auto min-h-0 px-3 py-1.5 text-xs font-medium';

/**
 * Select one from the fixed options: HeroUI `Select`.
 * Items marked with `noLocalize` (such as language names) are displayed as is in both the list and the selected values, without being translated.
 */
export function Select<TValue extends string>({
  value,
  options,
  description,
  width = PICKER_WIDTH,
  label,
  showLabel = false,
  size = 'md',
  variant = 'secondary',
  onChange,
}: {
  value: TValue;
  /** `noLocalize` items not included in the documentation translator: Special names such as language names must be displayed as they are. */
  options: readonly {
    readonly value: string;
    readonly label: string;
    readonly description?: string;
    readonly noLocalize?: boolean;
  }[];
  description?: string;
  /** Trigger box width: Set a uniform width for all elements; the tool row (with a retention period for history) will have a width based on its own content. */
  width?: number;
  label?: string;
  /** The tool row does not have a visible title for the row: The tag is listed on the left side of the trigger box as HeroUI `Label`, and it is also a accessibility name. */
  showLabel?: boolean;
  /** Set the line height to 36px by default; use Pro's sm 32px for tool lines. */
  size?: 'sm' | 'md';
  /** Place on a white card or mat with `secondary` (gray background without shadow), and directly on the bottom of the page with `primary` (white background with shadow). */
  variant?: 'primary' | 'secondary';
  onChange: (value: TValue) => void;
}): ReactNode {
  const accessibleLabel = useSettingControlLabel(label);
  const selected = options.find((option) => option.value === value);
  const visibleLabel = showLabel && accessibleLabel !== undefined;

  return (
    <HeroSelect
      aria-label={visibleLabel ? undefined : accessibleLabel}
      value={value}
      onChange={(key) => {
        const next = options.find((option) => option.value === key);
        if (next) onChange(next.value as TValue);
      }}
      variant={variant}
      style={visibleLabel ? undefined : { width }}
      className={visibleLabel ? 'shrink-0 flex-row items-center gap-2' : 'shrink-0'}
    >
      {visibleLabel ? <Label className="whitespace-nowrap">{accessibleLabel}</Label> : null}
      <HeroSelect.Trigger
        style={visibleLabel ? { width } : undefined}
        className={size === 'sm' ? SMALL_TRIGGER_CLASS : undefined}
      >
        <HeroSelect.Value className="min-w-0 overflow-hidden">
          {() => (
            <span
              className="truncate"
              {...(selected?.noLocalize ? { 'data-no-localize': true } : {})}
            >
              {selected?.label}
            </span>
          )}
        </HeroSelect.Value>
        <HeroSelect.Indicator />
      </HeroSelect.Trigger>
      <HeroSelect.Popover className={description ? 'min-w-80' : undefined}>
        <ListBox>
          {options.map((option) => (
            <ListBox.Item
              key={option.value}
              id={option.value}
              textValue={option.label}
              {...(option.noLocalize ? { 'data-no-localize': true } : {})}
            >
              {option.description ? (
                <div className="flex flex-col gap-1">
                  <Label>{option.label}</Label>
                  <span className="text-xs text-muted">{option.description}</span>
                </div>
              ) : (
                option.label
              )}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
        {description ? <p className="px-3 py-2 text-xs text-muted">{description}</p> : null}
      </HeroSelect.Popover>
    </HeroSelect>
  );
}

/**
 * A line opened in the browser. The entire line can be clicked: This line does nothing else; shrinking the click target to the end of the line will only leave an empty area to click on.
 * The consistent end-of-line symbol is an upward-facing arrow—it indicates "will leave Pressay," which is not the same as the Chevron symbol used to enter the selector.
 */
export function LinkRow({
  title,
  onOpen,
  icon: Icon = ExternalLinkIcon,
}: {
  title: string;
  onOpen: () => void;
  icon?: typeof ExternalLinkIcon;
}): ReactNode {
  return (
    <Button
      variant="ghost"
      fullWidth
      onPress={onOpen}
      className="group -mx-2 h-auto min-h-[56px] w-[calc(100%+16px)] justify-between gap-6 rounded-2xl px-2 text-left"
    >
      <span className="text-sm font-medium text-foreground">{title}</span>
      <Icon
        size={16}
        className="shrink-0 text-muted transition-colors group-hover:text-foreground"
      />
    </Button>
  );
}
