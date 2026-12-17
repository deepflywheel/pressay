import { Icon } from '@iconify/react';
import chevronDownIcon from '@iconify-icons/gravity-ui/chevron-down';
import barsIcon from '@iconify-icons/gravity-ui/bars';
import {
  Alert,
  Button,
  Card,
  Chip,
  type ChipVariants,
  DangerIcon,
  Description,
  Drawer,
  Dropdown,
  InfoIcon,
  Label,
  ListBox,
  Modal,
  Select,
  Skeleton,
  Spinner,
  Table,
  TextArea,
  TextField,
  Typography,
} from '@heroui/react';
import type { AdminUser, DisplayLocale } from '@pressay/contracts';
import React from 'react';

import { useI18n } from './i18n.js';

/**
 * HeroUI component shared across pages by Admin.
 *
 * Appearance details are only available in the product behavior: colors, rounded corners, shadows, and styles are all taken from the HeroUI default theme.
 * Here, only decisions are made on "which information uses which HeroUI component and which semantic color", without drawing any approximations.
 */

/**
 * The Pressay symbol “Transparent P” represents the same geometric and optical transformations as the brand/logo/mark.svg symbol.
 * Asset currentColor, color determined by the calling location: accent blue on the page surface.
 */
export function PressayMark({
  size = 28,
  className,
}: {
  size?: number;
  className?: string;
}): React.JSX.Element {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      viewBox="0 0 48 48"
      width={size}
    >
      <g transform="translate(-0.00382865 2.24592851) scale(0.99497735)">
        <rect x="10.5" y="7" width="7" height="34" rx="3.5" fill="currentColor" />
        <path
          d="M14 10 A12.85 9 0 0 1 14 28"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
        />
        <path
          d="M29.41862607 6.53584893 C32.89362014 9.43639601 35.55 14.01495181 35.55 19 C35.55 23.98504819 32.89362014 28.56360399 29.41862607 31.46415107"
          stroke="currentColor"
          strokeWidth="4.4"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );
}

/**
 * One card per metric: The `article` format is easy to locate per card, and the HeroUI Card (`surface`) is used for the surface.
 * Tag is Card.Description, value is HeroUI Typography; `data-metric-value` is the test anchor point for the value.
 * The rounded corners are set to 16px according to the KPI cards in the Pro Dashboard.
 */
export function MetricCard({
  label,
  value,
  description,
}: {
  label: string;
  value: string;
  description?: string;
}): React.JSX.Element {
  return (
    <Card<'article'>
      className="admin-metric rounded-2xl"
      render={(props) => <article {...props} />}
    >
      <Card.Description<'small'>
        className="admin-metric-label"
        render={(props) => <small {...props} />}
      >
        {label}
      </Card.Description>
      <Typography className="admin-metric-value" data-metric-value="" weight="semibold">
        {value}
      </Typography>
      {description && <Card.Description>{description}</Card.Description>}
    </Card>
  );
}

export interface SelectOption {
  readonly id: string;
  readonly label: string;
}

/**
 * Single-select dropdown: HeroUI Select + ListBox. Both the label and value can be read aloud by screen readers (triggerable name = current value + label).
 * Option ID is the value written back; the selected option indicates with a checkmark next to HeroUI.
 */
