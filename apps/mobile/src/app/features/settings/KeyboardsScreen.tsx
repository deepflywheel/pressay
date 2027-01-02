import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Button as HeroButton, ListGroup, Separator, useThemeColor } from 'heroui-native';

import { useApp } from '../../AppProvider';
import { catalogItem, type KeyboardEntry } from '../../../domain/keyboard-catalog';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { IS_HARMONY, KEYBOARD_PLATFORM } from '../../../native/platform';
import { DragHandle } from '../../../ui/DragHandle';
import { Icon } from '../../../ui/Icon';
import { KeyboardAddSheet } from '../../../ui/KeyboardAddSheet';
import { Button, Card, PageHeader, Row, Screen, SwitchRow, TextLink } from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { SwipeRow } from '../../../ui/SwipeRow';
import { useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';

/**
 * Keyboard Management Page.
 *
 * Insertion and deletion sorting are only performed here—no deletion or sorting is provided within the keyboard extension. It is only used when there is no typing surface in the list.
 * Jump back to the add entry on this page. The list must always contain at least one item; otherwise, there will be nothing to display on the keyboard.
 */
export function KeyboardsScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const { state, dispatch } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const dangerSoftForeground = useThemeColor('danger-soft-foreground');
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);

  const keyboards = state.device.keyboards;
  const canRemove = keyboards.length > 1;
  // Swipe left to reveal "Remove", which works the same as in history and dictionary: only one row is opened at a time, and vertical scrolling is locked during the swipe.
  const [openRow, setOpenRow] = useState<string | null>(null);
  const [swiping, setSwiping] = useState(false);

  // Drag-and-drop sorting: The row being dragged holds the position, while the other rows are temporarily displaced. The position is only filled in when the drag is released.
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null);
  const rowHeight = useRef(62);
  const targetOf = (from: number, dy: number) =>
    Math.max(0, Math.min(keyboards.length - 1, from + Math.round(dy / rowHeight.current)));

  const reorder = (from: number, to: number) => {
    if (from === to || to < 0 || to >= keyboards.length) return;
    const ids = keyboards.map((item) => item.id);
    const [moved] = ids.splice(from, 1);
    ids.splice(to, 0, moved);
    dispatch({ type: 'keyboard-reorder', ids });
  };

  // Both entering edit mode and starting drag-and-drop require collapsing the expanded rows: these functions are mutually exclusive with left swipe.
  const dragging = drag !== null;
  useEffect(() => {
    if (editing || dragging || !canRemove) setOpenRow(null);
    // When the last removable keyboard is gone the header action is disabled.
    if (!canRemove) setEditing(false);
  }, [editing, dragging, canRemove]);

  const offsetOf = (index: number): number => {
    if (!drag) return 0;
    if (index === drag.from) return drag.dy;
    const to = targetOf(drag.from, drag.dy);
    if (drag.from < to && index > drag.from && index <= to) return -rowHeight.current;
    if (drag.from > to && index >= to && index < drag.from) return rowHeight.current;
    return 0;
  };

  const remove = (entry: KeyboardEntry) => {
    showAlert(
      translate(locale, '移除这个键盘？'),
      translate(locale, '它会从键盘顶部的切换条上消失，之后仍可在本页重新添加。'),
      [
        {
          text: translate(locale, '移除'),
          style: 'destructive',
          onPress: () => dispatch({ type: 'keyboard-remove', id: entry.id }),
        },
        { text: translate(locale, '取消'), style: 'cancel' },
      ],
      { icon: 'remove' },
    );
  };

  const describe = (entry: KeyboardEntry): { name: string; layout: string } => {
    // Subtitle of the voice line indicating the destination.
    if (entry.type === 'voice') {
      return { name: 'mobile.keyboards.voice_name', layout: 'mobile.keyboards.voice_subtitle' };
    }
    const item = catalogItem(entry.id);
    return { name: item?.name ?? entry.id, layout: item?.layoutLabel ?? entry.layout };
  };

  return (
    <Screen
      header={
        <PageHeader
          action={
            <Button
              disabled={!canRemove}
              label={editing ? '完成' : '编辑'}
              onPress={() => setEditing((current) => !current)}
              size="sm"
              variant="ghost"
            />
          }
          onBack={onBack}
          title="键盘"
        />
      }
      scrollEnabled={!drag && !swiping}
    >
      <Card style={styles.list}>
        {keyboards.map((entry, index) => {
          const { name, layout } = describe(entry);
          const title = entry.type === 'voice' ? translate(locale, name) : name;
          const isDragged = drag?.from === index;
          return (
            <View
              key={entry.id}
              onLayout={
                index === 0
                  ? (event) => {
                      rowHeight.current = event.nativeEvent.layout.height;
                    }
                  : undefined
              }
              style={[
                { transform: [{ translateY: offsetOf(index) }] },
                isDragged && styles.entryDragging,
              ]}
            >
              <SwipeRow
                accessibilityLabel={title}
                // Screen readers cannot detect dragging, and the same sorting function provides two non-accessible actions: up and down.
                accessibilityExtras={[
                  ...(index > 0
                    ? [
                        {
                          name: 'moveUp',
                          label: translate(locale, '上移'),
                          onPerform: () => reorder(index, index - 1),
                        },
                      ]
                    : []),
                  ...(index < keyboards.length - 1
                    ? [
                        {
                          name: 'moveDown',
                          label: translate(locale, '下移'),
                          onPerform: () => reorder(index, index + 1),
                        },
                      ]
                    : []),
                ]}
                actions={
                  canRemove && !editing && !drag
                    ? [
                        {
                          key: 'remove',
                          label: '移除',
                          icon: 'trash',
                          emphasis: 'danger',
                          onPress: () => remove(entry),
                        },
                      ]
                    : []
                }
                onOpenChange={(open) => setOpenRow(open ? entry.id : null)}
                onSwipingChange={(value) => {
                  setSwiping(value);
                  if (value && openRow !== entry.id) setOpenRow(null);
                }}
                open={openRow === entry.id}
              >
                <View style={styles.entry}>
                  {editing ? (
                    // The destructive entry within the list row is the HeroUI `danger-soft` icon button; what is actually removed is the `danger` in the subsequent confirmation box.
                    <HeroButton
                      accessibilityLabel={translate(locale, '移除')}
                      hitSlop={4}
                      isDisabled={!canRemove}
                      isIconOnly
                      onPress={() => remove(entry)}
                      size="sm"
                      style={styles.removeButton}
                      variant="danger-soft"
                    >
                      <Icon color={dangerSoftForeground} name="remove" size={20} />
                    </HeroButton>
                  ) : null}
                  {/* The inline text contains the title and description of HeroUI ListGroup; drag-and-drop sorting is not supported by HeroUI, and the line itself remains a gesture container. */}
                  <Icon
                    name={entry.type === 'voice' ? 'mic' : 'keyboard'}
                    size={20}
                    color={theme.foreground}
                  />
                  <ListGroup.ItemContent>
                    {/* Voice element names come from UI copy. IMEs display their endonyms. */}
                    <ListGroup.ItemTitle>{title}</ListGroup.ItemTitle>
                    <ListGroup.ItemDescription>
                      {translate(locale, layout)}
                    </ListGroup.ItemDescription>
                  </ListGroup.ItemContent>
                  {keyboards.length > 1 ? (
                    <DragHandle
                      onEnd={(dy, commit) => {
                        setDrag(null);
                        if (commit) reorder(index, targetOf(index, dy));
                      }}
                      onMove={(dy) => setDrag({ from: index, dy })}
                      onStart={() => setDrag({ from: index, dy: 0 })}
                    />
                  ) : null}
                  {/* The line separator is a HeroUI Separator of 16 pixels on both the left and right side (components「Pages and Lists) that moves together with the drag operation. */}
                  <Separator style={styles.entrySeparator} />
                </View>
              </SwipeRow>
            </View>
          );
        })}
        {/* The last entry is a link to HeroUI Native, not a fillable button; it opens a panel where screen-reader-friendly buttons can be read. */}
        <View style={styles.addRow}>
          <Icon name="plus" size={18} color={theme.foreground} />
          <TextLink
            labelStyle={{ color: theme.foreground }}
            label="添加新键盘"
            onPress={() => setAdding(true)}
            role="button"
          />
        </View>
      </Card>
      {/* Copy is looked up by its source text, so each platform's sentence stays literal. */}
      <Text style={styles.caption}>
        {IS_HARMONY
          ? '顺序就是键盘顶部切换条的顺序。列表至少保留一项；输入法处于基础模式时，内建英文键盘仍可打字。'
          : KEYBOARD_PLATFORM === 'android'
            ? '顺序就是键盘顶部切换条的顺序。列表至少保留一项。'
            : '顺序就是键盘顶部切换条的顺序。列表至少保留一项；未开启完全访问权限时，内建英文键盘仍可打字。'}
      </Text>

      <Card style={styles.block}>
        <SwitchRow
          label="触觉反馈"
          onChange={(value) =>
            dispatch({ type: 'patch-device', patch: { keyboardHaptics: value } })
          }
          value={state.device.keyboardHaptics}
        />
      </Card>

      <Text accessibilityRole="header" style={styles.sectionTitle}>
        如何启用
      </Text>
      <Card>
        {IS_HARMONY ? (
          // HarmonyOS Settings has no deep link to the input method page: spell out the path.
          <>
            <Row leading="1" title="打开“设置”，进入 系统 > 输入法" />
            <Row leading="2" title="打开 Pressay，并选择「完整体验模式」" />
          </>
        ) : KEYBOARD_PLATFORM === 'android' ? (
          // Android opens the input method list directly.
          <>
            <Row leading="1" title="点下方「打开系统设置」，启用 Pressay" />
            <Row leading="2" title="在系统警告里点「确定」" />
          </>
        ) : (
          <>
            <Row leading="1" title="打开“设置”，进入 通用 > 键盘" />
            <Row leading="2" title="点 键盘 > 添加新键盘，选择 Pressay" />
          </>
        )}
        <Row onPress={() => void mobileRuntime.openKeyboardSettings()} title="打开系统设置" />
      </Card>

      <KeyboardAddSheet
        exclude={keyboards.map((item) => item.id)}
        onClose={() => setAdding(false)}
        onPick={(entry) => {
          dispatch({ type: 'keyboard-add', entry });
          setAdding(false);
        }}
        visible={adding}
      />
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    list: { marginTop: 0 },
    entry: {
      minHeight: 62,
      paddingHorizontal: 16,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 14,
      backgroundColor: theme.surface,
    },
    entrySeparator: { position: 'absolute', left: 16, right: 16, bottom: 0 },
    removeButton: { marginLeft: -4 },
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
      paddingLeft: 16,
      paddingRight: 16,
      justifyContent: 'center',
      alignItems: 'center',
    },
    // Group description, group name, and group distance are shown according to the official list example.
    caption: { fontSize: 14, lineHeight: 20, color: theme.muted, marginLeft: 8, marginTop: 8 },
    block: { marginTop: 24 },
    sectionTitle: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
      marginTop: 24,
      marginBottom: 8,
      marginLeft: 8,
    },
  });
