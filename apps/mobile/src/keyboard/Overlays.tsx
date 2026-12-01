import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import {
  CANDIDATE_PANEL_COLUMNS,
  KEY_COLUMN_GAP,
  KEY_RADIUS,
  KEY_SIDE_PADDING,
  NOTICE_BUTTON_HEIGHT,
  NOTICE_HEIGHT,
  NOTICE_ICON,
  NOTICE_INSET,
  NOTICE_TOP,
} from './geometry';
import { Icon } from './Icon';
import { KText } from './KText';
import type { ImeSnapshot, KeyboardNotice } from './model';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';

const PANEL_BAR = 44;

/**
 * Candidate Expansion Panel: The overlay grid covers the current panel without changing the total height; the capacity per page is determined by the engine's page_size.
 * Only the previous and next pages are available. The current page cannot be clicked during opening; only backspace and closing are still effective.
 */
export function CandidatePanel({
  snapshot,
  palette,
  strings,
  top,
  width,
  height,
  onCandidate,
  onPage,
  onBackspace,
  onClose,
}: {
  snapshot: ImeSnapshot;
  palette: KeyboardPalette;
  strings: KeyboardStrings;
  top: number;
  width: number;
  height: number;
  onCandidate(index: number): void;
  onPage(backward: boolean): void;
  onBackspace(): void;
  onClose(): void;
}): React.JSX.Element {
  const rows = Math.max(1, Math.ceil(snapshot.candidates.length / CANDIDATE_PANEL_COLUMNS));
  const cellHeight = Math.max(36, (height - PANEL_BAR - KEY_COLUMN_GAP * rows) / Math.max(rows, 3));
  const cellWidth =
    (width - KEY_SIDE_PADDING * 2 - KEY_COLUMN_GAP * (CANDIDATE_PANEL_COLUMNS - 1)) /
    CANDIDATE_PANEL_COLUMNS;
  return (
    <View style={[styles.panel, { top, width, height, backgroundColor: palette.panel }]}>
      <View style={styles.grid}>
        {snapshot.candidates.map((candidate, index) => (
          <Pressable
            key={`${snapshot.pageNo}:${index}`}
            onPress={() => onCandidate(index)}
            accessibilityRole="button"
            accessibilityLabel={candidate.text}
            accessibilityHint={candidate.comment || undefined}
            style={({ pressed }) => [
              styles.cell,
              {
                width: cellWidth,
                height: cellHeight,
                backgroundColor: pressed ? palette.keyPressed : palette.key,
              },
            ]}
          >
            <KText numberOfLines={1} style={[styles.cellText, { color: palette.foreground }]}>
              {candidate.text}
            </KText>
          </Pressable>
        ))}
      </View>
      <View style={styles.bar}>
        <PanelButton
          label={strings.previousPage}
          disabled={snapshot.pageNo === 0}
          palette={palette}
          onPress={() => onPage(true)}
        >
          <Icon name="chevron-up" color={palette.foreground} size={22} />
        </PanelButton>
        <PanelButton
          label={strings.nextPage}
          disabled={snapshot.isLastPage}
          palette={palette}
          onPress={() => onPage(false)}
        >
          <Icon name="chevron-down" color={palette.foreground} size={22} />
        </PanelButton>
        <PanelButton label={strings.backspace} palette={palette} onPress={onBackspace}>
          <Icon name="backspace" color={palette.foreground} size={22} />
        </PanelButton>
        <PanelButton label={strings.collapse} palette={palette} onPress={onClose}>
          <Icon name="close" color={palette.foreground} size={20} />
        </PanelButton>
      </View>
    </View>
  );
}

function PanelButton({
  label,
  disabled,
  palette,
  onPress,
  children,
}: {
  label: string;
  disabled?: boolean;
  palette: KeyboardPalette;
  onPress(): void;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      style={({ pressed }) => [
        styles.barButton,
        {
          backgroundColor: pressed ? palette.keyPressed : palette.key,
          opacity: disabled ? 0.35 : 1,
        },
      ]}
    >
      {children}
    </Pressable>
  );
}

