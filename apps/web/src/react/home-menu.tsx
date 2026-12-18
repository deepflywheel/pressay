import { Button, Dropdown } from '@heroui/react';
import { useHydrated } from './hydrated';

interface Props {
  label: string;
  footer?: boolean;
  items: { href: string; label: string }[];
}

export default function HomeMenu({ label, items, footer = false }: Props) {
  const hydrated = useHydrated();
  return (
    <Dropdown>
      <Button
        isIconOnly={!footer}
        isDisabled={!hydrated}
        variant="ghost"
        size="sm"
        aria-label={label}
        data-home-menu={footer ? undefined : true}
        data-policy-menu={footer || undefined}
      >
        {footer ? (
          <>
            {label}
            <svg width="12" height="12" viewBox="0 0 14 14" aria-hidden="true">
              <path
                d="M2 5 7 10 12 5"
                fill="none"
                stroke="currentColor"
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="1.5"
              />
            </svg>
          </>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
            <path
              d="M2 7h16M2 13h16"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeWidth="1.7"
            />
          </svg>
        )}
      </Button>
      <Dropdown.Popover placement={footer ? 'top end' : 'bottom end'}>
        <Dropdown.Menu aria-label={label}>
          {items.map((item) => (
            <Dropdown.Item key={item.href} id={item.href} href={item.href} textValue={item.label}>
              {item.label}
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
