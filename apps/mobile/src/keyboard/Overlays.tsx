import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import {
  CANDIDATE_PANEL_COLUMNS,
  KEY_COLUMN_GAP,
  KEY_RADIUS,
  FACE_TOP,
  HEADER_PADDING_HORIZONTAL,
  NOTICE_BUTTON_HEIGHT,
  NOTICE_HEIGHT,
  NOTICE_ICON,
  NOTICE_INSET,
  NOTICE_CENTER,
  VOICE_ABORT_INSET,
  VOICE_ABORT_SIZE,
} from './geometry';
import { Icon } from './Icon';
import { KText } from './KText';
import type { ImeSnapshot, KeyboardNotice } from './model';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';

const PANEL_BAR = 52;
const PANEL_SIDE = 12;
const PANEL_VERTICAL = 10;

/**
 * Candidate Expansion Panel: The overlay grid covers the current panel without changing the total height; the capacity per page is determined by the engine's page_size.
 * Only the previous and next pages are available. The current page cannot be clicked during opening; only backspace and closing are still effective.
 */
export function CandidatePanel({
  snapshot,
  palette,
  strings,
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
  width: number;
  height: number;
  onCandidate(index: number): void;
  onPage(backward: boolean): void;
  onBackspace(): void;
  onClose(): void;
}): React.JSX.Element {
  const rows = Math.max(3, Math.ceil(snapshot.candidates.length / CANDIDATE_PANEL_COLUMNS));
  const cellHeight =
    Math.max(0, height - PANEL_BAR - PANEL_VERTICAL * 2 - KEY_COLUMN_GAP * (rows - 1)) / rows;
  const cellWidth =
    (width - PANEL_SIDE * 2 - KEY_COLUMN_GAP * (CANDIDATE_PANEL_COLUMNS - 1)) /
    CANDIDATE_PANEL_COLUMNS;
  return (
    <View
      accessibilityViewIsModal
      style={[styles.panel, { width, height, backgroundColor: palette.panel }]}
    >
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
            <KText
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.7}
              style={[styles.cellText, { color: palette.foreground }]}
            >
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
          <Icon name="chevron-up" color={palette.foreground} size={22} style={styles.pageArrow} />
        </PanelButton>
        <PanelButton
          label={strings.nextPage}
          disabled={snapshot.isLastPage}
          palette={palette}
          onPress={() => onPage(false)}
        >
          <Icon name="chevron-down" color={palette.foreground} size={22} style={styles.pageArrow} />
        </PanelButton>
        <PanelButton label={strings.backspace} palette={palette} onPress={onBackspace}>
          <Icon name="backspace" color={palette.foreground} size={22} />
        </PanelButton>
        <PanelButton label={strings.collapse} palette={palette} onPress={onClose}>
          <Icon name="chevron-up" color={palette.foreground} size={22} />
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
          backgroundColor: pressed ? palette.keyPressed : 'transparent',
          opacity: disabled ? 0.5 : 1,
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
  runActive,
  width,
  palette,
  onAction,
  onDismiss,
}: {
  onDismiss?(id: number): void;
  notice: KeyboardNotice;
  runActive: boolean;
  width: number;
  palette: KeyboardPalette;
  onAction(id: number): void;
}): React.JSX.Element {
  const separator = notice.text.indexOf('\n');
  const title = separator < 0 ? notice.text : notice.text.slice(0, separator);
  const detail = separator < 0 ? '' : notice.text.slice(separator + 1);
  // With the abort key and an action present, keep the full title above the detail on a narrow keyboard.
  const stacked = runActive && width < 380 && !!detail && !!notice.action;
  const icon =
    (notice.icon ?? (notice.tone === 'info' ? 'none' : 'alert')) === 'alert' ? (
      <Icon
        name="circle-alert"
        size={NOTICE_ICON}
        color={notice.tone === 'error' ? palette.danger : palette.warning}
      />
    ) : null;
  const heading = (
    <KText
      numberOfLines={detail ? 1 : 2}
      adjustsFontSizeToFit
      minimumFontScale={0.85}
      style={[detail ? styles.noticeTitle : styles.noticeText, { color: palette.floatForeground }]}
    >
      {title}
    </KText>
  );
  const description = detail ? (
    <KText numberOfLines={2} style={[styles.noticeDetail, { color: palette.floatForeground }]}>
      {detail}
    </KText>
  ) : null;
  const actions = (
    <>
      {notice.dismissLabel && onDismiss ? (
        <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onDismiss(notice.id)}>
          <KText
            numberOfLines={1}
            style={[styles.noticeAction, { color: palette.floatForeground }]}
          >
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
    </>
  );
  return (
    <View
      pointerEvents="box-none"
      style={[styles.noticeRow, runActive ? styles.runningNotice : null]}
    >
      <View
        style={[
          styles.notice,
          { backgroundColor: palette.float, shadowColor: palette.floatShadow },
          notice.action ? styles.noticeWithAction : null,
          detail ? styles.noticeWithDetail : null,
          stacked ? styles.stackedNotice : null,
        ]}
      >
        {stacked ? (
          <>
            <View style={styles.stackedRow}>
              {icon}
              {heading}
            </View>
            <View style={styles.stackedRow}>
              {description}
              {actions}
            </View>
          </>
        ) : (
          <>
            {icon}
            <View accessible accessibilityLabel={notice.text} style={styles.noticeCopy}>
              {heading}
              {description}
            </View>
            {actions}
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { position: 'absolute', left: 0, top: 0 },
  pageArrow: { transform: [{ rotate: '-90deg' }] },
  grid: {
    flex: 1,
    flexDirection: 'row',
    flexWrap: 'wrap',
    paddingHorizontal: PANEL_SIDE,
    paddingVertical: PANEL_VERTICAL,
    gap: KEY_COLUMN_GAP,
    alignContent: 'flex-start',
  },
  cell: {
    borderRadius: KEY_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  cellText: { width: '100%', fontSize: 18, textAlign: 'center' },
  bar: {
    height: PANEL_BAR,
    flexDirection: 'row',
    paddingHorizontal: PANEL_SIDE,
    paddingBottom: 8,
    gap: KEY_COLUMN_GAP,
  },
  barButton: { flex: 1, borderRadius: KEY_RADIUS, alignItems: 'center', justifyContent: 'center' },
  noticeRow: {
    position: 'absolute',
    top: 2 * NOTICE_CENTER - FACE_TOP,
    height: 2 * (FACE_TOP - NOTICE_CENTER),
    left: NOTICE_INSET,
    right: NOTICE_INSET,
    justifyContent: 'center',
    alignItems: 'center',
  },
  runningNotice: {
    left: HEADER_PADDING_HORIZONTAL,
    right: VOICE_ABORT_INSET + VOICE_ABORT_SIZE + NOTICE_INSET,
    alignItems: 'flex-start',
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
  noticeWithDetail: { paddingVertical: 6 },
  stackedNotice: { flexDirection: 'column', alignItems: 'stretch', width: '100%', gap: 0 },
  stackedRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  noticeCopy: { flexShrink: 1, minWidth: 0 },
  noticeTitle: { flexShrink: 1, fontSize: 13, lineHeight: 16, fontWeight: '600' },
  noticeDetail: { flexShrink: 1, fontSize: 11, lineHeight: 13 },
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