export function OptionSelect({
  label,
  options,
  value,
  onChange,
  className,
  triggerClassName,
  fullWidth,
  variant = 'primary',
}: {
  label: string;
  options: readonly SelectOption[];
  value: string;
  onChange(value: string): void;
  className?: string;
  triggerClassName?: string;
  fullWidth?: boolean;
  /** Place it directly at the bottom of the page for primary use; place it on the surface or overlay (cards, drawers, dialog boxes) for secondary use. */
  variant?: 'primary' | 'secondary';
}): React.JSX.Element {
  return (
    <Select
      className={className}
      fullWidth={fullWidth}
      onChange={(key) => {
        if (key !== null) onChange(String(key));
      }}
      value={value}
      variant={variant}
    >
      <Label>{label}</Label>
      <Select.Trigger className={triggerClassName}>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map((option) => (
            <ListBox.Item id={option.id} key={option.id} textValue={option.label}>
              {option.label}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

/** Single-choice toolbar menu sharing the table menus' button, arrow and leading selection mark. */
export function ToolDropdown({
  label,
  options,
  value,
  onChange,
  unknown,
}: {
  label: string;
  options: readonly SelectOption[];
  value: string;
  onChange(value: string): void;
  unknown?: 'loading' | 'failed';
}): React.JSX.Element {
  const selected = options.find((option) => option.id === value)?.label ?? '—';
  return (
    <Dropdown>
      <Button
        aria-label={`${label}: ${unknown ? '—' : selected}`}
        className="whitespace-nowrap"
        isDisabled={unknown !== undefined || options.length === 0}
        size="sm"
        variant="tertiary"
      >
        <span className="admin-filter-value">
          {unknown === 'loading' ? (
            <Skeleton className="my-1 h-3 w-12 rounded-lg" />
          ) : unknown === 'failed' ? (
            '—'
          ) : (
            selected
          )}
        </span>
        <DropdownChevron />
      </Button>
      <Dropdown.Popover className="admin-tool-menu" placement="bottom start">
        <Dropdown.Menu
          aria-label={label}
          selectionMode="single"
          disallowEmptySelection
          selectedKeys={options.some((option) => option.id === value) ? [value] : []}
          onAction={(key) => {
            if (String(key) !== value) onChange(String(key));
          }}
        >
          {options.map((option) => (
            <Dropdown.Item id={option.id} key={option.id} textValue={option.label}>
              <Dropdown.ItemIndicator />
              <Label>{option.label}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

export function DropdownChevron(): React.JSX.Element {
  return <Icon aria-hidden="true" icon={chevronDownIcon} width={16} height={16} />;
}

type ButtonProps = React.ComponentProps<typeof Button>;

/**
 * Submit Button: Official Loading Example for HeroUI Button — When `isPending`, a `current`-colored Spinner is displayed inside the button, with the text retaining the action name.
 * During the pending period, React Aria integrates pressing and implicit form submission, keeping the button focused and providing accessibility announcements for screen readers; the accessible name of Spinner varies with the interface language.
 */
export function PendingButton({
  isPending,
  children,
  ...props
}: Omit<ButtonProps, 'children' | 'isPending'> & {
  isPending: boolean;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <Button {...props} isPending={isPending}>
      {({ isPending: pending }) => (
        <>
          {pending ? <Spinner aria-label={t('common.process')} color="current" size="sm" /> : null}
          {children}
        </>
      )}
    </Button>
  );
}

/** Navigation button icon for narrow-screen top bar: inline three-horizontal line icon, color matching the button's foreground color (currentColor). */
export function MenuIcon(): React.JSX.Element {
  return <Icon aria-hidden="true" icon={barsIcon} className="size-4" />;
}

/**
 * Block loading: HeroUI Skeleton occupies the space for the shape that will appear.
 * The skeleton is a whole inert block (not visible or focusable for screen readers), and the screen reader only hears the same short status message.
 */
export function LoadingSkeleton({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div aria-busy="true">
      <Typography className="sr-only" role="status">
        {label}
      </Typography>
      <div aria-hidden="true" inert>
        {children}
      </div>
    </div>
  );
}

/** Metric Card Skeleton: The same card, same grid and row height as MetricCard, with only the labels and values replaced by Skeleton bars. */
export function MetricSkeletons({ count }: { count: number }): React.JSX.Element {
  return (
    <div className="metrics">
      {Array.from({ length: count }, (_, index) => (
        <Card className="admin-metric rounded-2xl" key={index}>
          <Skeleton className="my-0.5 h-4 w-3/5 rounded-lg" />
          <Skeleton className="my-1 h-6 w-2/5 rounded-lg" />
        </Card>
      ))}
    </div>
  );
}

/** Table Skeleton: HeroUI Table default primary shell, headers and cells are all Skeleton bars, with the number of columns and rows determined by the upcoming table. */
export function TableSkeleton({
  label,
  columns,
  rows,
}: {
  label: string;
  columns: number;
  rows: number;
}): React.JSX.Element {
  const keys = Array.from({ length: columns }, (_, index) => index);
  return (
    <Table className="admin-table">
      <Table.ScrollContainer>
        <Table.Content aria-label={label}>
          <Table.Header>
            {keys.map((key) => (
              <Table.Column id={`c${key}`} isRowHeader={key === 0} key={key}>
                <Skeleton className="h-3 w-16 rounded-lg" />
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body>
            {Array.from({ length: rows }, (_, row) => (
              <Table.Row id={`r${row}`} key={row}>
                {keys.map((key) => (
                  <Table.Cell key={key}>
                    <Skeleton className={`h-4 rounded-lg ${key === 0 ? 'w-36' : 'w-20'}`} />
                  </Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}

/** List Card Skeleton (Needs attention, operation records): The same 16px rounded Card, with two Skeletons per row, one primary and one secondary. */
export function ListSkeleton({ rows }: { rows: number }): React.JSX.Element {
  return (
    <Card className="admin-list-skeleton rounded-2xl">
      {Array.from({ length: rows }, (_, index) => (
        <div className="admin-list-skeleton-row" key={index}>
          <Skeleton className="h-4 w-48 rounded-lg" />
          <Skeleton className="h-3 w-72 max-w-full rounded-lg" />
        </div>
      ))}
    </Card>
  );
}

/** Failure description: HeroUI danger prompt bar, can include a recovery action; the action follows the official example of HeroUI Alert, using the sm danger button with the same color state. */
export function ErrorAlert({
  children,
  action,
  className,
  role,
}: {
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  role?: 'alert';
}): React.JSX.Element {
  return (
    <Alert className={className} role={role} status="danger">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>{children}</Alert.Title>
      </Alert.Content>
      {action}
    </Alert>
  );
}

type ChipColor = NonNullable<ChipVariants['color']>;

/**
 * The entitlement source badge for Pro represents Pressay itself and uses the soft accent-blue variant.
 * Separate coverage is a temporary state that requires operational attention, classified as warning soft; free is neutral. None of these three are successfully reused.
 */
export const ENTITLEMENT_CHIP_COLORS = {
  free: 'default',
  pro: 'accent',
} as const satisfies Record<AdminUser['entitlementSource'], ChipColor>;

/** Provider start/stop is a status, not a ownership: enabled takes success soft, disabled takes neutral; neither is highlighted in blue. */
export const PROVIDER_STATUS_CHIP_COLORS = {
  enabled: 'success',
  disabled: 'default',
} as const satisfies Record<'enabled' | 'disabled', ChipColor>;

/** Status badges in tables and lists: The same badge for Pro templates is sm soft. */
export function StatusChip({
  color,
  children,
}: {
  color: ChipColor;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Chip color={color} size="sm" variant="soft">
      {children}
    </Chip>
  );
}

/**
 * Write Operation Dialog Box: HeroUI Modal (Mask click and Esc close, focus selection handled by react-aria).
 * Mounted by the parent level as needed; mounting triggers the opening; closing only calls the parent level to uninstall.
 *
 * Structure follows the official HeroUI Modal form example: 40px status icon → title → faded color description → field → right-aligned
 * Secondary「Cancel」+ Main operation. The close button in the upper right corner is still called「Close».
 * The status icon is based on the Modal form example, with an accent soft style (color「Emphasized Blue」dialog box status icon). For disabling such destructive writing operations, a danger soft style is used.
 * The icon is provided by HeroUI.
 */
export const DIALOG_ICON_CLASSES = {
  accent: 'bg-accent-soft text-accent-soft-foreground',
  danger: 'bg-danger-soft text-danger-soft-foreground',
} as const;

export function AdminDialog({
  status,
  heading,
  description,
  action,
  onClose,
  children,
}: {
  status: keyof typeof DIALOG_ICON_CLASSES;
  heading: string;
  description: string;
  /** Unique main operation, located at the far right. */
  action: React.ReactNode;
  onClose(): void;
  children: React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const Icon = status === 'danger' ? DangerIcon : InfoIcon;
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Modal.Container size="md">
        <Modal.Dialog>
          <Modal.CloseTrigger aria-label={t('common.close')} />
          <Modal.Header>
            <Modal.Icon className={DIALOG_ICON_CLASSES[status]}>
              <Icon className="size-5" />
            </Modal.Icon>
            <Modal.Heading>{heading}</Modal.Heading>
          </Modal.Header>
          <Modal.Body className="admin-dialog-body">
            <Typography className="admin-dialog-description" color="muted" type="body-sm">
              {description}
            </Typography>
            {children}
          </Modal.Body>
          <Modal.Footer>
            <Button slot="close" variant="secondary">
              {t('common.cancel')}
            </Button>
            {action}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

/**
 * Reason for write operation: 3–500 words, prompt for field description if less than 3 words.
 *
 * Both fields in cards and dialog boxes should use the HeroUI secondary field (default filled): The primary field should have the same color as surface/overlay.
 * Will blend in with the surface it is placed on in dark colors.
 */
export function ReasonField({
  value,
  onChange,
  placeholder,
  hint,
}: {
  value: string;
  onChange(value: string): void;
  placeholder: string;
  hint: boolean;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <TextField
      fullWidth
      maxLength={500}
      minLength={3}
      onChange={onChange}
      value={value}
      variant="secondary"
    >
      <Label>{t('operation.reason')}</Label>
      <TextArea placeholder={placeholder} rows={3} />
      {hint ? <Description>{t('operation.reason_hint')}</Description> : null}
    </TextField>
  );
}

export function formatTime(value: string | null, locale: DisplayLocale): string {
  return value
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
        new Date(value),
      )
    : '—';
}

export function DetailDrawer({
  title,
  open,
  onClose,
  wide = false,
  children,
}: {
  title: string;
  open: boolean;
  onClose(): void;
  wide?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useI18n();
  return (
    <Drawer.Backdrop
      isOpen={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <Drawer.Content placement="left">
        <Drawer.Dialog
          className={wide ? 'admin-detail-drawer timing-detail-drawer' : 'admin-detail-drawer'}
        >
          <Drawer.CloseTrigger aria-label={t('common.close')} />
          <Drawer.Header className="admin-detail-header">
            <Drawer.Heading>{title}</Drawer.Heading>
          </Drawer.Header>
          <Drawer.Body className="admin-detail-body">{children}</Drawer.Body>
        </Drawer.Dialog>
      </Drawer.Content>
    </Drawer.Backdrop>
  );
}
