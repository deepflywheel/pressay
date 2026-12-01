import { useEffect, useMemo, useState, type ReactNode } from 'react';

import { Button, Card, Checkbox, SearchField, Skeleton } from '@heroui/react';
import { type DictionaryEntry } from '@pressay/contracts';

import { DictionaryAddDialog } from './dictionary-add-dialog.js';
import { DictionaryEditDialog } from './dictionary-edit-dialog.js';

import { bridge } from '../../../shared/bridge.js';
import { EmptyState, HUB_PAGE_CLASS, PageHeader, SegmentedTabs } from '../page-layout.js';
import { useDesktopLocalization } from '../../../shared/i18n.js';
import type { MessageKey } from '../../../../shared/i18n.js';
import {
  DictionaryIcon,
  PinIcon,
  PencilIcon,
  SearchIcon,
  SparkleIcon,
} from '../../../shared/icons.js';
import { MoreMenu, MoreMenuItem } from '../../more-menu.js';

/**
 * Dictionary page.
 *
 * Only words, no target replacements: Its function is to provide a bias for identification and rewriting.
 * Ensure that proprietary terms like "Pressay""Flywheel""are not spelled as homophones.
 * Using "find and replace" will lead users to use it as a macro, which is a separate product.
 *
 * The dictionary is maintained by users and also learns automatically from direct observation of observation windows. This page answers three questions:
 * Where does it come from (filtered by source: automatically added, manually added), can I still control it, and will it run on other devices?
 * Grid layout of entries: One entry per grid, with "More" and checkboxes often displayed at the end of the line.
 * Selecting any cell will enter the selection mode—removing a batch of words is exactly what users want to do in one go.
 * The source markers are identical in color and shape within the tag and entry grid, making the tag row also serve as an example case.
 */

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

function sourceLabel(entry: DictionaryEntry): MessageKey {
  return sourceOf(entry).label;
}

/**
 * Both source markers use the secondary text color `muted`: Words automatically added are learned by the machine.
 * The words added manually have not yet been confirmed by anyone, neither of which is emphasized in blue; the sources are only distinguished by graphics.
 */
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

/**
 * Each segment is a separate node, separated by `·`: combining them into a string will leave only one text node on a line.
 * The document translator matches the text precisely—put together, this line will never be translated.
 */
function MetaPieces({ pieces }: { pieces: readonly string[] }): ReactNode {
  return pieces.map((piece, index) => (
    <span key={piece} className="truncate">
      {index > 0 ? <span aria-hidden>· </span> : null}
      {piece}
    </span>
  ));
}

