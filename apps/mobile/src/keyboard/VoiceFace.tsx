import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from 'react-native';
import {
  EDIT_HINT_FONT,
  EDIT_HINT_LINE,
  EDIT_INSET,
  EDIT_PREVIEW_FONT,
  EDIT_PREVIEW_LINE,
  EDIT_PREVIEW_PADDING_H,
  EDIT_PREVIEW_PADDING_V,
  EDIT_TEXT_LEFT,
  EDIT_TITLE_FONT,
  EDIT_TITLE_LINE,
  KEY_RADIUS,
  PUNCTUATION_GAP,
  PUNCTUATION_HEIGHT,
  PUNCTUATION_ITEM,
  VOICE_AT_FONT,
  VOICE_AT_LINE,
  VOICE_BAR_GAP,
  VOICE_BAR_MAX,
  VOICE_BAR_MIN,
  VOICE_BAR_MS,
  VOICE_BAR_RESET_MS,
  VOICE_BAR_WIDTH,
  VOICE_BUTTON_BOX,
  VOICE_CAPSULE_HEIGHT,
  VOICE_CAPSULE_LABEL_FONT,
  VOICE_CAPSULE_LABEL_INSET,
  VOICE_CAPSULE_WIDTH,
  VOICE_DELETE_ICON,
  VOICE_EDIT_DISABLED_OPACITY,
  VOICE_EDIT_ICON,
  VOICE_GLOW_MS,
  VOICE_KEYS_FADE_MS,
  VOICE_MIC_ICON,
  VOICE_PRESSED_OPACITY,
  VOICE_PROGRESS_FILL_MS,
  VOICE_PROGRESS_STEPS,
  VOICE_PULSE_MS,
  VOICE_RECORDING_DIAMETER,
  VOICE_RESIZE_MS,
  VOICE_RETURN_FONT,
  VOICE_RETURN_LINE,
  VOICE_ROUND_KEY,
  VOICE_SETTLE_MS,
  VOICE_STATUS_FONT,
  VOICE_STATUS_HEIGHT,
  VOICE_WRITE_ICON,
  editLayout,
  voiceLayout,
  type EditLayout,
} from './geometry';
import { SwipeTracker } from './gestures';
import { Icon } from './Icon';
import { BACKSPACE_REPEAT_DELAY_MS, BACKSPACE_REPEAT_MS } from './key-touches';
import { KText } from './KText';
import type { VoiceEdit, VoicePresentation } from './model';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';
import {
  SILENT_BARS,
  VOICE_LEVEL_FRAME_MS,
  barHeight,
  centerValue,
  glowScale,
  pulseScale,
} from './voice-level';

/** Color names in native protocols (model.ts, unchanged for cross-platform wire) → Floating surface palette. */
const CONTENT_TONE: Record<VoicePresentation['contentTone'], keyof KeyboardPalette> = {
  onOverlay: 'floatForeground',
  positive: 'success',
  warning: 'warning',
  signal: 'danger',
};

/** `@` Duration of long pressing the punctuation horizontal bar. */
export const PUNCTUATION_HOLD_MS = 300;

/**
 * Where the text is placed (voice keyboard, same as Typeless): The text when the capsule is not deformed is in the top title line;
 * Note in the recording that it is located below the large circle, at the same distance as the title line from the outermost edge of the halo; organize the text and write it on the capsule.
 */
/** Title line left blank: Recording and organization go their separate ways; the translation target selection covers the entire keyboard (TranslatePicker), and there is nothing to say about the title line at this moment. */
const UNTITLED: readonly VoicePresentation['state'][] = [
  'listening',
  'refining',
  'connecting',
  'choosing',
];

function titleOf(voice: VoicePresentation): string {
  // The preparation only takes a few hundred milliseconds, and flashing a line saying "Preparing recording" will only make people think there is a freeze (the same as what is actually seen with Typeless).
  return UNTITLED.includes(voice.state) ? '' : voice.text;
}

function promptOf(voice: VoicePresentation): string {
  return voice.state === 'listening' ? voice.text : '';
}

/** Press only in the standby state of the capsule when it is not deformed (same as Typeless): Pressing during recording, preparation, and organization will stop or be ineffective. */
function pressable(voice: VoicePresentation): boolean {
  return !voice.waving && voice.state !== 'connecting' && voice.state !== 'refining';
}

export interface VoiceFaceProps {
  readonly voice: VoicePresentation;
  /** Latest vertical bar (0–1): Updates every time the volume of each block is reached (voice-level.ts). The interface only displays the latest value per frame. */
  readonly bars: React.MutableRefObject<readonly number[]>;
  readonly returnLabel: string;
  readonly spaceLabel: string;
  readonly punctuation: readonly string[];
  readonly width: number;
  readonly height: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
  /** Guided Teaching: When not empty, the entire surface is obscured, leaving only the capsule and the bubble above visible. */
  readonly coach: 'dictation' | 'translation' | 'command' | null;
  /** In teaching, it has already been lightly touched once: replace the bubble with "Do not tap, hold down". */
  readonly coachTapped: boolean;
  canSwipe(): boolean;
  onPressIn(timestampMs: number): void;
  /** Both finger movements and lifts on the capsule are associated with keyboard coordinates: The translation target is determined based on this criterion. */
  onPressMove(x: number, y: number): void;
  onPressOut(timestampMs: number, cancelled: boolean, x: number, y: number): void;
  /**
   * Tapping the writing key uses the capsule's tap semantics. Native code makes the same decision. Holding it opens
   * the rewrite range picker: finger movement and lift carry keyboard coordinates, like the capsule's.
   */
  onCommandPressIn(timestampMs: number): void;
  onCommandPressMove(x: number, y: number): void;
  onCommandPressOut(timestampMs: number, cancelled: boolean, x: number, y: number): void;
  /** Button path diagnosis (only available in native DEBUG build): The mounting of the recording entry and the touch callback are used to determine whether the release was sent to the native system. */
  trace?(message: string): void;
  /** Undo / redo of the latest dictation: the key above "Write for me" shows only while this is set. */
  readonly edit: VoiceEdit | null;
  onUndo(): void;
  onRedo(): void;
  onReturn(): void;
  onBackspace(): void;
  onText(text: string): void;
  onKeyDown(): void;
  onSwipe(direction: -1 | 1): void;
}

