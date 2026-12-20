import { Icon } from '@iconify/react';
import columnsIcon from '@iconify-icons/gravity-ui/layout-columns-3';
import sortIcon from '@iconify-icons/gravity-ui/bars-descending-align-left';
import React from 'react';
import { Button, Dropdown, Label } from '@heroui/react';
import type { AdminTimingSort } from '@pressay/contracts';
import { useI18n } from './i18n.js';
import { DropdownChevron } from './ui.js';
import {
  TIMING_COLUMNS,
  TIMING_SORTS,
  timingColumnLabel,
  type TimingColumn,
} from './timing-columns.js';

export function TimingTableControls({
  columns,
  sort,
  onColumnsChange,
  onSortChange,
}: {
  columns: readonly TimingColumn[];
  sort: AdminTimingSort;
  onColumnsChange(columns: TimingColumn[]): void;
  onSortChange(sort: AdminTimingSort): void;
}) {
  const { t } = useI18n();
  return (
    <div className="row">
      <Dropdown>
        <Button aria-label={t('timing.columns')} size="sm" variant="tertiary">
          <Icon aria-hidden="true" icon={columnsIcon} width={16} height={16} />
          {t('timing.columns')}
          <DropdownChevron />
        </Button>
        <Dropdown.Popover className="admin-tool-menu" placement="bottom end">
          <Dropdown.Menu
            aria-label={t('timing.visible_columns')}
            selectionMode="multiple"
            selectedKeys={[...columns, 'action']}
            disabledKeys={['startedAt', 'action']}
            shouldCloseOnSelect={false}
            onSelectionChange={(keys) => {
              if (keys !== 'all') onColumnsChange(TIMING_COLUMNS.filter((id) => keys.has(id)));
            }}
          >
            {TIMING_COLUMNS.map((id) => (
              <Dropdown.Item id={id} key={id} textValue={timingColumnLabel(id, t)}>
                <Dropdown.ItemIndicator />
                <Label>{timingColumnLabel(id, t)}</Label>
              </Dropdown.Item>
            ))}
            <Dropdown.Item id="action" textValue={t('timing.actions')}>
              <Dropdown.ItemIndicator />
              <Label>{t('timing.actions')}</Label>
            </Dropdown.Item>
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
      <Dropdown>
        <Button aria-label={t('timing.sort')} size="sm" variant="tertiary">
          <Icon aria-hidden="true" icon={sortIcon} width={16} height={16} />
          {t('timing.sort')}
          <DropdownChevron />
        </Button>
        <Dropdown.Popover className="admin-tool-menu" placement="bottom end">
          <Dropdown.Menu
            aria-label={t('timing.sort_column')}
            selectionMode="single"
            disallowEmptySelection
            selectedKeys={[sort]}
            onAction={(key) => {
              const column = TIMING_SORTS.find((id) => id === key);
              if (column) onSortChange(column);
            }}
          >
            {TIMING_SORTS.map((id) => (
              <Dropdown.Item id={id} key={id} textValue={timingColumnLabel(id, t)}>
                <Dropdown.ItemIndicator />
                <Label>{timingColumnLabel(id, t)}</Label>
              </Dropdown.Item>
            ))}
          </Dropdown.Menu>
        </Dropdown.Popover>
      </Dropdown>
    </div>
  );
}
