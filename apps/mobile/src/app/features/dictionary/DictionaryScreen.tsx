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
  ErrorText,
  Heading,
  PageHeader,
  Screen,
  SegmentedTabs,
} from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { SwipeRow, type SwipeAction } from '../../../ui/SwipeRow';
import { useTheme, type Theme } from '../../../ui/theme';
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

/**
 * Source markers and desktop isomorphism: Automatically added are four-pointed stars, manually added are feather pens, both are set to `muted`
 * ——The source is distinguished only by graphics, without emphasizing blue (color「Emphasized Blue」is reserved for things that can be pressed, selected, or confirmed).
 */
function SourceMark({
  source,
  size = 15,
}: {
  source: SourceKey;
  size?: number;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <Icon
      color={source === 'learned' ? theme.accent : theme.muted}
      name={source === 'learned' ? 'sparkle' : 'quill'}
      size={size}
    />
  );
}

/** Add and edit sharing a centered pop-up (same as Typeless): Add without an entry, edit with the entry that has been changed. */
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
  const [swiping, setSwiping] = useState(false);
  // Rejected entries must be addressed: both morphological red lines and duplicate names will keep the list unchanged. Silencing the dialog box is equivalent to...
  // "No response after clicking." The criterion is not here; it is only mentioned here (the owner of the word form verification is the contract).
  const [notice, setNotice] = useState<string | null>(null);

  const live = useMemo(() => liveDictionaryEntries(state.dictionary), [state.dictionary]);
  const visible = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const source = SOURCE_FILTERS.find((item) => item.key === filter);
    return live
      .filter((entry) => !source || source.matches(entry))
      .filter((entry) => entry.word.toLocaleLowerCase().includes(needle));
  }, [filter, live, query]);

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
    if (!dialog || !word.trim()) return;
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
      translate(locale, '删除这个词语？'),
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

  /** Swiping left always reveals two actions, Edit and Delete. Use HeroUI danger-soft for the delete action and danger for its confirmation. */
  const actionsOf = (entry: DictionaryEntry): SwipeAction[] => [
    {
      key: 'edit',
      label: '编辑',
      icon: 'edit',
      emphasis: 'accent',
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
    setSearching(false);
    setQuery('');
  };

  const editing = dialog?.mode === 'edit' ? dialog.entry : null;

  // Page header follows official Stack page header style: title centered, search bar on the right.
  // Replace the entire header with HeroUI SearchField during searching (same structure as Typeless): The title is replaced, and the "Cancel" option is used to exit and clear the field.
  const header = searching ? (
    <View style={styles.searchBar}>
      <SearchField onChange={setQuery} style={styles.searchField} value={query}>
        <SearchField.Group>
          <SearchField.SearchIcon>
            <Icon color={theme.muted} name="search" size={18} />
          </SearchField.SearchIcon>
          <SearchField.Input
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
          onPress={() => setSearching(true)}
          size="sm"
          variant="ghost"
        >
          <Icon color={theme.foreground} name="search" size={22} />
        </HeroButton>
      }
      title="词典"
    />
  );

  return (
    <Screen
      header={header}
      floating={
        visible.length > 0 || query.trim() ? (
          // Unique active action on the page: HeroUI primary icon button (highlighted in blue). According to the official example, the floating button in the lower right corner of the app remains on the screen and does not scroll with the list.
          <HeroButton
            accessibilityLabel={translate(locale, 'mobile.dictionary.add')}
            onPress={openAdding}
            size="lg"
            style={styles.fab}
          >
            <Icon color={theme.accentForeground} name="plus" size={17} />
            <HeroButton.Label>{translate(locale, 'mobile.dictionary.add')}</HeroButton.Label>
          </HeroButton>
        ) : null
      }
      onScrollBeginDrag={() => setOpenRow(null)}
      scrollEnabled={!swiping}
    >
      <SegmentedTabs<SourceFilter>
        onChange={setFilter}
        options={[
          { key: 'all', label: 'mobile.dictionary.tab.all' },
          ...SOURCE_FILTERS.map((item) => ({
            key: item.key,
            label: item.label,
            icon: <SourceMark source={item.key} />,
          })),
        ]}
        value={filter}
      />

      {visible.length === 0 && query.trim() ? (
        // No results found, only one line of text, no explanation provided.
        <View style={styles.empty}>
          <Heading align="center" localize={false} type="h4">
            {translate(locale, 'mobile.dictionary.search.empty')}
          </Heading>
        </View>
      ) : visible.length === 0 ? (
        // Empty state copywriting is identical to the desktop version; refer to the Typeless desktop version: three tabs with the same title, each with a description.
        <View style={styles.empty}>
          <View style={styles.emptyIcon}>
            <Icon color={theme.accent} name="dictionary" size={32} />
          </View>
          <Heading align="center" localize={false} type="h4">
            {translate(locale, 'mobile.dictionary.empty.title')}
          </Heading>
          <Text localize={false} style={styles.emptyText}>
            {translate(
              locale,
              filter === 'learned'
                ? 'mobile.dictionary.empty.learned.body'
                : filter === 'manual'
                  ? 'mobile.dictionary.empty.manual.body'
                  : 'mobile.dictionary.empty.all.body',
            )}
          </Text>
          <Button
            label="mobile.dictionary.add"
            onPress={openAdding}
            style={styles.emptyAction}
            size="sm"
          />
        </View>
      ) : (
        <Card style={styles.list}>
          {visible.map((entry, index) => (
            <React.Fragment key={entry.id}>
              {index > 0 ? <Separator className="ml-12 mr-4" /> : null}
              <SwipeRow
                accessibilityLabel={entry.word}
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
                {/* One line contains only source markers and words (identical to Typeless); words that are pinned are marked with a post-it note after the word. */}
                <View style={styles.entry}>
                  <SourceMark source={sourceOf(entry)} size={18} />
                  <Text localize={false} numberOfLines={1} style={styles.word}>
                    {entry.word}
                  </Text>
                  {entry.pinned ? <Icon color={theme.muted} name="pin" size={15} /> : null}
                </View>
              </SwipeRow>
            </React.Fragment>
          ))}
        </Card>
      )}

      {/*
       * Add and edit a shared centered HeroUI Dialog; reserve the keyboard height according to the HeroUI form window approach.
       * Composite Photo Official Text Input Dialog Box: At the upper right corner `Dialog.Close`, below the title is the dialog box.
       * The `secondary` input box and local errors, with the button row on the right: The `sm`「Cancel」of `ghost` is on the left, and the `sm` confirmation of `primary` is on the right.
       */}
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
              </View>
              <Dialog.Title style={styles.dialogTitle}>
                {translate(
                  locale,
                  editing ? 'mobile.dictionary.edit_title' : 'mobile.dictionary.add',
                )}
              </Dialog.Title>
              <TextField isInvalid={notice !== null}>
                <Input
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
                  disabled={!typed.trim()}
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
    empty: { alignItems: 'center', paddingTop: 84, paddingHorizontal: 28, gap: 10 },
    emptyIcon: {
      width: 64,
      height: 64,
      borderRadius: 24,
      backgroundColor: theme.surfaceSecondary,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 7,
    },
    emptyAction: { alignSelf: 'center' },
    emptyText: {
      fontSize: 14,
      lineHeight: 21,
      textAlign: 'center',
      color: theme.muted,
      marginBottom: 10,
    },
    list: { marginTop: 16 },
    // The line height and padding are set according to the HeroUI ListGroup standards (16 for all sides, 56 for the single line).
    entry: {
      minHeight: 50,
      paddingHorizontal: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    word: { fontSize: 16, color: theme.foreground, flexShrink: 1 },
    fab: { position: 'absolute', right: 24, bottom: 28 },
    // Official text input dialog box: The close button is on a separate line to the right, 24 units below the title. The button row is to the right, with a spacing of 12 units. The distance from the input box to the button row is also 24 units.
    dialogClose: { alignItems: 'flex-end' },
    dialogTitle: { marginBottom: 14 },
    dialogInput: { fontSize: 16 },
    dialogActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      alignItems: 'center',
      gap: 12,
      marginTop: 24,
    },
  });