/**
 * Voice Panel (voice keyboard, as in Typeless Android clone): The capsule is located in the center of the voice page, with a title line above it.
 * At the bottom, centered is "return". The leftmost text reads "Help me write", and to the right is ⌫, with @ at the bottom. When preparing, recording, and organizing, the three keys at the bottom fade out, and the recording prompt fades in at the line containing "return".
 * The recording capsule grows into a large circle with the center as the core, expanding with the sound and accompanied by a halo.
 */
export function VoiceFace(props: VoiceFaceProps): React.JSX.Element {
  const { voice, width, height, palette } = props;
  const layout = voiceLayout(width, height);

  const keys = useRef(new Animated.Value(voice.runActive ? 0 : 1)).current;
  useEffect(() => {
    Animated.timing(keys, {
      toValue: voice.runActive ? 0 : 1,
      duration: VOICE_KEYS_FADE_MS,
      useNativeDriver: true,
    }).start();
  }, [keys, voice.runActive]);
  // Recording prompts complement the three-key bottom line: Prompts only appear in the latter half of the three-key fade-out (same as Typeless).
  const promptOpacity = keys.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0, 0] });

  const refiningMotion = useRefiningMotion(voice.state);
  const veil = useCoachVeil(props.coach);
  // Edit layout: a command run with material previews it and moves the recording circle to the bottom-left corner.
  // Refining goes back to the centered capsule (same as Typeless).
  const editing =
    voice.editPreview !== undefined &&
    (voice.state === 'listening' || voice.state === 'connecting');
  const edit = editLayout(height);

  const capsuleTouches = useRef(new Set<number>());
  const swipes = useRef(new Map<number, SwipeTracker>());
  const latest = useRef(props);
  latest.current = props;

  const each = (
    event: GestureResponderEvent,
    handle: (id: number, x: number, y: number, t: number) => void,
  ): void => {
    for (const touch of event.nativeEvent.changedTouches) {
      handle(
        Number(touch.identifier),
        touch.pageX,
        touch.pageY,
        touch.timestamp ?? event.nativeEvent.timestamp,
      );
    }
  };

  const commandCoach = props.coach === 'command';
  // In directive teaching, pressing "Help Me Write" starts the preparation process, and the teaching is then terminated. If the key is moved back to the three-key layer at this moment, the parent will be uninstalled and rehung.
  // Lift the view that was already uninstalled; the native version will never receive it, and the candidate remains in the preparation state. Keep pressing the key while holding it in the floating position, and return it to its original position only after releasing it.
  const [heldLifted, setHeldLifted] = useState(false);
  const lifted = commandCoach || heldLifted;
  const capsule = (
    <Capsule
      key="capsule"
      {...props}
      motion={refiningMotion}
      centerY={editing ? edit.circleCenterY : layout.centerY}
      placement={
        editing ? { dx: edit.circleCenterX - width / 2, scale: edit.circleScale } : undefined
      }
      // Bubble first to capsule, then to face: Capsules are registered first, and the horizontal sliding judgment of the face is used to exclude them.
      claim={(event) => each(event, (id) => capsuleTouches.current.add(id))}
    />
  );
  const writeKey = (
    <WriteKey
      key="write"
      label={props.strings.writeForMe}
      palette={palette}
      left={layout.writeLeft}
      top={layout.bottomRowTop}
      // The key in the floating layer is not below the three-key layer. It fades out and cannot be clicked in the ready state; you need to follow the three-key layer yourself. In the three-key layer, just follow the parent level.
      fade={lifted ? keys : undefined}
      runActive={lifted && voice.runActive}
      onPressIn={(timestamp) => {
        if (commandCoach) setHeldLifted(true);
        props.onCommandPressIn(timestamp);
      }}
      onPressMove={(x, y) => props.onCommandPressMove(x, y)}
      onPressOut={(timestamp, cancelled, x, y) => {
        props.onCommandPressOut(timestamp, cancelled, x, y);
        setHeldLifted(false);
      }}
      trace={props.trace}
      claim={(event) => each(event, (id) => capsuleTouches.current.add(id))}
    />
  );

  return (
    <View
      // This layer only has size and touch callbacks: If not pinned, RN will fold it out of the native view tree. Touch events initiated from empty areas will be sent to the parent view.
      // Unreachable swipe determination—only swipes starting from the sub-view (circular button) are valid.
      collapsable={false}
      style={{ width, height }}
      // Sliding switch: Touch initiated on the capsule and "Help Me Write" key is not involved. The sub-view receives the event first, thus it is excluded.
      onTouchStart={(event) =>
        each(event, (id, x, y, t) => {
          if (!capsuleTouches.current.has(id) && latest.current.canSwipe())
            swipes.current.set(id, new SwipeTracker(x, y, t));
        })
      }
      onTouchMove={(event) => each(event, (id, x, y, t) => swipes.current.get(id)?.move(x, y, t))}
      onTouchEnd={(event) =>
        each(event, (id, x, _, t) => {
          const tracker = swipes.current.get(id);
          swipes.current.delete(id);
          capsuleTouches.current.delete(id);
          const direction = tracker?.end(x, t) ?? 0;
          if (direction !== 0 && latest.current.canSwipe()) latest.current.onSwipe(direction);
        })
      }
      onTouchCancel={(event) =>
        each(event, (id) => {
          swipes.current.delete(id);
          capsuleTouches.current.delete(id);
        })
      }
    >
      {/* Title fades in with the microphone: The standby state after organizing the walk is not changed every frame. */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.title,
          { top: layout.titleTop, width, opacity: props.coach ? 0 : refiningMotion.settle },
        ]}
      >
        <KText
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          style={[styles.statusText, { color: palette.foreground }]}
        >
          {titleOf(voice)}
        </KText>
      </Animated.View>
      <Animated.View
        pointerEvents="none"
        style={[
          styles.prompt,
          { top: layout.promptTop, width, opacity: editing ? 0 : promptOpacity },
        ]}
      >
        {/* Translation hint: Include the language name. If there isn’t enough space on the narrow screen, truncate the words without breaking the text. The ending symbol must be clearly visible. */}
        <KText
          adjustsFontSizeToFit
          minimumFontScale={0.75}
          numberOfLines={1}
          style={[styles.statusText, { color: palette.foreground }]}
        >
          {promptOf(voice)}
        </KText>
      </Animated.View>
      <Animated.View
        pointerEvents={voice.runActive ? 'none' : 'box-none'}
        accessibilityElementsHidden={voice.runActive}
        importantForAccessibility={voice.runActive ? 'no-hide-descendants' : 'auto'}
        style={[StyleSheet.absoluteFill, { opacity: keys }]}
      >
        <RoundKey
          background={palette.key}
          pressedBackground={palette.keyPressed}
          style={{
            left: (width - layout.returnWidth) / 2,
            top: layout.bottomRowTop,
            width: layout.returnWidth,
          }}
          onKeyDown={props.onKeyDown}
          onTap={props.onReturn}
        >
          <KText numberOfLines={1} style={[styles.returnText, { color: palette.foreground }]}>
            {props.returnLabel}
          </KText>
        </RoundKey>
        <RoundKey
          background={palette.key}
          pressedBackground={palette.keyPressed}
          style={{ left: layout.roundLeft, top: layout.deleteTop, width: VOICE_ROUND_KEY }}
          onKeyDown={props.onKeyDown}
          onTap={props.onBackspace}
          repeat={props.onBackspace}
        >
          {(pressed) => (
            <Icon
              name={pressed ? 'backspace-filled' : 'backspace'}
              color={palette.foreground}
              size={VOICE_DELETE_ICON}
            />
          )}
        </RoundKey>
        <AtKey
          {...props}
          left={layout.roundLeft}
          top={layout.bottomRowTop}
          onHold={(id) => swipes.current.delete(id)}
        />
        {props.edit ? (
          // Undo of the latest dictation, as in Typeless: above "Write for me", mirroring ⌫ on the right. Once
          // undone it stays in place dimmed (nothing more to undo) and redo shows one row up.
          <RoundKey
            background={palette.key}
            pressedBackground={palette.keyPressed}
            style={{ left: layout.writeLeft, top: layout.deleteTop, width: VOICE_ROUND_KEY }}
            accessibilityLabel={props.strings.undo}
            disabled={props.edit !== 'undo'}
            onKeyDown={props.onKeyDown}
            onTap={props.onUndo}
          >
            <Icon name="undo" color={palette.foreground} size={VOICE_EDIT_ICON} />
          </RoundKey>
        ) : null}
        {props.edit === 'redo' ? (
          // Redo: the undo arrow mirrored, one key pitch above undo (Typeless puts it level with the capsule).
          <RoundKey
            background={palette.key}
            pressedBackground={palette.keyPressed}
            style={{
              left: layout.writeLeft,
              top: layout.deleteTop - (layout.bottomRowTop - layout.deleteTop),
              width: VOICE_ROUND_KEY,
            }}
            accessibilityLabel={props.strings.redo}
            onKeyDown={props.onKeyDown}
            onTap={props.onRedo}
          >
            <Icon
              name="undo"
              color={palette.foreground}
              size={VOICE_EDIT_ICON}
              style={styles.mirrored}
            />
          </RoundKey>
        ) : null}
        {lifted ? null : writeKey}
      </Animated.View>
      {editing ? (
        <EditPanel
          preview={voice.editPreview ?? ''}
          hint={voice.text}
          layout={edit}
          width={width}
          palette={palette}
          strings={props.strings}
        />
      ) : null}
      {/* During instructional commands, the 'Help Me Write' button floats above the mask, with the capsule pressed beneath it. The capsule can be repositioned within the same parent node without re-hanging, and the touch flow continues uninterrupted. */}
      {lifted ? capsule : null}
      {veil.kind ? (
        // The mask ignores touch except for the floating key; horizontal swipe is locked by canSwipe.
        <Animated.View
          key="veil"
          pointerEvents={props.coach ? 'auto' : 'none'}
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: palette.veil, opacity: veil.opacity },
          ]}
        />
      ) : null}
      {lifted ? writeKey : capsule}
      {props.coach ? (
        <CoachBubble
          key="coach"
          coach={props.coach}
          tapped={props.coachTapped}
          palette={palette}
          strings={props.strings}
          width={width}
          anchorTop={commandCoach ? layout.bottomRowTop : layout.centerY - VOICE_CAPSULE_HEIGHT / 2}
          anchorX={commandCoach ? layout.writeLeft + VOICE_ROUND_KEY / 2 : null}
        />
      ) : null}
    </View>
  );
}

