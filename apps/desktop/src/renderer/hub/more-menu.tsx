import { Children, isValidElement, useRef, type ReactElement, type ReactNode } from 'react';

import { Button, Dropdown, Label } from '@heroui/react';

import { MoreIcon } from '../shared/icons.js';

/**
 * In-line "More" menu: HeroUI `Dropdown`, use this entry.
 *
 * The menu is held by the page—only one menu can be opened on the same page at a time, and the background color is changed accordingly.
 * There are three ways to dismiss the menu: click outside the menu, press Esc, or select an item. The movement of the direction keys between menu items is handled by React Aria.
 * When an item is selected, first collapse it and return the focus to the "More" button, then perform the action: the menu item is uninstalled along with the menu.
 * If the pop-up remembers a menu item, the focus will be lost after it closes.
 */

interface MoreMenuItemProps {
  icon?: ReactNode;
  /** Destructive item (deletion) removes the HeroUI dangerous menu item: the icon is removed along with the text `danger`. */
  danger?: boolean;
  /** Handle moderately unavailable items: remain in their original positions but not selectable, and the menu does not jump to these items. */
  disabled?: boolean;
  onSelect: () => void;
  children: ReactNode;
}

/** Menu item declaration position: The actual rendering is collected by `MoreMenu` and then passed to the HeroUI collection component. */
export function MoreMenuItem(_props: MoreMenuItemProps): ReactNode {
  return null;
}

export function MoreMenu({
  label,
  variant = 'tertiary',
  open,
  onOpenChange,
  children,
}: {
  label: string;
  variant?: 'tertiary' | 'ghost';
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}): ReactNode {
  const button = useRef<HTMLButtonElement>(null);
  const items = Children.toArray(children).filter(
    (child): child is ReactElement<MoreMenuItemProps> =>
      isValidElement(child) && child.type === MoreMenuItem,
  );

  return (
    <Dropdown isOpen={open} onOpenChange={onOpenChange}>
      <Button
        ref={button}
        // The inline trigger takes the permanently visible sm tertiary icon button from the end of the HeroUI Pro order table row. The hit area extends outward by 36×36 using pseudo-elements.
        variant={variant}
        size="sm"
        isIconOnly
        aria-label={label}
        className="after:absolute after:-inset-0.5 after:content-['']"
      >
        <MoreIcon />
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={label}
          onAction={(key) => {
            const item = items[Number(key)];
            if (!item || item.props.disabled) return;
            onOpenChange(false);
            button.current?.focus();
            item.props.onSelect();
          }}
        >
          {items.map((item, index) => (
            <Dropdown.Item
              key={index}
              id={index}
              variant={item.props.danger ? 'danger' : 'default'}
              isDisabled={item.props.disabled === true}
              textValue={typeof item.props.children === 'string' ? item.props.children : undefined}
            >
              {item.props.icon ? (
                <span
                  className={`flex shrink-0 ${item.props.danger ? 'text-danger' : 'text-muted'}`}
                >
                  {item.props.icon}
                </span>
              ) : null}
              <Label>{item.props.children}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
