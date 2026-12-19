import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button, Card, Checkbox, Label, SearchField, Skeleton, Tooltip } from '@heroui/react';
import { normalizeDictionaryWord, type DictionaryEntry } from '@pressay/contracts';

import { DictionaryAddDialog } from './dictionary-add-dialog.js';
import { DictionaryEditDialog } from './dictionary-edit-dialog.js';

import { bridge } from '../../../shared/bridge.js';
import { EmptyState, PageHeader, SegmentedTabs } from '../page-layout.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import type { MessageKey } from '../../../../shared/i18n.js';
import {
  DictionaryIcon,
  ListCheckIcon,
  PinIcon,
  PinFillIcon,
  PinSlashIcon,
  TrashIcon,
  PencilIcon,
  SearchIcon,
  SparkleIcon,
} from '../../../shared/icons.js';
import { ConfirmModal } from '../../../shared/modal.js';
import { MoreMenu, MoreMenuItem } from '../../more-menu.js';

type Translate = (key: MessageKey, values?: Record<string, string | number>) => string;

/** The order of source filtering is the same as the order of the "management interface" in entry; historical `import` entries are added manually. */
const SOURCE_FILTERS = [
  {
    key: 'learned',
    label: 'dictionary.source_learned',
    matches: (entry: DictionaryEntry) => entry.source === 'learned',
  },
  {
    key: 'manual',
    label: 'dictionary.source_manual',
    matches: (entry: DictionaryEntry) => entry.source === 'manual' || entry.source === 'import',
  },
] as const;
type SourceKey = (typeof SOURCE_FILTERS)[number]['key'];
type SourceFilter = 'all' | SourceKey;

function sourceOf(entry: DictionaryEntry): (typeof SOURCE_FILTERS)[number] {
  return SOURCE_FILTERS.find((filter) => filter.matches(entry)) ?? SOURCE_FILTERS[0];
}

function SourceMark({ source, size = 14 }: { source: SourceKey; size?: number }): ReactNode {
  return source === 'learned' ? (
    <SparkleIcon size={size} className="shrink-0 text-muted" />
  ) : (
    <PencilIcon size={size} className="shrink-0 text-muted" />
  );
}

/** Don't talk unless you've used it: When an entry is just added, "not used yet" is neither a status nor a reminder, just noise. */
function formatLastUsed(entry: DictionaryEntry, t: Translate): string | null {
  if (!entry.lastUsedAt) return null;
  const days = Math.floor((Date.now() - Date.parse(entry.lastUsedAt)) / 86_400_000);
  if (days <= 0) return '今天用过';
  if (days === 1) return '昨天用过';
  if (days < 30) return t('dictionary.last_used_days', { days });
  return '很久没用了';
}