/** The mask appears with the teaching, fading out 300ms after the start of the speech (same as Typeless), and is removed after fading out. */
function useCoachVeil(coach: VoiceFaceProps['coach']): {
  kind: VoiceFaceProps['coach'];
  opacity: Animated.Value;
} {
  const [kind, setKind] = useState(coach);
  const opacity = useRef(new Animated.Value(coach ? 1 : 0)).current;
  useEffect(() => {
    if (coach) {
      setKind(coach);
      opacity.setValue(1);
      return undefined;
    }
    const fade = Animated.timing(opacity, {
      toValue: 0,
      duration: COACH_VEIL_FADE_MS,
      useNativeDriver: true,
    });
    fade.start(({ finished }) => {
      if (finished) setKind(null);
    });
    return () => fade.stop();
  }, [coach, opacity]);
  return { kind, opacity };
}

/**
 * The instructional bubble above the floating key: The instruction is「Click 🎙 to speak」pointing to the capsule.
 * Press and slide up 🎙 towards the capsule (switch to "Do not touch, hold down 🎙" after tapping), the command is "Click ✎ to say the command" towards the "Help me write" button.
 * `anchorX` If empty, it means horizontal centering; otherwise, the bubble is placed on the left, and the small triangle aligns with the corresponding horizontal axis.
 */
