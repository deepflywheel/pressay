import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Keyboard, StyleSheet, View } from 'react-native';
import { Button as HeroButton, ListGroup, Separator } from 'heroui-native';
import { OUTPUT_LANGUAGES, searchLanguages } from '@pressay/contracts';

import {
  MAX_TRANSLATION_LANGUAGES,
  moveTranslationLanguage,
} from '../domain/translation-languages';
import { DragHandle } from './DragHandle';
import { Icon } from './Icon';
import { Text, translate, useLocale } from './i18n';
import { localizedLanguageName } from './language-display';
import { Card, Field, Sheet, TextLink } from './primitives';
import { useTheme, type Theme } from './theme';

/**
 * List of editing targets for common account translations.
 *
 * Controlled Component: Responsible only for sorting, removing, and adding interactions. Whether to write account preferences is determined by the caller—each change on the settings page requires writing.
 * Click "Continue" on the guide page to proceed. The order is the same as when selecting from the slide on the keyboard, from left to right.
 */
export function TranslationLanguagesEditor({
  languages,
  onChange,
  onDraggingChange,
}: {
  languages: readonly string[];
  onChange(next: string[]): void;
  /** During dragging, the caller must lock the page scroll: Native scrolling on iOS will cancel the JS gesture once it starts. */
  onDraggingChange?(dragging: boolean): void;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [adding, setAdding] = useState(false);
  const full = languages.length >= MAX_TRANSLATION_LANGUAGES;

  // Drag-and-drop sorting is the same as keyboard paging: the dragged row is placed in place, while the rest of the rows are moved out of the way in real-time until the drag is released before the new row is written.
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null);
  const rowHeight = useRef(56);
  const targetOf = (from: number, dy: number) =>
    Math.max(0, Math.min(languages.length - 1, from + Math.round(dy / rowHeight.current)));
  const dragging = drag !== null;
  useEffect(() => {
    onDraggingChange?.(dragging);
  }, [dragging, onDraggingChange]);
  const offsetOf = (index: number): number => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dy;
    const to = targetOf(drag.from, drag.dy);
    if (drag.from < to && index > drag.from && index <= to) return -rowHeight.current;
    if (drag.from > to && index >= to && index < drag.from) return rowHeight.current;
    return 0;
  };
  const move = (from: number, to: number) => {
    const next = moveTranslationLanguage(languages, from, to);
    if (next.some((code, index) => code !== languages[index])) onChange(next);
  };

  return (
    <>
      <Card>
        {languages.map((code, index) => {
          const name = localizedLanguageName(locale, code);
          return (
            <View
              key={code}
              accessibilityActions={[
                // Screen readers cannot detect dragging, and the same sorting function provides two non-accessible actions: up and down.
                ...(index > 0 ? [{ name: 'moveUp', label: translate(locale, '上移') }] : []),
                ...(index < languages.length - 1
                  ? [{ name: 'moveDown', label: translate(locale, '下移') }]
                  : []),
              ]}
              onAccessibilityAction={(event) => {
                if (event.nativeEvent.actionName === 'moveUp') move(index, index - 1);
                if (event.nativeEvent.actionName === 'moveDown') move(index, index + 1);
              }}
              onLayout={
                index === 0
                  ? (event) => {
                      rowHeight.current = event.nativeEvent.layout.height;
                    }
                  : undefined
              }
              style={[
                styles.entry,
                { transform: [{ translateY: offsetOf(index) }] },
                drag?.from === index && styles.entryDragging,
              ]}
            >
              <Text
                style={{ color: theme.foreground, fontWeight: '600', width: 24 }}
                localize={false}
              >
                {index + 1}
              </Text>
              <ListGroup.ItemContent>
                {/* The language name is the directory data, which has been selected according to the interface language, and no further text editing is required. */}
                <ListGroup.ItemTitle>{name}</ListGroup.ItemTitle>
              </ListGroup.ItemContent>
              <HeroButton
                accessibilityLabel={translate(locale, 'mobile.translation.remove_language', {
                  language: name,
                })}
                hitSlop={4}
                isIconOnly
                onPress={() => onChange(languages.filter((item) => item !== code))}
                size="sm"
                variant="ghost"
              >
                <Icon color={theme.muted} name="close" size={18} />
              </HeroButton>
              {languages.length > 1 ? (
                <DragHandle
                  onEnd={(dy, commit) => {
                    setDrag(null);
                    if (commit) move(index, targetOf(index, dy));
                  }}
                  onMove={(dy) => setDrag({ from: index, dy })}
                  onStart={() => setDrag({ from: index, dy: 0 })}
                />
              ) : null}
              <Separator style={styles.entrySeparator} />
            </View>
          );
        })}
        <View style={styles.addRow}>
          {full ? (
            <Text style={styles.addDisabled}>mobile.translation.limit_reached</Text>
          ) : (
            <>
              {' '}
              <Icon name="plus" size={18} color={theme.foreground} />
              <TextLink
                labelStyle={{ color: theme.foreground }}
                label="mobile.translation.add_language"
                onPress={() => setAdding(true)}
                role="button"
              />
            </>
          )}
        </View>
      </Card>
      <TranslationLanguageAddSheet
        exclude={languages}
        onClose={() => setAdding(false)}
        onPick={(code) => {
          // The system keyboard that appears in the search box retracts with the panel, not remaining on the selected list.
          Keyboard.dismiss();
          onChange([...languages, code]);
          setAdding(false);
        }}
        visible={adding}
      />
    </>
  );
}

