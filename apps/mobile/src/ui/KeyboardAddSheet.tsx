import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';
import { ListGroup, Separator } from 'heroui-native';

import {
  KEYBOARD_CATALOG,
  keyboardSearchTerms,
  type KeyboardEntry,
} from '../domain/keyboard-catalog';
import { Field, Sheet } from './primitives';
import { useTheme, type Theme } from './theme';
import { Text, translate, useLocale } from './i18n';

/**
 * "Add New Keyboard" panel (manage "Settings Panel]): A full directory list that can be searched, including the set keyboard page and guidance.
 * Add keyboard steps to share this. Search for terms that match the native language name, English name, simplified and traditional Chinese name, and layout name; terms already in the list will not appear again.
 */
export function KeyboardAddSheet({
  visible,
  exclude,
  onPick,
  onClose,
}: {
  visible: boolean;
  /** The keyboard ID that was listed is no longer visible in the panel. */
  exclude: readonly string[];
  onPick(entry: KeyboardEntry): void;
  onClose(): void;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [query, setQuery] = useState('');
  // Every time it opens, it starts with an empty query: the last keywords are kept, and users might think the directory only contains these few items.
  useEffect(() => {
    if (visible) setQuery('');
  }, [visible]);

  const available = useMemo(() => {
    const excluded = new Set(exclude);
    const needle = query.trim().toLocaleLowerCase();
    return KEYBOARD_CATALOG.filter((item) => {
      if (excluded.has(item.entry.id)) return false;
      if (!needle) return true;
      return keyboardSearchTerms(item).some((term) => term.toLocaleLowerCase().includes(needle));
    });
  }, [exclude, query]);

  return (
    <Sheet onClose={onClose} title="添加新键盘" visible={visible}>
      {/* No automatic focus: The pop-up system keyboard covers half of the pending list, and most people scroll through it rather than search. */}
      <Field onChangeText={setQuery} placeholder="搜索" value={query} />
      {available.length === 0 ? (
        <Text style={styles.empty}>{query ? '没有匹配的键盘' : '内建键盘都已添加'}</Text>
      ) : (
        // The list in the panel is displayed directly on the panel, without being nested within cards.
        <ListGroup style={styles.optionList} variant="transparent">
          {available.map((item, index) => (
            <React.Fragment key={item.entry.id}>
              {index > 0 ? <Separator className="mx-4" /> : null}
              <ListGroup.Item
                // Use the same source as the visible copy. Language names use their endonyms, while layout names follow the interface locale,
                // The text for screen reading must be the same as what is seen with the eyes.
                accessibilityLabel={[
                  item.name,
                  item.layoutLabel ? translate(locale, item.layoutLabel) : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                accessibilityRole="button"
                onPress={() => onPick(item.entry)}
                style={({ pressed }) => (pressed ? styles.optionPressed : null)}
              >
                <ListGroup.ItemContent>
                  <ListGroup.ItemTitle>{item.name}</ListGroup.ItemTitle>
                  <ListGroup.ItemDescription>
                    {item.layoutLabel ? translate(locale, item.layoutLabel) : ''}
                  </ListGroup.ItemDescription>
                </ListGroup.ItemContent>
                <ListGroup.ItemSuffix>
                  <Text localize={false} style={styles.optionGlyph}>
                    {item.glyph ?? ''}
                  </Text>
                </ListGroup.ItemSuffix>
              </ListGroup.Item>
            </React.Fragment>
          ))}
        </ListGroup>
      )}
    </Sheet>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    optionList: { marginTop: 8 },
    optionPressed: { backgroundColor: theme.default },
    optionGlyph: { fontSize: 15, color: theme.muted, fontWeight: '500' },
    empty: { fontSize: 14, color: theme.muted, paddingVertical: 24, textAlign: 'center' },
  });