function CoachBubble({
  coach,
  tapped,
  palette,
  strings,
  width,
  anchorTop,
  anchorX,
}: {
  coach: 'dictation' | 'translation' | 'command';
  tapped: boolean;
  palette: KeyboardPalette;
  strings: KeyboardStrings;
  width: number;
  anchorTop: number;
  anchorX: number | null;
}): React.JSX.Element {
  const [bubbleHeight, setBubbleHeight] = useState(COACH_BUBBLE_HEIGHT);
  const top = anchorTop - COACH_BUBBLE_GAP - COACH_ARROW - bubbleHeight;
  return (
    <View
      pointerEvents="none"
      style={[styles.coach, { top, width }, anchorX === null ? null : { alignItems: 'flex-start' }]}
    >
      <View
        onLayout={(event) => setBubbleHeight(event.nativeEvent.layout.height)}
        style={[
          styles.coachBubble,
          { backgroundColor: palette.float, shadowColor: palette.floatShadow },
        ]}
      >
        <KText style={[styles.coachText, { color: palette.floatForeground }]}>
          {coach === 'translation'
            ? tapped
              ? strings.coachHoldNotTap
              : strings.coachHold
            : strings.coachTap}
        </KText>
        <Icon
          name={coach === 'command' ? 'write' : 'mic'}
          color={palette.floatForeground}
          size={COACH_ICON}
        />
        {coach === 'translation' ? null : (
          <KText style={[styles.coachText, { color: palette.floatForeground }]}>
            {coach === 'command' ? strings.coachCommand : strings.coachSpeak}
          </KText>
        )}
      </View>
      <View
        style={[
          styles.coachArrow,
          { backgroundColor: palette.float },
          anchorX === null
            ? null
            : { marginLeft: Math.max(0, anchorX - COACH_BUBBLE_INSET - COACH_ARROW) },
        ]}
      />
    </View>
  );
}

/**
 * Progress of capsule arrangement: `progress` represents the progress achieved, and `settle` represents the amount of pending content that needs to be displayed.
 * (0 = Complete text formatting and progress bar, 1 = Microphone and title). After the results are received, proceed fully first, then fade out in a cross pattern to standby state.
 * Abort and failure do not complete fully, directly return to 1.
 */
interface RefiningMotion {
  readonly progress: Animated.Value;
  readonly settle: Animated.Value;
  /** Full Walk and Gradual Transition in Progress: Organizing content is still on the capsule. */
  readonly settling: boolean;
}

function useRefiningMotion(state: VoicePresentation['state']): RefiningMotion {
  const [settling, setSettling] = useState(false);
  const previous = useRef(state);
  const progress = useRef(new Animated.Value(0)).current;
  const settle = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (state === 'refining') {
      setSettling(false);
      progress.setValue(0);
      settle.setValue(0);
      let elapsed = 0;
      const run = Animated.sequence(
        VOICE_PROGRESS_STEPS.map(([at, ratio]) => {
          const duration = at - elapsed;
          elapsed = at;
          return Animated.timing(progress, { toValue: ratio, duration, useNativeDriver: true });
        }),
      );
      run.start();
      return () => run.stop();
    }
    if (before === 'refining' && state === 'success') {
      setSettling(true);
      const done = Animated.sequence([
        Animated.timing(progress, {
          toValue: 1,
          duration: VOICE_PROGRESS_FILL_MS,
          useNativeDriver: true,
        }),
        Animated.timing(settle, { toValue: 1, duration: VOICE_SETTLE_MS, useNativeDriver: true }),
      ]);
      // When interrupted (stopped), still return: Do not let the content get stuck in the capsule.
      done.start(() => setSettling(false));
      return () => done.stop();
    }
    setSettling(false);
    settle.setValue(1);
    return undefined;
  }, [progress, settle, state]);
  return { progress, settle, settling };
}

