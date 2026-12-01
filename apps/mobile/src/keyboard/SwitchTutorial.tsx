import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from 'react-native';
import {
  TUTORIAL_BUTTON_HEIGHT,
  TUTORIAL_DOT,
  TUTORIAL_DOT_SPACING,
  TUTORIAL_DOTS_GAP,
  TUTORIAL_FONT,
  TUTORIAL_FOOTER_HEIGHT,
  TUTORIAL_INSET,
  TUTORIAL_PADDING,
  TUTORIAL_PAUSE_MS,
  TUTORIAL_RADIUS,
  TUTORIAL_SWIPE_MS,
} from './geometry';
import { SwipeTracker } from './gestures';
import { Icon } from './Icon';
import { KText } from './KText';
import type { KeyboardStrings } from './strings.localized';
import {
  SWITCH_TUTORIAL_PAGES,
  isLastTutorialPage,
  turnTutorialPage,
  type SwitchTutorialPage,
} from './switch-tutorial';
import type { KeyboardPalette } from './theme';

export interface SwitchTutorialProps {
  /** Top edge and dimensions of the current side: The card only covers the current side, and the total height of the top bar and keyboard remains unchanged. */
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
  /** The last page was clicked with the option "Understood". */
  onDone(): void;
  /** Actually swiped left on the card (`1` to the next item, `-1` to return to the previous one): The caller switched the keyboard and dismissed the tutorial. */
  onSwipe(direction: -1 | 1): void;
}

/** Key position placeholders in the schematic diagram: three rows, with the number of blocks per row matching the number of letter layers on a real keyboard. */
const KEY_ROWS = [10, 9, 7] as const;
const KEY_GAP = 5;
const MINI_SWITCHER_HEIGHT = 22;
const MINI_SEGMENT_WIDTH = 30;
const HAND = 44;
const TOUCH = 30;
const STAGE_PADDING = 8;

/**
 * Switch Teaching: A rounded card covering the current one, two pages - swipe left/right to switch the keyboard, press the voice button once to start, and press again to stop.
 *
 * First, lay an opaque keyboard layer on the entire surface. The keys below are neither visible nor touchable. By sliding the keyboard along the card according to the instructions, the keyboard will actually switch, and the teaching will be terminated accordingly.
 * The schematic diagram is entirely drawn from views, using the keyboard's theme color, without any bitmaps; the animation only involves shape and transparency changes, and is native-driven.
 */
export function SwitchTutorial({
  top,
  width,
  height,
  palette,
  strings,
  onDone,
  onSwipe,
}: SwitchTutorialProps): React.JSX.Element {
  const [index, setIndex] = useState(0);
  const page = SWITCH_TUTORIAL_PAGES[index] ?? 'swipe';
  const last = isLastTutorialPage(index);
  const phase = useTutorialPhase(page);
  const swipe = useRef<SwipeTracker | null>(null);
  // After the swipe is initiated, the subsequent touch will no longer be considered a button click: The finger may accidentally land on a button while swiping to page.
  const swiped = useRef(false);

  const cardWidth = Math.max(0, width - TUTORIAL_INSET * 2);
  const cardHeight = Math.max(0, height - TUTORIAL_INSET);
  const artWidth = Math.max(0, cardWidth - TUTORIAL_PADDING * 2);
  const artHeight = Math.max(
    0,
    cardHeight -
      TUTORIAL_PADDING * 2 -
      TUTORIAL_FOOTER_HEIGHT -
      TUTORIAL_DOTS_GAP -
      TUTORIAL_DOT -
      TUTORIAL_DOTS_GAP,
  );

  return (
    <View
      accessibilityViewIsModal
      style={[styles.layer, { top, width, height, backgroundColor: palette.panel }]}
      onStartShouldSetResponder={() => true}
      onTouchStart={(event) => {
        const touch = first(event);
        swiped.current = false;
        swipe.current = new SwipeTracker(touch.x, touch.y, touch.t);
      }}
      onTouchMove={(event) => {
        const touch = first(event);
        swipe.current?.move(touch.x, touch.y, touch.t);
        if (swipe.current?.swiping) swiped.current = true;
      }}
      onTouchEnd={(event) => {
        const touch = first(event);
        const direction = swipe.current?.end(touch.x, touch.t) ?? 0;
        swipe.current = null;
        if (direction !== 0) onSwipe(direction);
      }}
      onTouchCancel={() => {
        swipe.current = null;
      }}
    >
      <View
        style={[
          styles.card,
          { width: cardWidth, height: cardHeight, backgroundColor: palette.key },
        ]}
      >
        <View pointerEvents="none" style={{ width: artWidth, height: artHeight }}>
          {page === 'swipe' ? (
            <SwipeArt width={artWidth} height={artHeight} palette={palette} />
          ) : (
            <VoiceArt phase={phase} palette={palette} />
          )}
        </View>
        <View style={styles.footer}>
          <KText numberOfLines={2} style={[styles.caption, { color: palette.foreground }]}>
            {page === 'swipe' ? strings.tutorialSwipe : strings.tutorialVoice}
          </KText>
          <Pressable
            accessibilityRole="button"
            hitSlop={6}
            onPress={() => {
              if (swiped.current) return;
              if (last) onDone();
              else setIndex((current) => turnTutorialPage(current, 1));
            }}
            style={({ pressed }) => [
              styles.button,
              { backgroundColor: palette.float, opacity: pressed ? 0.8 : 1 },
            ]}
          >
            <KText style={[styles.buttonLabel, { color: palette.floatForeground }]}>
              {last ? strings.tutorialDone : strings.tutorialNext}
            </KText>
          </Pressable>
        </View>
        <View pointerEvents="none" style={styles.dots}>
          {SWITCH_TUTORIAL_PAGES.map((name, position) => (
            <View
              key={name}
              style={[
                styles.dot,
                { backgroundColor: position === index ? palette.foreground : palette.faint },
              ]}
            />
          ))}
        </View>
      </View>
    </View>
  );
}