/**
 * Reading Tips: The floating capsule in the top bar row is centered vertically. The exception is a circular exclamation mark. The regular receipt has no icon.
 * The action is an independent reverse color button; it does not increase in height or provide tactile feedback. Whether the stay and retract actions are still effective is determined by the native system. Here, only the drawing and passing of the click along with the prompt ID are shown.
 */
export function NoticeBanner({
  notice,
  palette,
  onAction,
  onDismiss,
}: {
  onDismiss?(id: number): void;
  notice: KeyboardNotice;
  palette: KeyboardPalette;
  onAction(id: number): void;
}): React.JSX.Element {
  const separator = notice.text.indexOf('\n');
  const title = separator < 0 ? notice.text : notice.text.slice(0, separator);
  const detail = separator < 0 ? '' : notice.text.slice(separator + 1);
  return (
    <View pointerEvents="box-none" style={styles.noticeRow}>
      <View
        style={[
          styles.notice,
          { backgroundColor: palette.float, shadowColor: palette.floatShadow },
          notice.action ? styles.noticeWithAction : null,
        ]}
      >
        {(notice.icon ?? (notice.tone === 'info' ? 'none' : 'alert')) === 'alert' ? (
          <Icon
            name="circle-alert"
            size={NOTICE_ICON}
            color={notice.tone === 'error' ? palette.danger : palette.warning}
          />
        ) : null}
        {detail ? (
          <View style={styles.noticeCopy}>
            <KText style={[styles.noticeTitle, { color: palette.floatForeground }]}>{title}</KText>
            <KText style={[styles.noticeDetail, { color: palette.floatForeground }]}>
              {detail}
            </KText>
          </View>
        ) : (
          <KText numberOfLines={2} style={[styles.noticeText, { color: palette.floatForeground }]}>
            {title}
          </KText>
        )}
        {notice.dismissLabel && onDismiss ? (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onDismiss(notice.id)}>
            <KText style={[styles.noticeAction, { color: palette.floatForeground }]}>
              {notice.dismissLabel}
            </KText>
          </Pressable>
        ) : null}
        {notice.action ? (
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={() => onAction(notice.id)}
            style={[styles.noticeButton, { backgroundColor: palette.floatForeground }]}
          >
            <KText numberOfLines={1} style={[styles.noticeAction, { color: palette.float }]}>
              {notice.action}
            </KText>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { position: 'absolute', left: 0, paddingTop: 4 },
  grid: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: KEY_SIDE_PADDING,
    gap: KEY_COLUMN_GAP,
    alignContent: 'flex-start',
  },
  cell: {
    borderRadius: KEY_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  cellText: { width: '100%', fontSize: 20, textAlign: 'center' },
  bar: {
    height: PANEL_BAR,
    flexDirection: 'row',
    paddingHorizontal: KEY_SIDE_PADDING,
    paddingBottom: 4,
    gap: KEY_COLUMN_GAP,
  },
  barButton: { flex: 1, borderRadius: KEY_RADIUS, alignItems: 'center', justifyContent: 'center' },
  noticeRow: {
    position: 'absolute',
    top: NOTICE_TOP,
    left: NOTICE_INSET,
    right: NOTICE_INSET,
    alignItems: 'center',
  },
  notice: {
    maxWidth: '100%',
    minHeight: NOTICE_HEIGHT,
    borderRadius: NOTICE_HEIGHT / 2,
    paddingHorizontal: 14,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    shadowOpacity: 0.18,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: 6,
  },
  noticeWithAction: { paddingRight: 6, paddingVertical: 6, gap: 12 },
  noticeCopy: { flexShrink: 1, minWidth: 0 },
  noticeTitle: { fontSize: 13, lineHeight: 16, fontWeight: '600' },
  noticeDetail: { fontSize: 11, lineHeight: 14 },
  noticeText: { flexShrink: 1, fontSize: 14, lineHeight: 20, fontWeight: '500' },
  noticeButton: {
    flexShrink: 0,
    height: NOTICE_BUTTON_HEIGHT,
    borderRadius: NOTICE_BUTTON_HEIGHT / 2,
    paddingHorizontal: 11,
    justifyContent: 'center',
  },
  noticeAction: { fontSize: 13, lineHeight: 20, fontWeight: '500' },
});