function Capsule({
  voice,
  bars: latestBars,
  motion,
  palette,
  strings,
  width,
  centerY,
  onPressIn,
  onPressMove,
  onPressOut,
  claim,
  placement,
}: VoiceFaceProps & {
  motion: RefiningMotion;
  centerY: number;
  claim(event: GestureResponderEvent): void;
  /** Edit layout: shift the circle horizontally and shrink it (glow included) around its own center. */
  placement?: { readonly dx: number; readonly scale: number };
}): React.JSX.Element {
  const recording = voice.waving;
  const refining = voice.state === 'refining';
  const { progress, settle, settling } = motion;
  const label = useRef(voice.text);
  if (refining) label.current = voice.text;
  const showRefining = refining || settling;
  const targetWidth = recording ? VOICE_RECORDING_DIAMETER : VOICE_CAPSULE_WIDTH;
  const targetHeight = recording ? VOICE_RECORDING_DIAMETER : VOICE_CAPSULE_HEIGHT;
  const capsuleWidth = useRef(new Animated.Value(targetWidth)).current;
  const capsuleHeight = useRef(new Animated.Value(targetHeight)).current;
  // Glow only appears after the large circle is formed (same as Typeless): A circle should not appear first outside the deformed capsule.
  const [grown, setGrown] = useState(false);
  useEffect(() => {
    if (!recording) setGrown(false);
    const resize = Animated.parallel([
      Animated.timing(capsuleWidth, {
        toValue: targetWidth,
        duration: VOICE_RESIZE_MS,
        useNativeDriver: false,
      }),
      Animated.timing(capsuleHeight, {
        toValue: targetHeight,
        duration: VOICE_RESIZE_MS,
        useNativeDriver: false,
      }),
    ]);
    resize.start(({ finished }) => {
      if (finished && recording) setGrown(true);
    });
    return () => resize.stop();
  }, [capsuleWidth, capsuleHeight, targetWidth, targetHeight, recording]);

  const { bars, pulse, glow } = useVoiceMotion(recording, grown, latestBars);
  const [pressed, setPressed] = useState(false);
  const content = palette[CONTENT_TONE[voice.contentTone]];
  const timestamp = (event: GestureResponderEvent): number => event.nativeEvent.timestamp;
  // The keyboard root view covers the entire surface, and the page coordinates touched are the keyboard coordinates; the selection surface (TranslatePicker) is hit at the same coordinates.
  const point = (event: GestureResponderEvent): [number, number] => {
    const touch = event.nativeEvent.changedTouches[0] ?? event.nativeEvent;
    return [touch.pageX, touch.pageY];
  };
  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.buttonBox,
        { top: centerY - VOICE_BUTTON_BOX / 2, width },
        placement
          ? { transform: [{ translateX: placement.dx }, { scale: placement.scale }] }
          : null,
      ]}
    >
      {recording && grown ? (
        <Animated.View
          pointerEvents="none"
          style={[styles.glow, { backgroundColor: palette.glow, transform: [{ scale: glow }] }]}
        />
      ) : null}
      {/* The outer layer only handles magnification (native driver), while the inner layer handles dimensioning and background color (JavaScript driver): No mixing of both drivers for the same node is allowed. */}
      <Animated.View
        pointerEvents="box-none"
        style={{
          transform: [{ scale: pulse }],
          opacity: pressed && pressable(voice) ? VOICE_PRESSED_OPACITY : 1,
        }}
      >
        <Animated.View
          accessibilityRole="button"
          accessibilityLabel={showRefining ? label.current : voice.text}
          accessibilityValue={
            voice.showMic
              ? { text: voice.micFilled ? strings.capsuleReady : strings.capsuleSwitchRequired }
              : undefined
          }
          onTouchStart={(event) => {
            claim(event);
            setPressed(true);
            onPressIn(timestamp(event));
          }}
          onTouchMove={(event) => onPressMove(...point(event))}
          onTouchEnd={(event) => {
            setPressed(false);
            onPressOut(timestamp(event), false, ...point(event));
          }}
          onTouchCancel={(event) => {
            setPressed(false);
            onPressOut(timestamp(event), true, ...point(event));
          }}
          style={[
            styles.capsule,
            { width: capsuleWidth, height: capsuleHeight, backgroundColor: palette.float },
          ]}
        >
          {recording ? (
            <View pointerEvents="none" style={styles.bars}>
              {bars.map((barHeightValue, index) => (
                <Bar key={index} height={barHeightValue} color={content} />
              ))}
            </View>
          ) : (
            <>
              {showRefining ? (
                // Arrange the text and progress bar fade out together (only change the transparency, using native animation).
                <Animated.View
                  pointerEvents="none"
                  style={[
                    styles.refining,
                    { opacity: settle.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }) },
                  ]}
                >
                  <Animated.View
                    style={[
                      styles.band,
                      {
                        backgroundColor: palette.refiningBand,
                        // Keep the native translation inside the bottom edge, clear of the label.
                        transform: [
                          {
                            translateX: progress.interpolate({
                              inputRange: [0, 1],
                              outputRange: [0, VOICE_CAPSULE_WIDTH],
                            }),
                          },
                        ],
                      },
                    ]}
                  />
                  <KText numberOfLines={1} style={[styles.capsuleLabel, { color: content }]}>
                    {label.current}
                  </KText>
                </Animated.View>
              ) : null}
              {voice.showMic && !refining ? (
                <Animated.View pointerEvents="none" style={{ opacity: settle }}>
                  <Icon
                    name={voice.micFilled ? 'mic' : 'mic-outline'}
                    color={content}
                    size={VOICE_MIC_ICON}
                  />
                </Animated.View>
              ) : null}
            </>
          )}
        </Animated.View>
      </Animated.View>
    </View>
  );
}

/**
 * The large circle moves with the sound (voice keyboard, same as Typeless Android): Draw the latest vertical bar every 100 milliseconds.
 * The vertical bars undergo a 80 milliseconds linear transition. The middle bar simultaneously drives both the expansion of the entity and the creation of halos. Once the recording ends, it returns to its lowest position, and both elements rejoin their original state at 1.
 */