export function DictionaryPage(): ReactNode {
  const { t } = useDesktopLocalization();
  const [entries, setEntries] = useState<DictionaryEntry[]>([]);
  /** The grid position before the first read is Skeleton, without a flash of empty state first. */
  const [loaded, setLoaded] = useState(false);
  const [failure, setFailure] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [removal, setRemoval] = useState<readonly DictionaryEntry[]>([]);
  const [removing, setRemoving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const bulkButton = useRef<HTMLButtonElement>(null);
  const doneButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const api = bridge().dictionary;
    let request = 0;
    const refresh = async (): Promise<void> => {
      const current = ++request;
      try {
        const next = await api.list();
        if (current !== request) return;
        setEntries(next);
        setFailure(false);
        // A word removed on another device must not survive in the selection or confirmation.
        const available = new Map(next.map((entry) => [entry.id, entry.word]));
        setSelected((previous) => new Set([...previous].filter((id) => available.has(id))));
        setRemoval((previous) =>
          previous.some((entry) => available.get(entry.id) !== entry.word) ? [] : previous,
        );
        setEditingId((id) => (id && available.has(id) ? id : null));
      } catch {
        if (current === request) setFailure(true);
      } finally {
        if (current === request) setLoaded(true);
      }
    };
    void refresh();
    const unsubscribe = api.onChanged(() => void refresh());
    return () => {
      request++;
      unsubscribe();
    };
  }, []);

  const visible = useMemo(() => {
    const needle = normalizeDictionaryWord(query);
    const matches = SOURCE_FILTERS.find((item) => item.key === filter)?.matches;
    return entries
      .filter(
        (entry) =>
          (!matches || matches(entry)) &&
          (!needle || normalizeDictionaryWord(entry.word).includes(needle)),
      )
      .sort((left, right) => {
        if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
        return right.createdAt.localeCompare(left.createdAt);
      });
  }, [entries, query, filter]);
  const editing = editingId ? entries.find((entry) => entry.id === editingId) : null;
  const visibleCount = selecting ? visible.filter((entry) => selected.has(entry.id)).length : 0;
  const hiddenCount = selected.size - visibleCount;
  const allSelected = visible.length > 0 && visibleCount === visible.length;
  const resetScroll = (): void => {
    if (list.current) list.current.scrollTop = 0;
  };
  const finishSelecting = (): void => {
    setSelecting(false);
    setSelected(new Set());
    requestAnimationFrame(() => bulkButton.current?.focus());
  };

  useEffect(() => {
    if (!loaded || adding || editingId || menuId || removal.length) return;
    const handleKey = (event: KeyboardEvent): void => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.altKey ||
        document.querySelector('[role="dialog"], [role="menu"]')
      )
        return;
      const find = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f';
      if (find || (event.key === '/' && document.activeElement !== search.current)) {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
      } else if (event.key === 'Escape' && document.activeElement !== search.current && selecting) {
        finishSelecting();
      }
    };
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [loaded, adding, editingId, menuId, removal, selecting]);

  const updateSelection = (items: readonly DictionaryEntry[], checked: boolean): void => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const { id } of items) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const saveEntries = (next: DictionaryEntry[]): void => {
    setEntries(next);
    setFailure(false);
    setQuery('');
    setFilter('all');
    resetScroll();
  };

  const pin = async (entry: DictionaryEntry): Promise<void> => {
    try {
      const result = await bridge().dictionary.update(entry.id, { pinned: !entry.pinned });
      setEntries(result.entries);
      setFailure(false);
      if (!entry.pinned) resetScroll();
    } catch {
      setFailure(true);
    }
  };
  const askRemove = (items: readonly DictionaryEntry[]): void => {
    setRemoveFailed(false);
    setRemoval(items);
  };
  const remove = async (): Promise<void> => {
    if (removing || !removal.length) return;
    setRemoving(true);
    setRemoveFailed(false);
    try {
      const api = bridge().dictionary;
      const next = selecting
        ? await api.removeMany(removal.map((entry) => entry.id))
        : await api.remove(removal[0]!.id);
      setEntries(next);
      setFailure(false);
      setRemoval([]);
      if (selecting) finishSelecting();
    } catch {
      setRemoveFailed(true);
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className="data-page" data-dictionary-page>
      <PageHeader
        title="词典"
        actions={
          <Button
            ref={doneButton}
            className="dictionary-primary"
            size="sm"
            onPress={selecting ? finishSelecting : () => setAdding(true)}
          >
            {t(selecting ? 'dictionary.done' : 'dictionary.add_words')}
          </Button>
        }
      />
      {loaded ? (
        <div data-testid="dictionary-toolbar" className="data-toolbar">
          <SegmentedTabs<SourceFilter>
            label="词典"
            value={filter}
            onChange={(next) => {
              setFilter(next);
              resetScroll();
            }}
            options={[
              { key: 'all', label: t('dictionary.tab_all') },
              ...SOURCE_FILTERS.map((item) => ({
                key: item.key,
                label: t(item.label),
                icon: <SourceMark source={item.key} />,
              })),
            ]}
          />
          <div className="ml-auto flex items-center gap-2">
            <SearchField
              data-testid="dictionary-search"
              variant="secondary"
              aria-label={t('dictionary.search')}
              value={query}
              onChange={(next) => {
                setQuery(next);
                resetScroll();
              }}
              className="dictionary-search"
              data-filled={!!query}
            >
              <SearchField.Group className="dictionary-search-group">
                <SearchField.SearchIcon />
                <SearchField.Input ref={search} placeholder={t('dictionary.search')} />
                <SearchField.ClearButton />
              </SearchField.Group>
            </SearchField>
            {!selecting && entries.length ? (
              <Tooltip delay={500} closeDelay={0}>
                <Button
                  ref={bulkButton}
                  variant="tertiary"
                  size="sm"
                  isIconOnly
                  className="dictionary-bulk-button"
                  aria-label={t('dictionary.bulk_select')}
                  onPress={() => {
                    setSelecting(true);
                    doneButton.current?.focus();
                  }}
                >
                  <ListCheckIcon />
                </Button>
                <Tooltip.Content>{t('dictionary.bulk_select')}</Tooltip.Content>
              </Tooltip>
            ) : null}
          </div>
        </div>
      ) : null}
      {selecting ? (
        <div className="dictionary-bulk flex flex-wrap items-center gap-3 pb-3.5 text-[13px]">
          <Checkbox
            variant="secondary"
            isSelected={allSelected}
            isIndeterminate={visibleCount > 0 && !allSelected}
            isDisabled={!visible.length}
            onChange={(value) => updateSelection(visible, value)}
          >
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label className="text-[13px]">
                {t(
                  query.trim() || filter !== 'all'
                    ? 'dictionary.select_results'
                    : 'menu.select_all',
                )}
              </Label>
            </Checkbox.Content>
          </Checkbox>
          <span role="status" className="flex flex-wrap gap-x-2 text-muted">
            <span>{t('dictionary.selected_count', { count: selected.size })}</span>
            {hiddenCount > 0 ? (
              <span className="border-l border-border pl-2">
                {t('dictionary.selected_hidden', { count: hiddenCount })}
              </span>
            ) : null}
          </span>
          <Button
            variant="danger-soft"
            size="sm"
            className="ml-auto rounded-full"
            isDisabled={selected.size === 0}
            onPress={() => askRemove(entries.filter((entry) => selected.has(entry.id)))}
          >
            <TrashIcon size={14} />
            {t('dictionary.delete_selected', { count: selected.size })}
          </Button>
        </div>
      ) : null}
      {failure ? (
        <p role="alert" className="text-sm text-danger">
          {t('alert.action_failed')}
        </p>
      ) : null}
      <div className="data-scroll" data-testid="data-scroll" ref={list}>
        {!loaded ? (
          <DictionarySkeleton status={t('dictionary.loading')} />
        ) : visible.length === 0 && query.trim() ? (
          <EmptyState icon={<SearchIcon size={24} />} title={t('dictionary.search_empty')}>
            <Button
              className="mt-3"
              variant="tertiary"
              onPress={() => {
                setQuery('');
                search.current?.focus();
              }}
            >
              {t('dictionary.clear_search')}
            </Button>
          </EmptyState>
        ) : visible.length === 0 ? (
          <EmptyState
            icon={<DictionaryIcon size={24} />}
            title={t('dictionary.empty_title')}
            description={t(
              filter === 'learned'
                ? 'dictionary.empty_learned_body'
                : filter === 'manual'
                  ? 'dictionary.empty_manual_body'
                  : 'dictionary.empty_all_body',
            )}
          />
        ) : (
          <div data-testid="dictionary-grid" className="dictionary-grid">
            {visible.map((entry) => (
              <DictionaryCell
                key={entry.id}
                entry={entry}
                selecting={selecting}
                checked={selected.has(entry.id)}
                menuOpen={menuId === entry.id}
                onToggle={(checked) => updateSelection([entry], checked)}
                onMenuChange={(open) => setMenuId(open ? entry.id : null)}
                onEdit={() => setEditingId(entry.id)}
                onPin={() => void pin(entry)}
                onRemove={() => askRemove([entry])}
                t={t}
              />
            ))}
          </div>
        )}
      </div>

      {adding ? (
        <DictionaryAddDialog
          initialValue={query.trim()}
          onClose={() => setAdding(false)}
          onAdded={saveEntries}
        />
      ) : null}
      {editing ? (
        <DictionaryEditDialog
          entry={editing}
          description={
            <span className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
              <SourceMark source={sourceOf(editing).key} />
              <span>{t(sourceOf(editing).label)}</span>
              <span className="border-l border-border pl-2">
                {t('dictionary.usage_count', { count: editing.frequencyUsed })}
              </span>
              {editing.pinned ? <PinFillIcon size={13} /> : null}
              {editing.lastUsedAt ? <span>{formatLastUsed(editing, t)}</span> : null}
            </span>
          }
          onClose={() => setEditingId(null)}
          onSaved={saveEntries}
        />
      ) : null}
      {removal.length > 0 ? (
        <ConfirmModal
          open
          title={t('dictionary.confirm_remove')}
          onClose={() => {
            if (!removing) setRemoval([]);
          }}
          body={
            <>
              <ul
                className="mb-3 max-h-[168px] overflow-y-auto rounded-xl bg-background px-3 py-2 text-sm leading-5 text-foreground"
                data-user-content
                data-selectable
              >
                {removal.map((entry) => (
                  <li key={entry.id} className="wrap-anywhere">
                    {entry.word}
                  </li>
                ))}
              </ul>
              <p>{t('dictionary.remove_note')}</p>
              {removeFailed ? (
                <p role="alert" className="mt-2 text-danger">
                  {t('alert.action_failed')}
                </p>
              ) : null}
            </>
          }
        >
          <Button autoFocus variant="tertiary" isDisabled={removing} onPress={() => setRemoval([])}>
            {t('dictionary.cancel_select')}
          </Button>
          <Button variant="danger" isPending={removing} onPress={() => void remove()}>
            {t('action.delete')}
          </Button>
        </ConfirmModal>
      ) : null}
    </div>
  );
}

