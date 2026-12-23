import React, { useEffect, useRef, useState } from 'react';
import {
  PixelRatio,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { IS_HARMONY } from '../native/platform';
import { wantsAddEntry, wantsSwitcher } from './gestures';
import {
  CANDIDATE_DIVIDER_HEIGHT,
  CANDIDATE_FONT,
  CANDIDATE_PADDING_HORIZONTAL,
  GLOBE_GAP,
  HEADER_BOTTOM_PADDING,
  HEADER_BUTTON,
  HEADER_HEIGHT,
  HEADER_ICON,
  HEADER_PADDING_HORIZONTAL,
  HEADER_TOP,
  WORDMARK_WIDTH,
  SWITCHER_ADD_WIDTH,
  SWITCHER_HEIGHT,
  SWITCHER_ITEM_HEIGHT,
  SWITCHER_ITEM_WIDTH,
  SWITCHER_PADDING,
  switcherViewport,
} from './geometry';
import { Icon, Wordmark } from './Icon';
import { KText } from './KText';
import type { ImeSnapshot, KeyboardEntry, KeyboardModel } from './model';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';

export interface HeaderProps {
  readonly model: KeyboardModel;
  readonly snapshot: ImeSnapshot;
  /** The typing surface is bound to the engine and the buffer is not empty: the top bar is set as the candidate bar. */
  readonly composing: boolean;
  readonly width: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
  onSelectKeyboard(id: string): void;
  onAddKeyboard(): void;
  onCandidate(index: number): void;
  onTogglePanel(): void;
}

/**
 * Top bar: Located 12 units from the top of the keyboard, 52 units in height, three-state mutual exclusion—
 * Running in progress, only character markers remain (aborted × at the upper right corner of the keyboard); the character selection is in the candidate bar; the rest are character markers, Earth keys, and switch bars (same geometry as Typeless).
 */
export function Header(props: HeaderProps): React.JSX.Element {
  const { model } = props;
  let content: React.JSX.Element;
  if (model.voice.runActive) content = <HeaderBrand {...props} />;
  else if (props.composing) content = <CandidateBar {...props} />;
  else content = <IdleHeader {...props} />;
  return (
    <View
      style={[
        styles.header,
        props.composing && !model.voice.runActive ? styles.candidateHeader : null,
      ]}
    >
      {content}
    </View>
  );
}

function IdleHeader(props: HeaderProps): React.JSX.Element {
  const { model, palette, strings } = props;
  const showSwitcher = !model.secureInput && wantsSwitcher(model.keyboards);
  return (
    <>
      <View style={styles.leading}>
        <HeaderBrand {...props} />
        {model.needsGlobe ? (
          // Earth Key Only Shows Appearance: The system input method list can only be received by native controls. The native controls overlay a transparent control at the same position.
          <View pointerEvents="none" style={styles.globe} accessibilityLabel={strings.globe}>
            <Icon name="globe" color={palette.foreground} size={HEADER_ICON} />
          </View>
        ) : null}
      </View>
      {model.secureInput ? (
        <KText
          numberOfLines={2}
          adjustsFontSizeToFit
          minimumFontScale={0.9}
          style={[styles.hint, { color: palette.muted }]}
        >
          {strings.secureLocalOnly}
        </KText>
      ) : showSwitcher ? (
        <Switcher {...props} />
      ) : model.voiceHintPending ? (
        <KText
          numberOfLines={2}
          adjustsFontSizeToFit
          minimumFontScale={0.9}
          style={[styles.hint, { color: palette.foreground }]}
        >
          {strings.voiceHint}
        </KText>
      ) : null}
    </>
  );
}

function HeaderBrand({ palette, strings, model }: HeaderProps): React.JSX.Element {
  const logo = <Wordmark color={palette.foreground} />;
  if (!IS_HARMONY || model.secureInput) return logo;
  return (
    <View style={styles.brand}>
      {logo}
      <KText
        numberOfLines={1}
        adjustsFontSizeToFit
        style={[styles.disclosure, { color: palette.foreground }]}
      >
        {strings.aiGenerated}
      </KText>
    </View>
  );
}

/**
 * The selected segment has a neutral keycap and a single accent outline.
 * The screen capacity is divided into three levels by width; if it exceeds, the content scrolls horizontally within the bar.
 */
function Switcher({
  model,
  palette,
  strings,
  width,
  onSelectKeyboard,
  onAddKeyboard,
}: HeaderProps): React.JSX.Element {
  const add = wantsAddEntry(model.keyboards);
  const viewport = switcherViewport(width, model.needsGlobe, add);
  const total = model.keyboards.length * SWITCHER_ITEM_WIDTH;
  const scroller = useRef<ScrollView>(null);
  const selected = model.keyboards.findIndex((entry) => entry.id === model.selectedId);
  const offset = Math.max(
    0,
    Math.min(total - viewport, (selected + 0.5) * SWITCHER_ITEM_WIDTH - viewport / 2),
  );
  useEffect(() => {
    scroller.current?.scrollTo({ x: offset, animated: false });
  }, [offset, selected, viewport]);
  const items = model.keyboards.map((entry) => (
    <SwitcherItem
      key={entry.id}
      entry={entry}
      selected={entry.id === model.selectedId}
      palette={palette}
      label={entry.kind === 'voice' ? strings.voice : entry.glyph}
      onPress={() => onSelectKeyboard(entry.id)}
    />
  ));
  return (
    <View style={[styles.track, { backgroundColor: palette.switcherTrack }]}>
      {total > viewport ? (
        <ScrollView
          ref={scroller}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ width: viewport }}
          contentOffset={{ x: offset, y: 0 }}
        >
          {items}
        </ScrollView>
      ) : (
        items
      )}
      {add ? (
        <Pressable
          onPress={onAddKeyboard}
          accessibilityRole="button"
          accessibilityLabel={strings.addKeyboard}
          style={styles.add}
        >
          <Icon name="plus" color={palette.muted} size={20} />
        </Pressable>
      ) : null}
    </View>
  );
}