function useVoiceMotion(
  recording: boolean,
  grown: boolean,
  latest: React.MutableRefObject<readonly number[]>,
): { bars: Animated.Value[]; pulse: Animated.Value; glow: Animated.Value } {
  const bars = useRef(SILENT_BARS.map(() => new Animated.Value(VOICE_BAR_MIN))).current;
  const pulse = useRef(new Animated.Value(1)).current;
  const glow = useRef(new Animated.Value(1)).current;
  const grownRef = useRef(grown);
  grownRef.current = grown;

  useEffect(() => {
    if (!recording) {
      Animated.parallel(
        bars.map((bar) =>
          Animated.timing(bar, {
            toValue: VOICE_BAR_MIN,
            duration: VOICE_BAR_RESET_MS,
            useNativeDriver: true,
          }),
        ),
      ).start();
      pulse.setValue(1);
      glow.setValue(1);
      return undefined;
    }
    const frame = (): void => {
      const values = latest.current;
      Animated.parallel(
        values.map((value, index) =>
          Animated.timing(bars[index]!, {
            toValue: barHeight(value),
            duration: VOICE_BAR_MS,
            easing: Easing.linear,
            useNativeDriver: true,
          }),
        ),
      ).start();
      if (!grownRef.current) return;
      const center = centerValue(values);
      Animated.timing(pulse, {
        toValue: pulseScale(center),
        duration: VOICE_PULSE_MS,
        useNativeDriver: true,
      }).start();
      Animated.timing(glow, {
        toValue: glowScale(center),
        duration: VOICE_GLOW_MS,
        useNativeDriver: true,
      }).start();
    };
    const timer = setInterval(frame, VOICE_LEVEL_FRAME_MS);
    return () => clearInterval(timer);
  }, [recording, bars, pulse, glow, latest]);

  return { bars, pulse, glow };
}

/**
 * A vertical bar: two dots above and below, with a section in the middle. The height is determined by deformation, using native drivers.
 * Under the new keyboard architecture, JS-driven high-level animations will not be displayed frame by frame (verified on real devices). Additionally, overall scaling will flatten the rounded corners.
 */
function Bar({ height, color }: { height: Animated.Value; color: string }): React.JSX.Element {
  const reach = (VOICE_BAR_MAX - VOICE_BAR_MIN) / 2;
  const range = { inputRange: [VOICE_BAR_MIN, VOICE_BAR_MAX], extrapolate: 'clamp' as const };
  return (
    <View style={styles.bar}>
      <Animated.View
        style={[
          styles.barBody,
          {
            backgroundColor: color,
            transform: [
              {
                scaleY: height.interpolate({
                  ...range,
                  outputRange: [0, VOICE_BAR_MAX - VOICE_BAR_MIN],
                }),
              },
            ],
          },
        ]}
      />
      <Animated.View
        style={[
          styles.barCap,
          {
            backgroundColor: color,
            transform: [{ translateY: height.interpolate({ ...range, outputRange: [0, -reach] }) }],
          },
        ]}
      />
      <Animated.View
        style={[
          styles.barCap,
          {
            backgroundColor: color,
            transform: [{ translateY: height.interpolate({ ...range, outputRange: [0, reach] }) }],
          },
        ]}
      />
    </View>
  );
}

function RoundKey({
  background,
  pressedBackground,
  style,
  accessibilityLabel,
  disabled = false,
  children,
  onKeyDown,
  onTap,
  repeat,
}: {
  background: string;
  pressedBackground: string;
  style: { left: number; top: number; width: number };
  accessibilityLabel?: string;
  /** Shown dimmed and ignores touches (no haptic, no tap). */
  disabled?: boolean;
  children: React.ReactNode | ((pressed: boolean) => React.ReactNode);
  onKeyDown(): void;
  onTap(): void;
  /** Long-press to delete multiple items: 350ms per operation, 80ms per deletion. Stop when lifting the finger. */
  repeat?: () => void;
}): React.JSX.Element {
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const repeated = useRef(false);
  const stop = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  const tick = (): void => {
    repeated.current = true;
    repeat?.();
    timer.current = setTimeout(tick, BACKSPACE_REPEAT_MS);
  };
  return (
    <View
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={disabled ? { disabled } : undefined}
      onTouchStart={() => {
        // A dimmed key still takes the touch (nothing falls through to the face) but does nothing.
        if (disabled) return;
        setPressed(true);
        onKeyDown();
        repeated.current = false;
        if (repeat) timer.current = setTimeout(tick, BACKSPACE_REPEAT_DELAY_MS);
      }}
      onTouchEnd={() => {
        stop();
        setPressed(false);
        if (!disabled && !repeated.current) onTap();
      }}
      onTouchCancel={() => {
        stop();
        setPressed(false);
      }}
      style={[
        styles.round,
        style,
        { backgroundColor: pressed ? pressedBackground : background },
        disabled ? styles.disabled : null,
      ]}
    >
      {typeof children === 'function' ? children(pressed) : children}
    </View>
  );
}

/**
 * “Help me write” key: The only entry point for the command mode. Pressing and releasing the key will be handled as normal by the native system.
 * Click, long press, range picker, and candidate confirmation are all judged natively, the same way as the capsule; not here.
 * Movement and lift carry keyboard coordinates so the root can hit the rewrite range picker.
 */