/** Searchable translation language panel: Search rules are based on localization (native name, English name, simplified Chinese name, and language code). Selected items are not listed again. */
function TranslationLanguageAddSheet({
  visible,
  exclude,
  onPick,
  onClose,
}: {
  visible: boolean;
  exclude: readonly string[];
  onPick(code: string): void;
  onClose(): void;
}): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    if (visible) setQuery('');
  }, [visible]);
  const available = useMemo(() => {
    const excluded = new Set(exclude);
    return searchLanguages(query, OUTPUT_LANGUAGES).filter(
      (language) => !excluded.has(language.code),
    );
  }, [exclude, query]);

  return (
    <Sheet onClose={onClose} title="mobile.translation.add_language" visible={visible}>
      <Field onChangeText={setQuery} placeholder="搜索语言" value={query} />
      {available.length === 0 ? (
        <Text style={styles.empty}>mobile.translation.no_match</Text>
      ) : (
        <ListGroup style={styles.optionList} variant="transparent">
          {available.map((language, index) => {
            const name = localizedLanguageName(locale, language.code);
            const secondary = locale === 'en-US' ? language.native : language.english;
            return (
              <React.Fragment key={language.code}>
                {index > 0 ? <Separator className="mx-4" /> : null}
                <ListGroup.Item
                  accessibilityLabel={name}
                  accessibilityRole="button"
                  onPress={() => onPick(language.code)}
                  style={({ pressed }) => (pressed ? styles.optionPressed : null)}
                >
                  <ListGroup.ItemContent>
                    <ListGroup.ItemTitle>{name}</ListGroup.ItemTitle>
                    {secondary !== name ? (
                      <ListGroup.ItemDescription>{secondary}</ListGroup.ItemDescription>
                    ) : null}
                  </ListGroup.ItemContent>
                </ListGroup.Item>
              </React.Fragment>
            );
          })}
        </ListGroup>
      )}
    </Sheet>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    entry: {
      minHeight: 56,
      paddingHorizontal: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.surface,
    },
    entrySeparator: { position: 'absolute', left: 16, right: 16, bottom: 0 },
    entryDragging: {
      zIndex: 1,
      borderRadius: 16,
      shadowColor: theme.floatShadow,
      shadowOffset: { width: 0, height: 6 },
      shadowOpacity: 0.18,
      shadowRadius: 14,
      elevation: 6,
    },
    addRow: {
      flexDirection: 'row',
      gap: 8,
      minHeight: 56,
      paddingHorizontal: 16,
      justifyContent: 'center',
      alignItems: 'center',
    },
    addDisabled: { fontSize: 14, lineHeight: 20, color: theme.muted },
    optionList: { marginTop: 8 },
    optionPressed: { backgroundColor: theme.default },
    empty: { fontSize: 14, lineHeight: 20, color: theme.muted, marginTop: 24, textAlign: 'center' },
  });