export function DictionaryPage(): ReactNode {
  const { t } = useDesktopLocalization();
  const [entries, setEntries] = useState<DictionaryEntry[]>([]);
  /** The grid position before the first read is Skeleton, without a flash of empty state first. */
  const [loaded, setLoaded] = useState(false);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    const refresh = (): void => {
      void bridge()
        .dictionary.list()
        .then((next) => {
          setEntries(next);
          setLoaded(true);
        });
    };
    refresh();
    // When the words learned from another device are written back to the local storage, the page refreshes accordingly.
    return bridge().dictionary.onChanged(refresh);
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const inFilter = SOURCE_FILTERS.find((item) => item.key === filter)?.matches ?? (() => true);
    return entries
      .filter((entry) => inFilter(entry))
      .filter((entry) => !needle || entry.word.toLowerCase().includes(needle))
      .sort((left, right) => {
        if (left.pinned !== right.pinned) return left.pinned ? -1 : 1;
        return right.createdAt.localeCompare(left.createdAt);
      });
  }, [entries, query, filter]);

  const selecting = selected.size > 0;
  const editing = editingId ? (entries.find((entry) => entry.id === editingId) ?? null) : null;

  const toggleSelected = (id: string): void => {
    setMenuId(null);
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const clearSelection = (): void => setSelected(new Set());

  const deleteSelected = async (): Promise<void> => {
    if (selected.size === 0) return;
    setEntries(await bridge().dictionary.removeMany([...selected]));
    clearSelection();
  };

  return (
    <div className={HUB_PAGE_CLASS} data-dictionary-page>
      <PageHeader
        title="词典"
        actions={
          // Page header action selects a smaller button.
          <Button size="sm" onPress={() => setAdding(true)}>
            新词
          </Button>
        }
      />

      {adding ? (
        <DictionaryAddDialog onClose={() => setAdding(false)} onAdded={setEntries} />
      ) : null}

      {editing ? (
        <DictionaryEditDialog
          entry={editing}
          description={
            <span className="flex min-w-0 flex-wrap gap-1.5">
              <MetaPieces
                pieces={[t(sourceLabel(editing)), formatLastUsed(editing, t)].filter(
                  (piece): piece is string => Boolean(piece),
                )}
              />
            </span>
          }
          onClose={() => setEditingId(null)}
          onSaved={setEntries}
        />
      ) : null}

      {/* The three tags are displayed as usual when the dictionary is empty, and the tool row appears or disappears regardless of the presence or absence of entries. */}
      {loaded ? (
        <div
          data-testid="dictionary-toolbar"
          className="flex h-10 items-center justify-between gap-3"
        >
          {selecting ? (
            <>
              <div className="pl-1 text-sm font-medium text-foreground">
                {t('dictionary.selected_count', { count: selected.size })}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <Button variant="tertiary" size="sm" onPress={clearSelection}>
                  {t('dictionary.cancel_select')}
                </Button>
                <Button variant="danger" size="sm" onPress={() => void deleteSelected()}>
                  {t('dictionary.delete_selected', { count: selected.size })}
                </Button>
              </div>
            </>
          ) : (
            <>
              <SegmentedTabs<SourceFilter>
                value={filter}
                onChange={setFilter}
                options={[
                  { key: 'all', label: t('dictionary.tab_all') },
                  ...SOURCE_FILTERS.map((item) => ({
                    key: item.key,
                    label: t(item.label),
                    icon: <SourceMark source={item.key} />,
                  })),
                ]}
              />
              {/* According to the HeroUI Pro tool, the SearchField (dictionary「Terminology & Management») is permanently displayed: no icons are displayed, and it does not expand or collapse.
                  When in query mode, both Esc and the clear button to clear the query are default settings of HeroUI. The search box in the toolbar is always set to secondary with a gray background, regardless of the interface surface.. */}
              <SearchField
                data-testid="dictionary-search"
                variant="secondary"
                aria-label={t('dictionary.search')}
                value={query}
                onChange={setQuery}
                className="w-60 shrink-0"
              >
                <SearchField.Group className="dictionary-search-group">
                  <SearchField.SearchIcon />
                  <SearchField.Input placeholder={t('dictionary.search')} />
                  <SearchField.ClearButton />
                </SearchField.Group>
              </SearchField>
            </>
          )}
        </div>
      ) : null}

      {!loaded ? (
        <DictionarySkeleton status={t('dictionary.loading')} />
      ) : visible.length === 0 && query.trim() ? (
        // No results found, only one line of text, no explanation provided.
        <EmptyState icon={<SearchIcon size={20} />} title={t('dictionary.search_empty')} />
      ) : visible.length === 0 ? (
        // Empty state copy is identical to the mobile version, referring to the Typeless desktop version: three labels with the same title, each with a separate description; no additional description lines are provided above the labels.
        <EmptyState
          icon={<DictionaryIcon size={20} />}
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
        <div
          data-testid="dictionary-grid"
          className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2"
        >
          {visible.map((entry) => (
            <DictionaryCell
              key={entry.id}
              entry={entry}
              selecting={selecting}
              checked={selected.has(entry.id)}
              menuOpen={menuId === entry.id}
              onToggle={() => toggleSelected(entry.id)}
              onMenuChange={(open) => setMenuId(open ? entry.id : null)}
              onEdit={() => setEditingId(entry.id)}
              onPin={() => {
                void bridge()
                  .dictionary.update(entry.id, { pinned: !entry.pinned })
                  .then((result) => setEntries(result.entries));
              }}
              onRemove={() => {
                void bridge().dictionary.remove(entry.id).then(setEntries);
              }}
              t={t}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One word per line: source marker before the word, post-it note after the word; misheard forms and most recent uses are only displayed in the editing pop-up window.
 * The "More" option and checkboxes are often visible at the end of lines (hub "Window Skeleton", as in the end of the HeroUI Pro order table row): They do not pop up when hovered.
 * Keyboard and screen readers receive exactly what the eyes see. The "More" option in the selection mode is removed, leaving only checkboxes.
 * The hit area extends outward to 36×36 using pseudo-elements, while the visual scale remains stable.
 */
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
  onToggle: () => void;
  onMenuChange: (open: boolean) => void;
  onEdit: () => void;
  onPin: () => void;
  onRemove: () => void;
  /** From the page: Each individual subscription setting will trigger an IPC for dozens of pages at once. */
  t: Translate;
}): ReactNode {
  const lifted = menuOpen || checked;
  return (
    <Card
      data-testid="dictionary-cell"
      variant={lifted ? 'secondary' : 'default'}
      className="relative min-w-0 justify-center gap-0 rounded-2xl py-2 pr-2 pl-3"
    >
      <div className="flex min-h-8 items-center gap-2">
        <span className="flex shrink-0" title={t(sourceOf(entry).label)}>
          <SourceMark source={sourceOf(entry).key} />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span
            data-selectable
            data-user-content
            className="min-w-0 truncate text-sm text-foreground"
          >
            {entry.word}
          </span>
          {entry.pinned ? (
            <span role="img" aria-label="置顶" title="置顶" className="flex shrink-0 text-muted">
              <PinIcon size={13} />
            </span>
          ) : null}
        </span>
        <div data-testid="dictionary-cell-actions" className="flex shrink-0 items-center gap-2">
          {selecting ? null : (
            <MoreMenu label={t('action.more')} open={menuOpen} onOpenChange={onMenuChange}>
              <MoreMenuItem onSelect={onEdit}>{t('action.edit')}</MoreMenuItem>
              <MoreMenuItem onSelect={onPin}>{entry.pinned ? '取消置顶' : '置顶'}</MoreMenuItem>
              <MoreMenuItem danger onSelect={onRemove}>
                {t('action.delete')}
              </MoreMenuItem>
            </MoreMenu>
          )}
          {/* The checkboxes are placed on a white card with a secondary gray background, otherwise the white boxes on a white background would be invisible. */}
          <Checkbox
            data-user-content
            variant="secondary"
            aria-label={entry.word}
            isSelected={checked}
            onChange={onToggle}
            className="shrink-0"
          >
            {/* The hit area extends outward to 36×36 using pseudo-elements, and the visual still resembles the default checkboxes of HeroUI. */}
            <Checkbox.Content className="relative after:absolute after:-inset-2.5 after:content-['']">
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
            </Checkbox.Content>
          </Checkbox>
        </div>
      </div>
    </Card>
  );
}

/**
 * placeholder before first read completion (Block and list loading to HeroUI):
 * The tool row is arranged in six columns, isomorphic to the real grid. No page skipping occurs during replacement after reading.
 * The entire skeleton is hidden from screen readers. A short status announcement from the same block prevents screen readers from reading each element individually.
 */
function DictionarySkeleton({ status }: { status: string }): ReactNode {
  return (
    <div data-testid="dictionary-skeleton" aria-busy="true" className="flex flex-col gap-4">
      <p role="status" className="sr-only">
        {status}
      </p>
      <div aria-hidden className="flex h-10 items-center justify-between gap-3">
        <Skeleton className="h-10 w-64 rounded-full" />
        <Skeleton className="h-9 w-60 rounded-xl" />
      </div>
      <div aria-hidden className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-2">
        {[0.5, 0.7, 0.4, 0.6, 0.55, 0.45].map((width, index) => (
          <Card
            key={index}
            className="min-w-0 flex-row items-center gap-2 rounded-2xl py-2 pr-2 pl-3"
          >
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3.5 rounded-lg" style={{ width: `${width * 100}%` }} />
            <Skeleton className="ml-auto size-8 rounded-full" />
          </Card>
        ))}
      </div>
    </div>
  );
}