function WriteKey({
  label,
  palette,
  left,
  top,
  fade,
  runActive,
  onPressIn,
  onPressMove,
  onPressOut,
  trace,
  claim,
}: {
  label: string;
  palette: KeyboardPalette;
  left: number;
  top: number;
  fade?: Animated.Value;
  runActive: boolean;
  onPressIn(timestampMs: number): void;
  onPressMove(x: number, y: number): void;
  onPressOut(timestampMs: number, cancelled: boolean, x: number, y: number): void;
  trace?(message: string): void;
  claim(event: GestureResponderEvent): void;
}): React.JSX.Element {
  const [pressed, setPressed] = useState(false);
  const traceRef = useRef(trace);
  traceRef.current = trace;
  useEffect(() => {
    traceRef.current?.('write mount');
    return () => traceRef.current?.('write unmount');
  }, []);
  // Page coordinates are keyboard coordinates (the keyboard root covers the whole surface), as for the capsule.
  const point = (event: GestureResponderEvent): [number, number] => {
    const touch = event.nativeEvent.changedTouches[0] ?? event.nativeEvent;
    return [touch.pageX, touch.pageY];
  };
  // Outer Constant: Only consider position, fade-out, and clickability. Changing these properties will not cause the inner touch view to rehang.
  return (
    <Animated.View
      pointerEvents={runActive ? 'none' : 'box-none'}
      style={[styles.writeSlot, { left, top, opacity: fade ?? 1 }]}
    >
      <View
        accessibilityRole="button"
        accessibilityLabel={label}
        onTouchStart={(event) => {
          claim(event);
          setPressed(true);
          trace?.(`write touch start t=${event.nativeEvent.timestamp}`);
          onPressIn(event.nativeEvent.timestamp);
        }}
        onTouchMove={(event) => onPressMove(...point(event))}
        onTouchEnd={(event) => {
          setPressed(false);
          trace?.(`write touch end t=${event.nativeEvent.timestamp}`);
          onPressOut(event.nativeEvent.timestamp, false, ...point(event));
        }}
        onTouchCancel={(event) => {
          setPressed(false);
          trace?.(`write touch cancel t=${event.nativeEvent.timestamp}`);
          onPressOut(event.nativeEvent.timestamp, true, ...point(event));
        }}
        style={[
          styles.round,
          {
            left: 0,
            top: 0,
            width: VOICE_ROUND_KEY,
            backgroundColor: pressed ? palette.keyPressed : palette.key,
          },
        ]}
      >
        <Icon name="write" color={palette.foreground} size={VOICE_WRITE_ICON} />
      </View>
    </Animated.View>
  );
}

/**
 * Edit layout body (same as Typeless "Speak to edit"): the material between two hairlines, marked like a text
 * selection and cut to the lines that fit, then the title and the stop hint to the right of the small circle.
 * It only shows; the circle keeps all touches.
 */
function EditPanel({
  preview,
  hint,
  layout,
  width,
  palette,
  strings,
}: {
  preview: string;
  hint: string;
  layout: EditLayout;
  width: number;
  palette: KeyboardPalette;
  strings: KeyboardStrings;
}): React.JSX.Element {
  const textLeft = EDIT_TEXT_LEFT;
  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill]}>
      <View
        style={[
          styles.editPreview,
          {
            top: layout.previewTop,
            left: EDIT_INSET,
            width: width - EDIT_INSET * 2,
            height: layout.previewHeight,
            borderColor: palette.divider,
          },
        ]}
      >
        {/* The whole material scrolls between the hairlines (same as Typeless); it starts at the top. */}
        <ScrollView
          accessibilityLabel={strings.speakToEdit}
          showsVerticalScrollIndicator
          contentContainerStyle={styles.editPreviewContent}
        >
          <KText style={[styles.editPreviewText, { color: palette.foreground }]}>
            <KText style={{ backgroundColor: palette.selection }}>{preview}</KText>
          </KText>
        </ScrollView>
      </View>
      <View
        pointerEvents="none"
        style={[
          styles.editCaption,
          {
            left: textLeft,
            width: Math.max(0, width - textLeft - EDIT_INSET),
            top: layout.circleCenterY - EDIT_TITLE_LINE - EDIT_HINT_LINE / 2 + 4,
          },
        ]}
      >
        <KText numberOfLines={1} style={[styles.editTitle, { color: palette.foreground }]}>
          {strings.speakToEdit}
        </KText>
        <KText
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          numberOfLines={1}
          style={[styles.editHint, { color: palette.foreground }]}
        >
          {hint}
        </KText>
      </View>
    </View>
  );
}

/** Hold `@` to extend the punctuation strip above the key and slide left to choose. */
function AtKey({
  palette,
  punctuation,
  spaceLabel,
  width,
  left,
  top,
  onText,
  onKeyDown,
  onHold,
}: VoiceFaceProps & { left: number; top: number; onHold(id: number): void }): React.JSX.Element {
  const [pressed, setPressed] = useState(false);
  const [selected, setSelected] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stripWidth = punctuation.length * PUNCTUATION_ITEM;
  const stripLeft = Math.max(
    2,
    Math.min(left + VOICE_ROUND_KEY - stripWidth, width - 2 - stripWidth),
  );
  const indexAt = (x: number): number =>
    Math.min(
      punctuation.length - 1,
      Math.max(0, Math.floor((left + x - stripLeft) / PUNCTUATION_ITEM)),
    );
  const stop = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <>
      <View
        accessibilityRole="button"
        onTouchStart={(event) => {
          const id = Number(
            event.nativeEvent.changedTouches[0]?.identifier ?? event.nativeEvent.identifier,
          );
          setPressed(true);
          onKeyDown();
          timer.current = setTimeout(() => {
            timer.current = null;
            // The slide now belongs to the punctuation menu, never to the keyboard switcher.
            onHold(id);
            setSelected(punctuation.length - 1);
            onKeyDown();
          }, PUNCTUATION_HOLD_MS);
        }}
        onTouchMove={(event) => {
          if (selected !== null) setSelected(indexAt(event.nativeEvent.locationX));
        }}
        onTouchEnd={() => {
          stop();
          setPressed(false);
          if (selected !== null) {
            onText(punctuation[selected]);
            setSelected(null);
          } else onText('@');
        }}
        onTouchCancel={() => {
          stop();
          setPressed(false);
          setSelected(null);
        }}
        style={[
          styles.round,
          {
            left,
            top,
            width: VOICE_ROUND_KEY,
            backgroundColor: pressed ? palette.keyPressed : palette.key,
          },
        ]}
      >
        <KText style={[styles.atText, { color: palette.foreground }]}>@</KText>
      </View>
      {selected !== null ? (
        <View
          pointerEvents="none"
          style={[
            styles.punctuation,
            {
              left: stripLeft,
              top: top - PUNCTUATION_HEIGHT - PUNCTUATION_GAP,
              width: stripWidth,
              backgroundColor: palette.key,
              shadowColor: palette.floatShadow,
            },
          ]}
        >
          {punctuation.map((symbol, index) => (
            <View
              key={symbol}
              accessibilityLabel={symbol === ' ' ? spaceLabel : symbol}
              style={[
                styles.punctuationItem,
                index === selected ? { backgroundColor: palette.keyPressed } : null,
              ]}
            >
              <KText
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
                style={{ color: palette.foreground, fontSize: symbol === ' ' ? 15 : 20 }}
              >
                {symbol === ' ' ? spaceLabel : symbol}
              </KText>
            </View>
          ))}
        </View>
      ) : null}
    </>
  );
}