function SwitcherItem({
  entry,
  selected,
  palette,
  label,
  onPress,
}: {
  entry: KeyboardEntry;
  selected: boolean;
  palette: KeyboardPalette;
  label: string;
  onPress(): void;
}): React.JSX.Element {
  const tint = selected ? palette.foreground : palette.muted;
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      style={[
        styles.item,
        selected
          ? { backgroundColor: palette.key, borderColor: palette.focus, borderWidth: 1.5 }
          : null,
      ]}
    >
      {entry.kind === 'voice' ? (
        <Icon name="waveform" color={tint} size={20} />
      ) : (
        <KText style={[styles.glyph, { color: tint }]}>{entry.glyph}</KText>
      )}
    </Pressable>
  );
}

/**
 * Candidate column: Scrolling horizontally, the first item is the default item; does not display the encoding when there are candidates.
 * No candidates are displayed for the entered letters (cannot click). Candidates are displayed beyond one screen or there is another page to expand the entry.
 */
function CandidateBar({
  snapshot,
  palette,
  strings,
  onCandidate,
  onTogglePanel,
}: HeaderProps): React.JSX.Element {
  const [viewport, setViewport] = useState(0);
  const [content, setContent] = useState(0);
  const candidates = snapshot.candidates;
  const expandable = content > viewport + 1 || !snapshot.isLastPage;
  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="always"
        style={styles.candidates}
        contentContainerStyle={styles.candidateRow}
        onLayout={(event: LayoutChangeEvent) => setViewport(event.nativeEvent.layout.width)}
        onContentSizeChange={(width) => setContent(width)}
      >
        {candidates.length === 0 ? (
          // Engine has no candidates: Displays the typed letters, which cannot be selected or are not candidates.
          <KText style={[styles.placeholder, { color: palette.muted }]}>{snapshot.input}</KText>
        ) : (
          candidates.map((candidate, index) => (
            <React.Fragment key={`${snapshot.pageNo}:${index}`}>
              {index > 0 ? (
                <View style={[styles.divider, { backgroundColor: palette.faint }]} />
              ) : null}
              <Pressable
                onPress={() => onCandidate(index)}
                accessibilityRole="button"
                accessibilityLabel={candidate.text}
                accessibilityHint={candidate.comment || undefined}
                style={({ pressed }) => [
                  styles.candidate,
                  pressed ? { backgroundColor: palette.keyPressed } : null,
                ]}
              >
                <KText
                  style={[
                    styles.candidateText,
                    { color: palette.foreground },
                    index === 0 ? styles.candidateFirst : null,
                  ]}
                >
                  {candidate.text}
                </KText>
              </Pressable>
            </React.Fragment>
          ))
        )}
      </ScrollView>
      {expandable ? (
        <Pressable
          onPress={onTogglePanel}
          accessibilityRole="button"
          accessibilityLabel={strings.expand}
          style={styles.expand}
        >
          <Icon name="chevron-down" color={palette.foreground} size={HEADER_ICON} />
        </Pressable>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  header: {
    position: 'absolute',
    top: HEADER_TOP,
    left: 0,
    right: 0,
    height: HEADER_HEIGHT,
    paddingHorizontal: HEADER_PADDING_HORIZONTAL,
    paddingBottom: HEADER_BOTTOM_PADDING,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  candidateHeader: { paddingHorizontal: CANDIDATE_PADDING_HORIZONTAL },
  brand: { width: WORDMARK_WIDTH, alignItems: 'center' },
  disclosure: { fontSize: 12, lineHeight: 16, fontWeight: '500', marginTop: 2 },
  leading: { flexDirection: 'row', alignItems: 'center' },
  globe: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    marginLeft: GLOBE_GAP,
    alignItems: 'center',
    justifyContent: 'center',
  },
  hint: {
    fontSize: 13,
    fontWeight: '500',
    marginLeft: GLOBE_GAP,
    flexShrink: 1,
    textAlign: 'right',
  },
  track: {
    height: SWITCHER_HEIGHT,
    padding: SWITCHER_PADDING,
    borderRadius: SWITCHER_HEIGHT / 2,
    flexDirection: 'row',
    alignItems: 'center',
  },
  item: {
    width: SWITCHER_ITEM_WIDTH,
    height: SWITCHER_ITEM_HEIGHT,
    borderRadius: SWITCHER_ITEM_HEIGHT / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Fill the segment width and center again: The font size measured by the manufacturer's system is too small. Without leaving any margin, "EN" will be cut down to "E".
  glyph: { width: '100%', fontSize: 14, fontWeight: '500', textAlign: 'center' },
  add: {
    width: SWITCHER_ADD_WIDTH,
    height: SWITCHER_ITEM_HEIGHT,
    alignItems: 'center',
    justifyContent: 'center',
  },
  candidates: { flex: 1, alignSelf: 'stretch' },
  candidateRow: { alignItems: 'center' },
  placeholder: { fontSize: 16, paddingHorizontal: CANDIDATE_PADDING_HORIZONTAL },
  divider: { width: 1 / PixelRatio.get(), height: CANDIDATE_DIVIDER_HEIGHT },
  candidate: {
    paddingHorizontal: CANDIDATE_PADDING_HORIZONTAL,
    alignSelf: 'stretch',
    justifyContent: 'center',
    borderRadius: 8,
  },
  candidateText: { fontSize: CANDIDATE_FONT },
  candidateFirst: { fontWeight: '600' },
  expand: {
    width: HEADER_BUTTON,
    height: HEADER_BUTTON,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
