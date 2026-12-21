import { Children, createContext, Fragment, useContext, useId, type ReactNode } from 'react';

import { Separator, Switch as HeroSwitch } from '@heroui/react';

const SettingRowLabelContext = createContext<{
  title: string;
  descriptionId: string | undefined;
} | null>(null);

/** Ensure that the controls on the right side of the setting row reuse the visible title on the left side, so that no barrier names are omitted individually. */
export function useSettingControlLabel(explicitLabel?: string): string | undefined {
  const row = useContext(SettingRowLabelContext);
  return explicitLabel ?? row?.title;
}

/** Set switch: HeroUI `Switch`. The accessible name is taken from the visible title in the corresponding setting row. */
export function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
}): ReactNode {
  const row = useContext(SettingRowLabelContext);

  return (
    <HeroSwitch
      isSelected={checked}
      onChange={onChange}
      aria-label={label ?? row?.title}
      aria-describedby={row?.descriptionId}
      className="shrink-0"
    >
      <HeroSwitch.Content>
        <HeroSwitch.Control>
          <HeroSwitch.Thumb />
        </HeroSwitch.Control>
      </HeroSwitch.Content>
    </HeroSwitch>
  );
}

/**
 * Setting item row. Left-side title, right-side control—the entire setting interface uses only this layout element.
 *
 * Controls are right-aligned and do not have a fixed width: the right edges of the switches, buttons, and selection entries are thus aligned on the same line.
 * The columns for old versions of controls are 228px wide, with the switch and button positioned differently within each column. As a result, there is no alignment line across the entire page.
 * Explanatory text should be reserved for lines that the reader must understand the consequences of. The rest of the lines should only contain titles—each line of small text competes for the same amount of attention.
 */
export function SettingRow({
  title,
  description,
  children,
}: {
  title: string;
  description?: ReactNode;
  children?: ReactNode;
}): ReactNode {
  const id = useId();
  const descriptionId = description ? id : undefined;
  return (
    <SettingRowLabelContext.Provider value={{ title, descriptionId }}>
      <div className="flex min-h-[56px] items-center justify-between gap-6 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-foreground">{title}</div>
          {/* Value and description: 12px `muted`, with a spacing of 4px from the title. */}
          {description ? (
            <div id={descriptionId} className="mt-1 max-w-[420px] text-xs leading-5 text-muted">
              {description}
            </div>
          ) : null}
        </div>
        {children ? (
          <div className="flex shrink-0 items-center justify-end gap-3">{children}</div>
        ) : null}
      </div>
    </SettingRowLabelContext.Provider>
  );
}

/**
 * Set up groups. One line for a quiet subtitle and several lines for the content. Groups are separated only by whitespace between them.
 *
 * Between adjacent lines in the same group, there is a 1px HeroUI `Separator` (HeroUI Pro Settings); no lines are drawn above the first line or below the last line.
 * Do not draw lines under the group title—the lines are only used to separate parallel lines, not to separate the group from its title. The title can be omitted.
 */
export function SettingSection({
  title,
  children,
}: {
  title?: string;
  children: ReactNode;
}): ReactNode {
  const rows = Children.toArray(children);
  return (
    <section>
      {title ? <h2 className="mb-1 text-xs font-medium text-muted">{title}</h2> : null}
      {rows.map((row, index) => (
        <Fragment key={index}>
          {index > 0 ? <Separator /> : null}
          {row}
        </Fragment>
      ))}
    </section>
  );
}