/** Keep the arrow centered over its target as the coaching text wraps. */
const COACH_VEIL_FADE_MS = 300;
const COACH_BUBBLE_HEIGHT = 38;
const COACH_BUBBLE_GAP = 3;
const COACH_ARROW = 6;
const COACH_ICON = 16;
const COACH_BUBBLE_INSET = 8;

const styles = StyleSheet.create({
  coach: {
    position: 'absolute',
    left: 0,
    paddingHorizontal: COACH_BUBBLE_INSET,
    alignItems: 'center',
  },
  coachBubble: {
    minHeight: COACH_BUBBLE_HEIGHT,
    maxWidth: '100%',
    paddingHorizontal: 13,
    paddingVertical: 9,
    borderRadius: 13,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 6,
    elevation: 6,
  },
  coachText: { flexShrink: 1, fontSize: 14, lineHeight: 20, textAlign: 'center' },
  coachArrow: {
    width: COACH_ARROW * 2,
    height: COACH_ARROW * 2,
    marginTop: -COACH_ARROW,
    transform: [{ rotate: '45deg' }],
  },
  title: {
    position: 'absolute',
    left: 0,
    height: VOICE_STATUS_HEIGHT,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  statusText: { fontSize: VOICE_STATUS_FONT, lineHeight: VOICE_STATUS_HEIGHT, fontWeight: '500' },
  prompt: {
    position: 'absolute',
    left: 0,
    height: VOICE_STATUS_HEIGHT,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editPreview: {
    position: 'absolute',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  editPreviewContent: {
    paddingHorizontal: EDIT_PREVIEW_PADDING_H,
    paddingVertical: EDIT_PREVIEW_PADDING_V,
  },
  editPreviewText: { fontSize: EDIT_PREVIEW_FONT, lineHeight: EDIT_PREVIEW_LINE },
  editCaption: { position: 'absolute' },
  editTitle: { fontSize: EDIT_TITLE_FONT, lineHeight: EDIT_TITLE_LINE, fontWeight: '600' },
  editHint: { fontSize: EDIT_HINT_FONT, lineHeight: EDIT_HINT_LINE },
  buttonBox: {
    position: 'absolute',
    left: 0,
    height: VOICE_BUTTON_BOX,
    alignItems: 'center',
    justifyContent: 'center',
  },
  glow: {
    position: 'absolute',
    width: VOICE_RECORDING_DIAMETER,
    height: VOICE_RECORDING_DIAMETER,
    borderRadius: VOICE_RECORDING_DIAMETER / 2,
  },
  // The rounded corners are always full rounded corners (same as Typeless, set to 200): The deformation between the capsule and the large circle always results in rounded ends.
  capsule: {
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
    borderRadius: 200,
  },
  capsuleLabel: {
    fontSize: VOICE_CAPSULE_LABEL_FONT,
    fontWeight: '600',
    paddingHorizontal: VOICE_CAPSULE_LABEL_INSET,
  },
  refining: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center' },
  band: {
    position: 'absolute',
    left: -VOICE_CAPSULE_WIDTH,
    bottom: 2,
    height: 5,
    borderRadius: 3,
    width: VOICE_CAPSULE_WIDTH,
  },
  bars: {
    width: VOICE_BAR_MAX,
    height: VOICE_BAR_MAX,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: VOICE_BAR_GAP,
  },
  bar: {
    width: VOICE_BAR_WIDTH,
    height: VOICE_BAR_MAX,
    alignItems: 'center',
    justifyContent: 'center',
  },
  barCap: {
    position: 'absolute',
    width: VOICE_BAR_WIDTH,
    height: VOICE_BAR_WIDTH,
    borderRadius: VOICE_BAR_WIDTH / 2,
  },
  barBody: { position: 'absolute', width: VOICE_BAR_WIDTH, height: 1 },
  mirrored: { transform: [{ scaleX: -1 }] },
  disabled: { opacity: VOICE_EDIT_DISABLED_OPACITY },
  round: {
    position: 'absolute',
    height: VOICE_ROUND_KEY,
    borderRadius: VOICE_ROUND_KEY / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  writeSlot: { position: 'absolute', width: VOICE_ROUND_KEY, height: VOICE_ROUND_KEY },
  returnText: { fontSize: VOICE_RETURN_FONT, lineHeight: VOICE_RETURN_LINE },
  atText: { fontSize: VOICE_AT_FONT, lineHeight: VOICE_AT_LINE },
  punctuation: {
    position: 'absolute',
    height: PUNCTUATION_HEIGHT,
    borderRadius: PUNCTUATION_HEIGHT / 2,
    flexDirection: 'row',
    shadowOpacity: 0.18,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
    elevation: 6,
  },
  punctuationItem: {
    width: PUNCTUATION_ITEM,
    height: PUNCTUATION_HEIGHT,
    borderRadius: KEY_RADIUS * 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