function DictionaryCell({
  entry,
  selecting,
  checked,
  menuOpen,
  onToggle,
  onMenuChange,
  onEdit,
  onPin,
  onRemove,
  t,
}: {
  entry: DictionaryEntry;
  selecting: boolean;
  checked: boolean;
  menuOpen: boolean;
  onToggle: (checked: boolean) => void;
  onMenuChange: (open: boolean) => void;
  onEdit: () => void;
  onPin: () => void;
  onRemove: () => void;
  t: Translate;
}): ReactNode {
  const source = sourceOf(entry);
  const caption = [
    t(source.label),
    t('dictionary.usage_count', { count: entry.frequencyUsed }),
  ].join(' · ');
  return (
    <Card
      data-testid="dictionary-cell"
      data-selecting={selecting}
      data-open={menuOpen}
      data-checked={checked}
      className="dictionary-cell"
    >
      {selecting ? (
        <Checkbox
          data-user-content
          variant="secondary"
          aria-label={entry.word}
          isSelected={checked}
          onChange={onToggle}
        >
          <Checkbox.Content>
            <Checkbox.Control>
              <Checkbox.Indicator />
            </Checkbox.Control>
            <Label data-selectable>{entry.word}</Label>
          </Checkbox.Content>
        </Checkbox>
      ) : (
        <>
          <Tooltip delay={500} closeDelay={0}>
            <Button
              className="dictionary-word"
              variant="ghost"
              aria-label={t('action.edit') + ' ' + entry.word}
              aria-description={caption}
              onPress={onEdit}
            >
              <span title={t(source.label)} className="flex shrink-0">
                <SourceMark source={source.key} />
              </span>
              <span data-selectable data-user-content className="min-w-0 truncate">
                {entry.word}
              </span>
            </Button>
            <Tooltip.Content className="max-w-xs wrap-anywhere">
              <span className="block" data-user-content>
                {entry.word}
              </span>
              {caption}
            </Tooltip.Content>
          </Tooltip>
          {entry.pinned ? (
            <span role="img" aria-label="置顶" className="dictionary-pinned">
              <PinFillIcon size={13} />
            </span>
          ) : null}
          <div data-testid="dictionary-cell-actions" className="dictionary-actions">
            <MoreMenu
              label={t('action.more')}
              variant="ghost"
              open={menuOpen}
              onOpenChange={onMenuChange}
            >
              <MoreMenuItem icon={entry.pinned ? <PinSlashIcon /> : <PinIcon />} onSelect={onPin}>
                {entry.pinned ? '取消置顶' : '置顶'}
              </MoreMenuItem>
              <MoreMenuItem icon={<PencilIcon />} onSelect={onEdit}>
                {t('action.edit')}
              </MoreMenuItem>
              <MoreMenuItem icon={<TrashIcon />} danger onSelect={onRemove}>
                {t('action.delete')}
              </MoreMenuItem>
            </MoreMenu>
          </div>
        </>
      )}
    </Card>
  );
}

function DictionarySkeleton({ status }: { status: string }): ReactNode {
  return (
    <div data-testid="dictionary-skeleton" aria-busy="true" className="flex flex-col gap-4 pt-4">
      <p role="status" className="sr-only">
        {status}
      </p>
      <div aria-hidden className="flex h-10 items-center justify-between gap-3">
        <Skeleton className="h-10 w-64 rounded-full" />
        <Skeleton className="h-9 w-9 rounded-full" />
      </div>
      <div aria-hidden className="dictionary-grid">
        {[0.5, 0.7, 0.4, 0.6, 0.55, 0.45].map((width, index) => (
          <Card key={index} className="dictionary-cell flex-row items-center gap-2 px-3">
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3.5 rounded-lg" style={{ width: `${width * 100}%` }} />
          </Card>
        ))}
      </div>
    </div>
  );
}