/** Scroll with just one finger: Capture the first change in touch during this event. */
function first(event: GestureResponderEvent): { x: number; y: number; t: number } {
  const touch = event.nativeEvent.changedTouches[0] ?? event.nativeEvent;
  return { x: touch.pageX, y: touch.pageY, t: touch.timestamp };
}

/** System "Reduce Dynamic Effects": Do not move until a definite "Not Enabled" state is reached, to avoid moving first and then stopping. */
function useReduceMotion(): boolean | null {
  const [reduce, setReduce] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        if (live) setReduce(value);
      },
      () => {
        if (live) setReduce(false);
      },
    );
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduce;
}

/**
 * Unique clock for the illustrative animation: 0 → 1 → 0, repeating back and forth, stopping at both ends; flipping pages starts from 0 again.
 * When the dynamic effect is reduced to 0, it becomes a static image.
 */
function useTutorialPhase(page: SwitchTutorialPage): Animated.Value {
  const phase = useRef(new Animated.Value(0)).current;
  const reduce = useReduceMotion();
  useEffect(() => {
    phase.setValue(0);
    if (reduce !== false) return undefined;
    const leg = (toValue: number) =>
      Animated.timing(phase, {
        toValue,
        duration: TUTORIAL_SWIPE_MS,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      });
    const loop = Animated.loop(
      Animated.sequence([
        Animated.delay(TUTORIAL_PAUSE_MS),
        leg(1),
        Animated.delay(TUTORIAL_PAUSE_MS),
        leg(0),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [phase, page, reduce]);
  return phase;
}

/** Stop at this moment when the dynamic effect is weakened: the hand is on the right side, not yet sliding. */
const SWIPE_STILL = 0.1;

/**
 * Slide to simulate your own clock: 0 → 1. Walk a full cycle at a constant speed, then start over. One cycle consists of "press, slide left, lift your hand, stop, press, slide right, lift your hand, stop".
 * The lift and press must be two separate beats, so the hand moves like it's sliding rather than moving back and forth, so there's no need for a reciprocating clock.
 */
function useSwipeCycle(): Animated.Value {
  const cycle = useRef(new Animated.Value(SWIPE_STILL)).current;
  const reduce = useReduceMotion();
  useEffect(() => {
    if (reduce !== false) {
      cycle.setValue(SWIPE_STILL);
      return undefined;
    }
    cycle.setValue(0);
    const loop = Animated.loop(
      Animated.timing(cycle, {
        toValue: 1,
        duration: (TUTORIAL_SWIPE_MS + TUTORIAL_PAUSE_MS) * 2,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [cycle, reduce]);
  return cycle;
}

/**
 * Page 1: A small keypad is shown, with two sides arranged side by side—the voice side (one voice key) and the typing side (three row key positions).
 * A hand (hand-shaped icon) is placed on the keyboard and dragged to the left, causing the entire surface to slide along with the finger as it types; when dragged to the right, the voice input surface slides back.
 * The toggle bar in the upper right corner indicates the selected item for synchronization—swiping left moves to the next keyboard, in the same direction as the actual gesture.
 * Static image (with reduced dynamic effects) stops at the audio interface, with a finger hovering on the right side.
 */
function SwipeArt({
  width,
  height,
  palette,
}: {
  width: number;
  height: number;
  palette: KeyboardPalette;
}): React.JSX.Element {
  const cycle = useSwipeCycle();
  const stageHeight = Math.max(0, height - MINI_SWITCHER_HEIGHT - KEY_GAP * 2);
  const inner = Math.max(0, width - STAGE_PADDING * 2);
  const rowsHeight = Math.max(0, stageHeight - STAGE_PADDING * 2);
  const blockHeight = Math.max(
    0,
    Math.min(24, (rowsHeight - KEY_GAP * (KEY_ROWS.length - 1)) / KEY_ROWS.length),
  );
  const blockWidth = Math.max(0, (inner - KEY_GAP * (KEY_ROWS[0] - 1)) / KEY_ROWS[0]);
  const travel = width * 0.3;
  // One cycle: 0.10 press → 0.35 slide to left → lift hand → 0.60 press → 0.85 slide back to right → lift hand. The face follows only during the two segments when the hand is pressed.
  const beats = [0, 0.1, 0.35, 0.6, 0.85, 1];
  const paneX = cycle.interpolate({ inputRange: beats, outputRange: [0, 0, -width, -width, 0, 0] });
  const fingerX = cycle.interpolate({
    inputRange: beats,
    outputRange: [travel, travel, -travel, -travel, travel, travel],
  });
  // Hand: Appears when dropped and shrinks to the size of the pressed area. After sliding, it rises, expands, fades out, and then drops to the other side.
  const lift = [0, 0.05, 0.1, 0.35, 0.43, 0.5, 0.55, 0.6, 0.85, 0.93, 1];
  const fingerOpacity = cycle.interpolate({
    inputRange: lift,
    outputRange: [0, 1, 1, 1, 0, 0, 1, 1, 1, 0, 0],
  });
  const fingerScale = cycle.interpolate({
    inputRange: lift,
    outputRange: [1.2, 1.2, 1, 1, 1.2, 1.2, 1.2, 1, 1, 1.2, 1.2],
  });
  // Finger Touch: Lights only when pressed.
  const touchOpacity = cycle.interpolate({
    inputRange: [0, 0.08, 0.1, 0.35, 0.38, 0.58, 0.6, 0.85, 0.88, 1],
    outputRange: [0, 0, 0.3, 0.3, 0, 0, 0.3, 0.3, 0, 0],
  });
  const select = [0, 0.2, 0.3, 0.7, 0.8, 1];
  const voiceSelected = cycle.interpolate({ inputRange: select, outputRange: [1, 1, 0, 0, 1, 1] });
  const typingSelected = cycle.interpolate({ inputRange: select, outputRange: [0, 0, 1, 1, 0, 0] });
  return (
    <View style={styles.art}>
      <View style={[styles.miniTrack, { backgroundColor: palette.switcherTrack }]}>
        <View style={styles.miniSegment}>
          <Animated.View
            style={[
              styles.miniSelected,
              { backgroundColor: palette.key, borderColor: palette.focus, opacity: voiceSelected },
            ]}
          />
          <Icon name="waveform" color={palette.foreground} size={12} />
        </View>
        <View style={styles.miniSegment}>
          <Animated.View
            style={[
              styles.miniSelected,
              { backgroundColor: palette.key, borderColor: palette.focus, opacity: typingSelected },
            ]}
          />
          <KText style={[styles.miniGlyph, { color: palette.foreground }]}>A</KText>
        </View>
      </View>
      <View style={[styles.stage, { height: stageHeight, backgroundColor: palette.panel }]}>
        <Animated.View
          style={[styles.panes, { width: width * 2, transform: [{ translateX: paneX }] }]}
        >
          <View style={[styles.pane, { width }]}>
            <View style={[styles.stageVoiceKey, { backgroundColor: palette.float }]}>
              <Icon name="mic" color={palette.floatForeground} size={22} />
            </View>
          </View>
          <View style={[styles.pane, { width, gap: KEY_GAP }]}>
            {KEY_ROWS.map((count, row) => (
              <View key={row} style={styles.keyRow}>
                {Array.from({ length: count }, (_, column) => (
                  <View
                    key={column}
                    style={{
                      width: blockWidth,
                      height: blockHeight,
                      borderRadius: 5,
                      backgroundColor: palette.key,
                    }}
                  />
                ))}
              </View>
            ))}
          </View>
        </Animated.View>
        {/* Finger at the center of the hand-shaped icon, slightly to the left: the contact pad under the finger, the entire hand moved downward, allowing the finger to rest on the middle line of the keyboard. */}
        <Animated.View style={[styles.hand, { transform: [{ translateX: fingerX }] }]}>
          <Animated.View
            style={[styles.touch, { backgroundColor: palette.foreground, opacity: touchOpacity }]}
          />
          <Animated.View style={{ opacity: fingerOpacity, transform: [{ scale: fingerScale }] }}>
            <Icon name="hand" color={palette.foreground} size={HAND} />
          </Animated.View>
        </Animated.View>
      </View>
    </View>
  );
}

/** Second page: A voice key indicates that the outer circle fades out over time—like when you click it; the static image is the voice key itself. */
function VoiceArt({
  phase,
  palette,
}: {
  phase: Animated.Value;
  palette: KeyboardPalette;
}): React.JSX.Element {
  const scale = phase.interpolate({ inputRange: [0, 1], outputRange: [1, 1.3] });
  const opacity = phase.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  return (
    <View style={[styles.art, styles.voiceArt]}>
      <Animated.View
        style={[
          styles.voicePulse,
          { backgroundColor: palette.switcherTrack, opacity, transform: [{ scale }] },
        ]}
      />
      <View style={[styles.voiceKey, { backgroundColor: palette.float }]}>
        <Icon name="mic" color={palette.floatForeground} size={26} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', left: 0, alignItems: 'center' },
  card: { borderRadius: TUTORIAL_RADIUS, padding: TUTORIAL_PADDING, overflow: 'hidden' },
  footer: {
    height: TUTORIAL_FOOTER_HEIGHT,
    marginTop: TUTORIAL_DOTS_GAP,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  caption: { flex: 1, fontSize: TUTORIAL_FONT, lineHeight: 20, fontWeight: '500' },
  button: {
    height: TUTORIAL_BUTTON_HEIGHT,
    borderRadius: TUTORIAL_BUTTON_HEIGHT / 2,
    paddingHorizontal: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonLabel: { fontSize: TUTORIAL_FONT, fontWeight: '600' },
  dots: {
    height: TUTORIAL_DOT,
    marginTop: TUTORIAL_DOTS_GAP,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: TUTORIAL_DOT_SPACING,
  },
  dot: { width: TUTORIAL_DOT, height: TUTORIAL_DOT, borderRadius: TUTORIAL_DOT / 2 },
  art: { flex: 1 },
  miniTrack: {
    alignSelf: 'flex-end',
    height: MINI_SWITCHER_HEIGHT,
    borderRadius: MINI_SWITCHER_HEIGHT / 2,
    padding: 2,
    flexDirection: 'row',
  },
  miniSegment: {
    width: MINI_SEGMENT_WIDTH,
    height: MINI_SWITCHER_HEIGHT - 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  miniSelected: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
    borderRadius: (MINI_SWITCHER_HEIGHT - 4) / 2,
    borderWidth: 1,
  },
  miniGlyph: { fontSize: 11, fontWeight: '600' },
  stage: { marginTop: KEY_GAP * 2, borderRadius: 12, overflow: 'hidden', justifyContent: 'center' },
  panes: { flex: 1, flexDirection: 'row' },
  pane: { alignItems: 'center', justifyContent: 'center', padding: STAGE_PADDING },
  stageVoiceKey: {
    width: 120,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyRow: { flexDirection: 'row', justifyContent: 'center', gap: KEY_GAP },
  hand: {
    position: 'absolute',
    alignSelf: 'center',
    top: '50%',
    marginTop: -HAND * 0.25,
    width: HAND,
    height: HAND,
  },
  touch: {
    position: 'absolute',
    left: HAND * 0.48 - TOUCH / 2,
    top: HAND * 0.25 - TOUCH / 2,
    width: TOUCH,
    height: TOUCH,
    borderRadius: TOUCH / 2,
  },
  voiceArt: { alignItems: 'center', justifyContent: 'center' },
  voicePulse: { position: 'absolute', width: 104, height: 44, borderRadius: 22 },
  voiceKey: {
    width: 104,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
