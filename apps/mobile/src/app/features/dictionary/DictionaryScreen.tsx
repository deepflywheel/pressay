import { EmptyState } from '../../../ui/EmptyState';
import React, { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import {
  Button as HeroButton,
  Dialog,
  Input,
  SearchField,
  Separator,
  TextField,
} from 'heroui-native';

import { useApp } from '../../AppProvider';
import {
  checkDictionaryWord,
  DICTIONARY_MANUAL_TERM_MAX_LENGTH,
  liveDictionaryEntries,
  normalizeDictionaryWord,
} from '@pressay/contracts';

import type { DictionaryEntry } from '../../../domain/mobile-state';
import { Icon } from '../../../ui/Icon';
import {
  Button,
  Card,
  CheckList,
  ErrorText,
  PageHeader,
  Screen,
  SegmentedTabs,
} from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { SwipeRow, type SwipeAction } from '../../../ui/SwipeRow';
import { textSelection, useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';

/**
 * Filter by source instead of grouping and stacking:「All / Automatically add / Manually add».
 * Historical `import` entries are now categorized as manually added and no longer displayed as independently imported.
 */
const SOURCE_FILTERS = [
  {
    key: 'learned',
    label: 'mobile.dictionary.tab.learned',
    matches: (entry: DictionaryEntry) => entry.source === 'learned',
  },
  {
    key: 'manual',
    label: 'mobile.dictionary.tab.manual',
    matches: (entry: DictionaryEntry) => entry.source === 'manual' || entry.source === 'import',
  },
] as const;
type SourceKey = (typeof SOURCE_FILTERS)[number]['key'];
type SourceFilter = 'all' | SourceKey;

const sourceOf = (entry: DictionaryEntry): SourceKey =>
  entry.source === 'learned' ? 'learned' : 'manual';

/** A neutral source marker leaves accent color for actionable controls. */
function SourceMark({ source }: { source: SourceKey }): React.JSX.Element {
  const theme = useTheme();
  return <Icon color={theme.muted} name={source === 'learned' ? 'sparkle' : 'edit'} size={17} />;
}

type WordDialog = { mode: 'add' } | { mode: 'edit'; entry: DictionaryEntry };

export function DictionaryScreen(): React.JSX.Element {
  const { state, dispatch } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [filter, setFilter] = useState<SourceFilter>('all');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [dialog, setDialog] = useState<WordDialog | null>(null);
  const [typed, setWord] = useState('');
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [swiping, setSwiping] = useState(false);
  // Rejected entries must be addressed: both morphological red lines and duplicate names will keep the list unchanged. Silencing the dialog box is equivalent to...
  // "No response after clicking." The criterion is not here; it is only mentioned here (the owner of the word form verification is the contract).
  const [notice, setNotice] = useState<string | null>(null);

  const live = useMemo(() => liveDictionaryEntries(state.dictionary), [state.dictionary]);
  const visible = useMemo(() => {
    const needle = normalizeDictionaryWord(query);
    const source = SOURCE_FILTERS.find((item) => item.key === filter);
    return live
      .filter((entry) => !source || source.matches(entry))
      .filter((entry) => normalizeDictionaryWord(entry.word).includes(needle))
      .sort(
        (a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt.localeCompare(a.createdAt),
      );
  }, [filter, live, query]);

  const selected = selection ? live.filter((entry) => selection.has(entry.id)) : [];
  const visibleCount = selection ? visible.filter((entry) => selection.has(entry.id)).length : 0;
  const allVisible = visible.length > 0 && visibleCount === visible.length;
  const toggle = (ids: string[], remove: boolean) => {
    const next = new Set(selection);
    for (const id of ids) {
      if (remove) next.delete(id);
      else next.add(id);
    }
    setSelection(next);
  };
  const removeSelected = () => {
    const ownerId = state.ownerId;
    if (!ownerId || !selected.length) return;
    const ids = selected.map((entry) => entry.id);
    showAlert(
      translate(locale, 'mobile.dictionary.confirm', { count: ids.length }),
      translate(locale, 'mobile.dictionary.note'),
      [
        { text: translate(locale, '取消'), style: 'cancel' },
        {
          text: translate(locale, '删除'),
          style: 'destructive',
          onPress: () => {
            dispatch({ type: 'dictionary-delete-many', ownerId, ids });
            setSelection(null);
          },
        },
      ],
      { icon: 'trash' },
    );
  };

  /** Ask the contract before writing: state the reasons if it's illegal or has duplicate names, and leave the input field for the user to continue modifying. */
  const rejectionOf = (value: string, selfId?: string): string | null => {
    const checked = checkDictionaryWord(value);
    if (!checked.ok && checked.reason === 'too-long') {
      return translate(locale, 'mobile.dictionary.word.too_long', {
        count: DICTIONARY_MANUAL_TERM_MAX_LENGTH,
      });
    }
    if (!checked.ok) return '换一个写法：词条至少两个字符，且不能是纯数字、网址或跨行的内容。';
    const key = normalizeDictionaryWord(checked.word);
    const clash = state.dictionary.some(
      (entry) =>
        entry.id !== selfId &&
        entry.deletedAt === null &&
        normalizeDictionaryWord(entry.word) === key,
    );
    return clash ? '这个词已经在词典里' : null;
  };

  const openAdding = () => {
    setOpenRow(null);
    setWord('');
    setNotice(null);
    setDialog({ mode: 'add' });
  };

  const openEditing = (entry: DictionaryEntry) => {
    setOpenRow(null);
    setWord(entry.word);
    setNotice(null);
    setDialog({ mode: 'edit', entry });
  };

  const closeEditing = () => {
    setNotice(null);
    setDialog(null);
    setWord('');
  };

  const submitWord = () => {
    // When the iOS Pinyin keyboard is not displayed, the input box contains temporary text with syllable separators like U+2006 (one-sixth full-width space) ("P re s sa y"); at this moment, simply click "Add Word".
    // The stored value must be the letters typed by the user. Only remove it during submission, and do not change the controlled values in the input to avoid interrupting the word formation process.
    const word = typed.replaceAll(String.fromCharCode(0x2006), '');
    if (!dialog || !word.trim() || notice) return;
    const editing = dialog.mode === 'edit' ? dialog.entry : null;
    // If the word form remains unchanged during editing, it will be directly dismissed without a single empty write.
    if (editing && word === editing.word) {
      closeEditing();
      return;
    }
    const rejection = rejectionOf(word, editing?.id);
    if (rejection) {
      setNotice(rejection);
      return;
    }
    dispatch({ type: 'dictionary-save', id: editing?.id, word });
    closeEditing();
  };

  const confirmDelete = (entry: DictionaryEntry) => {
    setOpenRow(null);
    showAlert(
      translate(locale, 'mobile.dictionary.delete_title', { word: entry.word }),
      translate(locale, '删除后，Pressay 将不再优先采用这个写法。'),
      [
        { text: translate(locale, '取消'), style: 'cancel' },
        {
          text: translate(locale, '删除'),
          style: 'destructive',
          onPress: () => dispatch({ type: 'dictionary-delete', id: entry.id }),
        },
      ],
      { icon: 'trash' },
    );
  };

  const actionsOf = (entry: DictionaryEntry): SwipeAction[] => [
    {
      key: 'pin',
      label: entry.pinned ? 'mobile.dictionary.unpin' : 'mobile.dictionary.pin',
      icon: 'pin',
      onPress: () => dispatch({ type: 'dictionary-pin', id: entry.id, pinned: !entry.pinned }),
    },
    {
      key: 'edit',
      label: '编辑',
      icon: 'edit',
      onPress: () => openEditing(entry),
    },
    {
      key: 'delete',
      label: '删除',
      icon: 'trash',
      emphasis: 'danger',
      onPress: () => confirmDelete(entry),
    },
  ];

  const closeSearch = () => {
    setOpenRow(null);
    setSearching(false);
    setQuery('');
  };

  const editing = dialog?.mode === 'edit' ? dialog.entry : null;

  // Page header follows official Stack page header style: title centered, search bar on the right.
  // Replace the entire header with HeroUI SearchField during searching (same structure as Typeless): The title is replaced, and the "Cancel" option is used to exit and clear the field.
  const header = searching ? (
    <View style={styles.searchBar}>
      <SearchField
        onChange={(value) => {
          setOpenRow(null);
          setQuery(value);
        }}
        style={styles.searchField}
        value={query}
      >
        <SearchField.Group>
          <SearchField.SearchIcon>
            <Icon color={theme.muted} name="search" size={18} />
          </SearchField.SearchIcon>
          <SearchField.Input
            {...textSelection(theme)}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus
            placeholder={translate(locale, '搜索')}
            style={styles.searchInput}
          />
        </SearchField.Group>
      </SearchField>
      <Button label="取消" onPress={closeSearch} size="sm" variant="ghost" />
    </View>
  ) : (
    <PageHeader
      action={
        // When the dictionary is empty, searches are displayed as usual with the three tags, and the page header does not change with the presence or absence of entries.
        <HeroButton
          accessibilityLabel={translate(locale, '搜索')}
          hitSlop={4}
          isIconOnly
          onPress={() => {
            setOpenRow(null);
            setSearching(true);
          }}
          size="sm"
          variant="ghost"
        >
          <Icon color={theme.foreground} name="search" size={20} />
        </HeroButton>
      }
      title="词典"
    />
  );

  return (
    <Screen
      header={header}
      floating={
        !searching && !selection ? (
          <HeroButton
            accessibilityLabel={translate(locale, 'mobile.dictionary.add')}
            isIconOnly
            onPress={openAdding}
            size="lg"
            style={styles.fab}
          >
            <Icon color={theme.surface} name="plus" size={22} />
          </HeroButton>
        ) : null
      }
      onScrollBeginDrag={() => setOpenRow(null)}
      scrollEnabled={!swiping}
    >
      <SegmentedTabs<SourceFilter>
        onChange={(value) => {
          setOpenRow(null);
          setFilter(value);
        }}
        options={[
          { key: 'all', label: 'mobile.dictionary.tab.all' },
          ...SOURCE_FILTERS.map((item) => ({
            key: item.key,
            label: item.label,
          })),
        ]}
        value={filter}
      />

      {live.length || selection ? (
        <View style={styles.bulk}>
          <Button
            size="sm"
            variant="ghost"
            label={selection ? 'mobile.dictionary.done' : 'mobile.dictionary.bulk'}
            onPress={() => {
              setOpenRow(null);
              setSelection(selection ? null : new Set());
            }}
          />
          {selection ? (
            <>
              <Button
                size="sm"
                variant="ghost"
                label={allVisible ? 'mobile.dictionary.clear' : 'mobile.dictionary.select'}
                disabled={!visible.length}
                onPress={() =>
                  toggle(
                    visible.map((entry) => entry.id),
                    allVisible,
                  )
                }
              />
              <Button
                size="sm"
                variant="danger-soft"
                label={translate(locale, 'mobile.dictionary.remove', { count: selected.length })}
                disabled={!selected.length}
                onPress={removeSelected}
              />
            </>
          ) : null}
        </View>
      ) : null}
      {selected.length > visibleCount ? (
        <Text accessibilityLiveRegion="polite" style={styles.meta}>
          {translate(locale, 'mobile.dictionary.hidden', { count: selected.length - visibleCount })}
        </Text>
      ) : null}
      {visible.length === 0 ? (
        <EmptyState
          icon={query.trim() ? 'search' : 'dictionary'}
          title={query.trim() ? 'mobile.dictionary.search.empty' : 'mobile.dictionary.empty.title'}
          description={
            query.trim()
              ? 'mobile.dictionary.search.hint'
              : filter === 'learned'
                ? 'mobile.dictionary.empty.learned.body'
                : filter === 'manual'
                  ? 'mobile.dictionary.empty.manual.body'
                  : 'mobile.dictionary.empty.all.body'
          }
        />
      ) : selection ? (
        <CheckList
          options={visible.map((entry) => ({
            key: entry.id,
            label: entry.word,
            checked: selection.has(entry.id),
          }))}
          onToggle={(id) => toggle([id], selection.has(id))}
        />
      ) : (
        <Card style={styles.list}>
          {visible.map((entry, index) => (
            <React.Fragment key={entry.id}>
              {index > 0 ? <Separator className="mx-4" /> : null}
              <SwipeRow
                accessibilityLabel={entry.word}
                keepStartVisible
                actions={actionsOf(entry)}
                onOpenChange={(open) => setOpenRow(open ? entry.id : null)}
                onPress={() => {
                  // When one row is open, clicking on any row simply closes it, not considered as a click.
                  if (openRow) {
                    setOpenRow(null);
                    return;
                  }
                  openEditing(entry);
                }}
                onSwipingChange={(value) => {
                  setSwiping(value);
                  if (value && openRow !== entry.id) setOpenRow(null);
                }}
                open={openRow === entry.id}
              >
                <View style={styles.entry}>
                  <SourceMark source={sourceOf(entry)} />
                  <Text localize={false} numberOfLines={1} style={styles.word}>
                    {entry.word}
                  </Text>
                  {entry.pinned ? <Icon color={theme.muted} name="pin" size={16} /> : null}
                </View>
              </SwipeRow>
            </React.Fragment>
          ))}
        </Card>
      )}

      <Dialog
        isOpen={dialog !== null}
        onOpenChange={(open) => {
          if (!open) closeEditing();
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay />
          <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            <Dialog.Content>
              <View style={styles.dialogClose}>
                <Dialog.Close accessibilityLabel={translate(locale, '关闭')} />
                <Dialog.Title style={styles.dialogTitle}>
                  {translate(
                    locale,
                    editing ? 'mobile.dictionary.edit_title' : 'mobile.dictionary.add',
                  )}
                </Dialog.Title>
              </View>
              {editing ? (
                <Text style={styles.meta}>
                  {translate(locale, 'mobile.dictionary.usage', { count: editing.frequencyUsed })}
                </Text>
              ) : null}
              <TextField isInvalid={notice !== null}>
                <Input
                  {...textSelection(theme)}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoFocus
                  onChangeText={(value) => {
                    setWord(value);
                    setNotice(null);
                  }}
                  onSubmitEditing={submitWord}
                  placeholder={editing ? undefined : translate(locale, '添加新单词')}
                  style={styles.dialogInput}
                  value={typed}
                  variant="secondary"
                />
                {notice ? <ErrorText>{translate(locale, notice)}</ErrorText> : null}
              </TextField>
              <View style={styles.dialogActions}>
                <Button label="取消" onPress={closeEditing} size="sm" variant="ghost" />
                <Button
                  disabled={!typed.trim() || notice !== null}
                  label={editing ? '保存' : '添加单词'}
                  onPress={submitWord}
                  size="sm"
                />
              </View>
            </Dialog.Content>
          </KeyboardAvoidingView>
        </Dialog.Portal>
      </Dialog>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    // Search state occupies the same line as the page header: height 52, left and right 20.
    searchBar: {
      height: 52,
      paddingHorizontal: 20,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      backgroundColor: theme.background,
    },
    searchField: { flex: 1 },
    searchInput: { fontSize: 16 },
    list: { marginTop: 18, marginBottom: 54 },
    // The line height and padding are set according to the HeroUI ListGroup standards (16 for all sides, 56 for the single line).
    bulk: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      flexWrap: 'wrap',
      gap: 4,
    },
    meta: { color: theme.muted, fontSize: 13, marginBottom: 8 },
    entry: {
      minHeight: 57,
      paddingVertical: 12,
      paddingHorizontal: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 13,
    },
    word: { fontSize: 16, lineHeight: 23, color: theme.foreground, flex: 1 },
    fab: {
      position: 'absolute',
      right: 24,
      bottom: 19,
      width: 54,
      height: 54,
      borderRadius: 27,
      backgroundColor: theme.foreground,
      shadowColor: theme.foreground,
      shadowOffset: { width: 0, height: 4 },
      shadowRadius: 10,
      shadowOpacity: 0.14,
      elevation: 3,
    },
    dialogClose: { flexDirection: 'row-reverse', alignItems: 'center', gap: 8, marginBottom: 16 },
    dialogTitle: { flex: 1, fontSize: 20, lineHeight: 26 },
    dialogInput: { fontSize: 16 },
    dialogActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      gap: 12,
      marginTop: 24,
    },
  });
