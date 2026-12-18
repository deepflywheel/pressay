import { Button, Dropdown } from '@heroui/react';
import { useHydrated } from './hydrated';

interface Props {
  label: string;
  items: { href: string; label: string }[];
}

export default function HomeMenu({ label, items }: Props) {
  const hydrated = useHydrated();
  return (
    <Dropdown>
      <Button
        isIconOnly
        isDisabled={!hydrated}
        variant="ghost"
        size="sm"
        aria-label={label}
        data-home-menu
      >
        <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
          <path
            d="M2 7h16M2 13h16"
            fill="none"
            stroke="currentColor"
            strokeLinecap="round"
            strokeWidth="1.7"
          />
        </svg>
      </Button>
      <Dropdown.Popover placement="bottom end">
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
