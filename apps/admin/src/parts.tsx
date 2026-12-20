import { useI18n } from './i18n.js';

import type { ReactNode } from 'react';
import React from 'react';
import { Icon } from '@iconify/react';
import info from '@iconify-icons/gravity-ui/circle-info';
import down from '@iconify-icons/gravity-ui/chevron-down';
import prev from '@iconify-icons/gravity-ui/chevron-left';
import next from '@iconify-icons/gravity-ui/chevron-right';
import {
  Typography,
  Tooltip,
  Button,
  Dropdown,
  Avatar,
  SearchField,
  Label,
  Table,
  EmptyState,
} from '@heroui/react';
export const formatCount = (n: number | null | undefined) =>
  n == null ? '—' : n.toLocaleString('en-US');
export const formatUtc = (s: string | null | undefined, locale: string, short = false) =>
  !s
    ? '—'
    : new Date(s).toLocaleString(locale, {
        timeZone: 'UTC',
        month: locale === 'en-US' ? 'short' : 'numeric',
        day: 'numeric',
        ...(!short && { year: 'numeric' }),
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      });
export function SectionHeading({ children }: { children: ReactNode }) {
  return <Typography.Heading level={2}>{children}</Typography.Heading>;
}
export function Help({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip delay={100} closeDelay={80}>
      <Button variant="ghost" isIconOnly aria-label={label} className="helper">
        <Icon icon={info} width={15} />
      </Button>
      <Tooltip.Content className="callout">{children}</Tooltip.Content>
    </Tooltip>
  );
}
export { DetailDrawer } from './ui.js';
export function Facts({ rows }: { rows: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="details">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  );
}
export function Choice<T extends string>({
  value,
  options,
  onChange,
  label,
  icon,
  compact = false,
}: {
  value: T;
  options: Record<T, string>;
  onChange(value: T): void;
  label: string;
  icon?: React.ComponentProps<typeof Icon>['icon'];
  compact?: boolean;
}) {
  return (
    <Dropdown>
      <Button
        size="sm"
        variant="tertiary"
        className={compact ? 'rounded-lg' : 'rounded-xl'}
        aria-label={label + ' · ' + options[value]}
      >
        {icon && <Icon icon={icon} width={15} />}
        {options[value]}
        <Icon icon={down} width={13} />
      </Button>
      <Dropdown.Popover placement="bottom end">
        <Dropdown.Menu
          aria-label={label}
          selectedKeys={[value]}
          selectionMode="single"
          disallowEmptySelection
          onAction={(key) => onChange(String(key) as T)}
        >
          {(Object.entries(options) as [string, string][]).map(([id, text]) => (
            <Dropdown.Item key={id} id={id} textValue={text}>
              <Dropdown.ItemIndicator />
              <Label>{text}</Label>
            </Dropdown.Item>
          ))}
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}
export function AvatarText({ name, index = 0 }: { name: string; index?: number }) {
  return (
    <Avatar size="sm" className={'avatar-tile n' + (index % 4)}>
      <Avatar.Fallback>{name.slice(0, 1).toUpperCase()}</Avatar.Fallback>
    </Avatar>
  );
}
export function Search({
  query,
  onChange,
  label,
}: {
  query: string;
  onChange(value: string): void;
  label: string;
}) {
  const { t } = useI18n();
  return (
    <SearchField
      variant="secondary"
      aria-label={label}
      value={query}
      onChange={onChange}
      className="data-search"
    >
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input placeholder={label} />
        <SearchField.ClearButton aria-label={t('list.clear')} />
      </SearchField.Group>
    </SearchField>
  );
}
export function DataTable({
  name,
  cols,
  rows,
  onRow,
  min = 730,
}: {
  name: string;
  cols: readonly ReactNode[];
  rows: readonly { id: string; cells: readonly ReactNode[] }[];
  onRow?(id: string): void;
  min?: number;
}) {
  const { t } = useI18n();
  return (
    <Table variant="secondary">
      <Table.ScrollContainer>
        <Table.Content style={{ minWidth: min }} aria-label={name}>
          <Table.Header>
            {cols.map((c, i) => (
              <Table.Column
                key={i}
                isRowHeader={!i}
                className={i === cols.length - 1 && onRow ? 'text-right' : ''}
              >
                {c}
              </Table.Column>
            ))}
          </Table.Header>
          <Table.Body
            renderEmptyState={() => <EmptyState className="py-16">{t('list.none')}</EmptyState>}
          >
            {rows.map(({ id, cells }) => (
              <Table.Row key={id} id={id} onAction={onRow ? () => onRow(id) : undefined}>
                {cells.map((cell, i) => (
                  <Table.Cell key={i}>{cell}</Table.Cell>
                ))}
              </Table.Row>
            ))}
          </Table.Body>
        </Table.Content>
      </Table.ScrollContainer>
    </Table>
  );
}
export function Drill({ label, go }: { label: string; go(): void }) {
  return (
    <div className="drill">
      <Button isIconOnly size="sm" variant="ghost" onPress={go} aria-label={label}>
        <Icon icon={next} width={15} />
      </Button>
    </div>
  );
}
export function Pages({
  page,
  setPage,
  total,
  size = 10,
}: {
  page: number;
  setPage(page: number): void;
  total: number;
  size?: number;
}) {
  const { t } = useI18n();
  const pages = Math.ceil(total / size);
  if (!pages) return null;
  const items = [...new Set([1, page - 1, page, page + 1, pages])].filter(
    (i) => i >= 1 && i <= pages,
  );
  return (
    <div className="between">
      <span role="status" className="muted">
        {(page - 1) * size + 1}–{formatCount(Math.min(page * size, total))} / {formatCount(total)}
        {t(total === 1 ? 'list.single' : 'list.records')}
      </span>
      {pages > 1 && (
        <div className="pager">
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t('list.prev')}
            isDisabled={page <= 1}
            onPress={() => setPage(page - 1)}
          >
            <Icon icon={prev} />
          </Button>
          {items.map((i, k) => (
            <React.Fragment key={i}>
              {k > 0 && i - items[k - 1]! > 1 && <span className="muted">…</span>}
              <Button
                size="sm"
                isIconOnly
                aria-label={t('list.page', { page: i })}
                aria-current={i === page ? 'page' : undefined}
                variant={i === page ? 'secondary' : 'ghost'}
                onPress={() => setPage(i)}
              >
                {i}
              </Button>
            </React.Fragment>
          ))}
          <Button
            variant="ghost"
            size="sm"
            isIconOnly
            aria-label={t('list.next')}
            isDisabled={page >= pages}
            onPress={() => setPage(page + 1)}
          >
            <Icon icon={next} />
          </Button>
        </div>
      )}
    </div>
  );
}
