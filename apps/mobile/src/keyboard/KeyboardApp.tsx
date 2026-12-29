import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  nativeIme,
  nativeKeyboardHost,
  subscribeKeyboard,
  type Ime,
  type KeyboardHost,
} from './bridge';
import { Composer } from './composer';
import {
  FACE_TOP,
  GLOBE_GAP,
  HEADER_BOTTOM_PADDING,
  HEADER_BUTTON,
  HEADER_HEIGHT,
  HEADER_PADDING_HORIZONTAL,
  HEADER_TOP,
  VOICE_ABORT_ICON,
  VOICE_ABORT_INSET,
  VOICE_ABORT_SIZE,
  WORDMARK_WIDTH,
} from './geometry';
import { rewriteBlockAt, translatePillAt, translatePills } from './geometry';
import { adjacentKeyboard } from './gestures';
import { Header } from './Header';
import { Icon } from './Icon';
import type { KeyLayer, PlacedKey } from './layouts';
import {
  IME_NOT_READY,
  REWRITE_SCOPES,
  parseKeyboardModel,
  type ImeSnapshot,
  type KeyboardModel,
} from './model';
import { CandidatePanel, NoticeBanner } from './Overlays';
import {
  afterCharacter,
  caseFor,
  keyboardLocale,
  shiftFrom,
  tapShift,
  type ShiftMachine,
} from './shift';
import { keyboardStrings } from './strings.localized';
import { wantsSwitchTutorial } from './switch-tutorial';
import { SwitchTutorial } from './SwitchTutorial';
import { keyboardPalette } from './theme';
import { RewritePicker } from './RewritePicker';
import { TranslatePicker } from './TranslatePicker';
import { translationPillLabel } from './translation-language-name';
import { TypingFace } from './TypingFace';
import { VoiceFace } from './VoiceFace';
import { SILENT_BARS, VOICE_LEVEL_BLOCK_MS, nextBars } from './voice-level';

/** Voice surface `@` long-press punctuation: Encode full-width or half-width characters according to the interface language. */
function voicePunctuation(locale: KeyboardModel['locale']): readonly string[] {
  return locale === 'en-US' ? [',', '.', '?', '!', ' '] : ['，', '。', '？', '！', ' '];
}

/**
 * The position of the Earth key in the top bar is calculated directly from geometry: 8 spaces after the word mark, vertically centered in the top bar content area.
 * Native: Place a transparent control at the same position to display the system input method list; no need for view, just set it in the first frame.
 */
function globeFrame(): [number, number, number, number] {
  const top = HEADER_TOP + (HEADER_HEIGHT - HEADER_BOTTOM_PADDING - HEADER_BUTTON) / 2;
  return [
    HEADER_PADDING_HORIZONTAL + WORDMARK_WIDTH + GLOBE_GAP,
    top,
    HEADER_BUTTON,
    HEADER_BUTTON,
  ];
}

export interface KeyboardAppProps {
  /** The initial model (JSON) provided at the assembly surface: The first frame is complete, without having to create a shell first and then add additional elements. */
  readonly initialModel?: string;
  /** Test injection; default to native module. */
  readonly host?: KeyboardHost;
  readonly ime?: Ime;
  readonly subscribe?: typeof subscribeKeyboard;
}

/**
 * Shared keyboard for iOS, Android and HarmonyOS. Native hosts publish models and execute actions.
 * This component handles key behavior, character routing, Shift and layers.
 */
export function KeyboardApp({
  initialModel,
  host: injectedHost,
  ime: injectedIme,
  subscribe = subscribeKeyboard,
}: KeyboardAppProps): React.JSX.Element {
  const host = useMemo(() => injectedHost ?? nativeKeyboardHost(), [injectedHost]);
  const [model, setModel] = useState<KeyboardModel>(() => parseKeyboardModel(initialModel ?? '{}'));
  const [snapshot, setSnapshot] = useState<ImeSnapshot>(IME_NOT_READY);
  // Vertical bars update with each volume block (voice keyboard, same as Typeless block update); the interface only takes the latest value per frame, without using React state.
  const bars = useRef<readonly number[]>(SILENT_BARS);
  const lastLevelAt = useRef(0);
  const onLevel = useCallback((level: number) => {
    const now = Date.now();
    const elapsed = lastLevelAt.current > 0 ? now - lastLevelAt.current : VOICE_LEVEL_BLOCK_MS;
    lastLevelAt.current = now;
    bars.current = nextBars(bars.current, level, elapsed);
  }, []);
  const composer = useMemo(
    () => new Composer(injectedIme ?? nativeIme(), host, setSnapshot),
    [host, injectedIme],
  );
  const [layer, setLayer] = useState<KeyLayer>('alpha');
  const [shift, setShift] = useState<ShiftMachine>(() => shiftFrom(model.autoShift));
  const [panelOpen, setPanelOpen] = useState(false);
  const window = useWindowDimensions();
  const [measured, setMeasured] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    const unsubscribe = subscribe(setModel, onLevel, () => void composer.commitPending());
    host.ready();
    return unsubscribe;
  }, [host, composer, onLevel, subscribe]);

  // Host session changed: The old group characters are no longer in the current host, only the buffer is retained.
  useEffect(() => {
    void composer.abandon();
    setPanelOpen(false);
  }, [composer, model.hostGeneration]);

  // The starting case is reset based on native determination when the host session or keyboard changes; the letter layer is reset only after switching the keyboard.
  useEffect(() => {
    setShift(shiftFrom(model.autoShift));
  }, [model.hostGeneration, model.typing.id, model.autoShift]);
  // A number or phone field opens on digits, and leaving one goes back to letters; otherwise moving between
  // fields keeps the layer as it was.
  const numericFieldRef = useRef(model.numericField);
  useEffect(() => {
    setLayer(numericFieldRef.current ? 'numeric' : 'alpha');
  }, [model.typing.id]);
  useEffect(() => {
    const was = numericFieldRef.current;
    numericFieldRef.current = model.numericField;
    if (model.numericField) setLayer('numeric');
    else if (was) setLayer('alpha');
  }, [model.hostGeneration, model.numericField]);

  const schema = model.face === 'typing' ? model.typing.schema : null;
  useEffect(() => {
    void composer.useSchema(schema);
  }, [composer, schema]);

  const composing = model.face === 'typing' && !model.voice.runActive && snapshot.input.length > 0;
  useEffect(() => {
    if (!composing) setPanelOpen(false);
  }, [composing]);

  // Hold-and-swipe pickers: The state is provided by the native system, and the geometry is determined based on where the finger lands here.
  // The capsule picks a translation target; the held "Write for me" key picks a rewrite range.
  const rewriteChoosing =
    model.face === 'voice' && model.voice.state === 'choosing' && model.voice.picker === 'rewrite';
  const setup =
    model.face === 'voice' &&
    model.voice.state === 'hinting' &&
    !model.secureInput &&
    !model.translationLanguages.length;
  const choosing =
    setup ||
    rewriteChoosing ||
    (model.face === 'voice' &&
      model.voice.state === 'choosing' &&
      model.translationLanguages.length > 0);
  const [translateIndex, setTranslateIndex] = useState(-1);
  useEffect(() => {
    if (!choosing) setTranslateIndex(-1);
  }, [choosing]);

  // Each recording starts from silence: The volume from the last recording must not be carried over to the first frame of the next recording.
  useEffect(() => {
    if (model.voice.waving) return;
    bars.current = SILENT_BARS;
    lastLevelAt.current = 0;
  }, [model.voice.waving]);

  const latest = useRef(model);
  latest.current = model;

  // Guided Teaching: Stop speaking at the beginning, and do not appear again during the keyboard display; press the marker to retry when the keyboard reappears.
  const [coachDismissed, setCoachDismissed] = useState(false);
  useEffect(() => {
    setCoachDismissed(false);
  }, [model.hostGeneration]);
  useEffect(() => {
    if (model.coach && model.voice.runActive) {
      host.log(`keypath rn coach dismissed coach=${model.coach}`);
      setCoachDismissed(true);
    }
  }, [host, model.coach, model.voice.runActive]);
  const coach = model.face === 'voice' && !coachDismissed ? model.coach : null;
  // The native scheduler owns notice lifetime. Keep current choices reachable while selecting.
  const notice = choosing || composing ? null : model.notice;
  const noticeId = model.notice?.id;
  const noticeVisible = notice !== null;
  useEffect(() => {
    if (noticeId !== undefined) host.noticeVisibility(noticeId, noticeVisible);
  }, [host, noticeId, noticeVisible]);
  const expanded = panelOpen && composing;
  const showHeader = !notice && !choosing && !expanded;
  const showGlobe =
    showHeader && !coach && model.needsGlobe && !model.voice.runActive && !composing;
  useEffect(() => {
    if (showGlobe) host.setGlobeFrame(...globeFrame());
    else host.setGlobeFrame(0, 0, 0, 0);
  }, [host, showGlobe]);
  const coachRef = useRef(coach);
  coachRef.current = coach;
  // Teaching of software development only teaches holding down: don't click lightly, keep holding down. If the teaching is changed or removed, it will reset.
  const [coachTapped, setCoachTapped] = useState(false);
  useEffect(() => {
    setCoachTapped(false);
  }, [coach]);

  // Switch teaching: Whether to proceed or not is determined by the native system; once "known," it should be temporarily dismissed, and then the native system should be marked as having been reviewed.
  const [tutorialDone, setTutorialDone] = useState(false);
  const tutorial = !tutorialDone && wantsSwitchTutorial(model);
  const tutorialRef = useRef(tutorial);
  tutorialRef.current = tutorial;

  // Only a direct candidate tap requests feedback. Space already did so on key-down.
  const selectCandidate = useCallback(
    (index: number) => {
      host.haptic();
      setPanelOpen(false);
      void composer.select(index);
    },
    [composer, host],
  );

  const selectKeyboard = useCallback(
    (id: string, source: 'button' | 'swipe' = 'button') => {
      const current = latest.current;
      if (current.voice.runActive || id === current.selectedId) return;
      // A swipe can start on a key that already requested feedback on touch-down.
      if (source === 'button') host.haptic();
      // Submit the group character buffer before switching.
      void composer.commitPending().then(() => host.selectKeyboard(id));
    },
    [composer, host],
  );

  const swipe = useCallback(
    (direction: -1 | 1) => {
      const current = latest.current;
      const next = adjacentKeyboard(current.keyboards, current.selectedId, direction);
      if (next) selectKeyboard(next.id, 'swipe');
    },
    [selectKeyboard],
  );

  const canSwipe = useCallback(() => {
    const current = latest.current;
    return (
      !current.voice.runActive &&
      !current.secureInput &&
      current.keyboards.length > 1 &&
      !coachRef.current &&
      !tutorialRef.current
    );
  }, []);

  const shiftRef = useRef(shift);
  shiftRef.current = shift;

  const tap = useCallback(
    (key: PlacedKey) => {
      const { spec } = key;
      switch (spec.kind) {
        case 'character': {
          const value = spec.value ?? '';
          if (layer === 'alpha') {
            void composer.letter(
              caseFor(value, shiftRef.current.state, keyboardLocale(model.typing.id)),
            );
            setShift(afterCharacter);
          } else void composer.text(value);
          return;
        }
        case 'backspace':
          void composer.backspace();
          return;
        case 'space':
          void composer.space();
          return;
        case 'return':
          void composer.enter();
          return;
        case 'shift':
          setShift((current) => tapShift(current, Date.now()));
          return;
        case 'switchView':
          if (spec.target) {
            const target = spec.target;
            void composer.commitPending().then(() => setLayer(target));
          }
          return;
        default:
          return;
      }
    },
    [composer, layer, model.typing.id],
  );

  const palette = keyboardPalette(model.appearance, model.platform);
  const strings = keyboardStrings(model.locale);
  const faceEnter = useFaceEnter(
    model.keyboards,
    model.selectedId,
    measured?.width ?? window.width,
  );
  const width = measured?.width ?? window.width;
  const height = measured?.height ?? model.height;

  const choosingRef = useRef(choosing);
  choosingRef.current = choosing;
  const rewriteChoosingRef = useRef(rewriteChoosing);
  rewriteChoosingRef.current = rewriteChoosing;
  const widthRef = useRef(width);
  widthRef.current = width;
  const heightRef = useRef(height);
  heightRef.current = height;
  const pillAt = useCallback((x: number, y: number): number => {
    if (!choosingRef.current) return -1;
    if (rewriteChoosingRef.current)
      return rewriteBlockAt(widthRef.current, heightRef.current, x, y);
    return translatePillAt(
      translatePills(widthRef.current, latest.current.translationLanguages.length || 1),
      x,
      y,
    );
  }, []);
  const pickerMove = useCallback(
    (x: number, y: number) => setTranslateIndex(pillAt(x, y)),
    [pillAt],
  );
  const commandPressOut = useCallback(
    (timestamp: number, cancelled: boolean, x: number, y: number) => {
      // Confirm the rewrite upon releasing on a range; the rest (cancel zone, system cancellation, not choosing) are normal releases, adjudicated natively.
      const scope =
        cancelled || !rewriteChoosingRef.current ? undefined : REWRITE_SCOPES[pillAt(x, y)];
      if (scope) host.commandRange(timestamp, scope);
      else host.commandPressOut(timestamp, cancelled);
    },
    [host, pillAt],
  );
  const voicePressOut = useCallback(
    (timestamp: number, cancelled: boolean, x: number, y: number) => {
      const index = cancelled ? -1 : pillAt(x, y);
      if (index === 0 && latest.current.voice.state === 'hinting') {
        // End the unconfirmed press before leaving the keyboard. Returning never starts a run.
        host.voicePressOut(timestamp, true);
        host.openTranslationSettings();
        return;
      }
      const language = latest.current.translationLanguages[index];
      if (
        !cancelled &&
        coachRef.current === 'translation' &&
        !choosingRef.current &&
        !latest.current.voice.runActive
      ) {
        // In teaching translation, tapping to cancel raises the hand, pre-recorded silence ends, no run, just replace the bubbles with corrections.
        host.voicePressOut(timestamp, true);
        setCoachTapped(true);
        return;
      }
      // Confirm translation upon releasing on a certain language; the rest (canceling zones, system cancellation, non-selected states) are normal releases, determined by native adjudication.
      if (language) host.voiceTranslate(timestamp, language);
      else host.voicePressOut(timestamp, cancelled);
    },
    [host, pillAt],
  );
  const faceHeight = Math.max(0, height - FACE_TOP);

  return (
    <View
      style={[styles.root, { backgroundColor: palette.background }]}
      onLayout={(event) => {
        const { width: w, height: h } = event.nativeEvent.layout;
        if (w > 0 && h > 0) setMeasured({ width: w, height: h });
      }}
    >
      {showHeader ? (
        <Header
          model={model}
          snapshot={snapshot}
          composing={composing}
          width={width}
          palette={palette}
          strings={strings}
          onSelectKeyboard={selectKeyboard}
          onAddKeyboard={() => host.openKeyboardSettings()}
          onCandidate={selectCandidate}
          onTogglePanel={() => setPanelOpen(true)}
        />
      ) : null}
      {/* During teaching, both the top bar and the text labels should not distract from the initial oral narration. */}
      {coach && !notice ? (
        <View
          style={[styles.headerVeil, { width, height: FACE_TOP, backgroundColor: palette.veil }]}
        />
      ) : null}
      <Animated.View
        accessibilityElementsHidden={expanded || choosing || tutorial}
        importantForAccessibility={
          expanded || choosing || tutorial ? 'no-hide-descendants' : 'auto'
        }
        pointerEvents={expanded || tutorial ? 'none' : 'auto'}
        style={[
          styles.face,
          {
            top: FACE_TOP,
            width,
            height: faceHeight,
            opacity: faceEnter.opacity,
            transform: [{ translateX: faceEnter.x }],
          },
        ]}
      >
        {model.face === 'voice' ? (
          <VoiceFace
            voice={model.voice}
            bars={bars}
            returnLabel={strings.returnKey[model.returnKey]}
            spaceLabel={strings.space}
            punctuation={voicePunctuation(model.locale)}
            width={width}
            height={faceHeight}
            palette={palette}
            strings={strings}
            coach={notice ? null : coach}
            coachTapped={coachTapped}
            canSwipe={canSwipe}
            onPressIn={(timestamp) => host.voicePressIn(timestamp)}
            onPressMove={pickerMove}
            onPressOut={voicePressOut}
            onCommandPressIn={(timestamp) => host.commandPressIn(timestamp)}
            onCommandPressMove={pickerMove}
            onCommandPressOut={commandPressOut}
            trace={(message) => host.log(`keypath rn ${message}`)}
            edit={model.voiceEdit}
            onUndo={() => host.undoDictation()}
            onRedo={() => host.redoDictation()}
            onReturn={() => void composer.enter()}
            onBackspace={() => void composer.backspace()}
            onText={(text) => void composer.text(text)}
            onKeyDown={() => host.haptic()}
            onSwipe={swipe}
          />
        ) : (
          <TypingFace
            keyboard={model.typing}
            layer={layer}
            shift={shift.state}
            returnKey={model.returnKey}
            width={width}
            height={faceHeight}
            palette={palette}
            strings={strings}
            resetToken={`${model.hostGeneration}:${model.typing.id}`}
            canSwipe={canSwipe}
            onPress={() => host.haptic()}
            onTap={tap}
            onBackspaceRepeat={() => void composer.backspace()}
            onVariant={(value) => {
              // What is displayed on the screen depends on what is pressed with the Shift key: Pressing the Shift key long-term produces a capital variant (the same as the capital/lowercase perception when pressing without Typeless).
              void composer.text(
                layer === 'alpha'
                  ? caseFor(value, shiftRef.current.state, keyboardLocale(model.typing.id))
                  : value,
              );
              setShift(afterCharacter);
            }}
            onSwipe={swipe}
          />
        )}
      </Animated.View>
      {tutorial ? (
        <SwitchTutorial
          top={FACE_TOP}
          width={width}
          height={faceHeight}
          palette={palette}
          strings={strings}
          onDone={() => {
            setTutorialDone(true);
            host.markSwitchTutorialSeen();
          }}
          onSwipe={(direction) => {
            // User slid along the indication: really cut through, learned and no longer covered. If that direction leads to the end, don't move.
            const current = latest.current;
            if (!adjacentKeyboard(current.keyboards, current.selectedId, direction)) return;
            setTutorialDone(true);
            host.markSwitchTutorialSeen();
            swipe(direction);
          }}
        />
      ) : null}
      {expanded ? (
        <CandidatePanel
          snapshot={snapshot}
          palette={palette}
          strings={strings}
          width={width}
          height={height}
          onCandidate={selectCandidate}
          onPage={(backward) => void composer.page(backward)}
          onBackspace={() => {
            host.haptic();
            void composer.backspace();
          }}
          onClose={() => setPanelOpen(false)}
        />
      ) : null}
      {rewriteChoosing ? (
        <RewritePicker
          labels={[strings.rewriteAll, strings.rewriteParagraph]}
          title={
            REWRITE_SCOPES[translateIndex] === 'all'
              ? strings.releaseToRewriteAll
              : REWRITE_SCOPES[translateIndex] === 'paragraph'
                ? strings.releaseToRewriteParagraph
                : strings.swipeToRewrite
          }
          selected={translateIndex}
          width={width}
          height={height}
          palette={palette}
          strings={strings}
        />
      ) : choosing ? (
        <TranslatePicker
          labels={
            setup
              ? [strings.addTarget]
              : model.translationLanguages.map((code) =>
                  translationPillLabel(code, model.translationLanguages.length),
                )
          }
          title={setup ? strings.translationSetup : strings.swipeToTranslate}
          selected={translateIndex}
          width={width}
          height={height}
          palette={palette}
          strings={strings}
        />
      ) : null}
      {model.voice.runActive ? (
        // Run: Intermediate explicit termination: The circular × at the upper right corner of the keyboard, located next to Typeless.
        <Pressable
          onPress={() => host.abortRun()}
          accessibilityRole="button"
          accessibilityLabel={strings.abort}
          style={({ pressed }) => [
            styles.abort,
            { backgroundColor: pressed ? palette.keyPressed : palette.key },
          ]}
        >
          <Icon name="close" color={palette.foreground} size={VOICE_ABORT_ICON} />
        </Pressable>
      ) : null}
      {notice ? (
        <NoticeBanner
          notice={notice}
          runActive={model.voice.runActive}
          width={width}
          palette={palette}
          onAction={(id) => host.noticeAction(id)}
          onDismiss={(id) => host.dismissVersionNotice?.(id)}
        />
      ) : null}
    </View>
  );
}

/** Transition offset: The initial offset of the new panel sliding in from the side, expressed as a percentage of the keyboard width, and the duration in milliseconds. */
const FACE_ENTER_OFFSET = 0.35;
const FACE_ENTER_MS = 240;

/**
 * Transition for switching keyboards: The new face slides in from the side where it was in the list and fades in.
 * Only deformation and transparency, using native drivers; no movement when dynamic effects appear and fade.
 */
function useFaceEnter(
  keyboards: readonly { id: string }[],
  selectedId: string,
  width: number,
): { x: Animated.Value; opacity: Animated.Value } {
  const x = useRef(new Animated.Value(0)).current;
  const opacity = useRef(new Animated.Value(1)).current;
  const previous = useRef(selectedId);
  const reduce = useRef(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(
      (value) => {
        reduce.current = value;
      },
      () => undefined,
    );
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      reduce.current = value;
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    const from = keyboards.findIndex((entry) => entry.id === previous.current);
    const to = keyboards.findIndex((entry) => entry.id === selectedId);
    previous.current = selectedId;
    if (from < 0 || to < 0 || from === to || reduce.current) return undefined;
    x.setValue((to > from ? 1 : -1) * width * FACE_ENTER_OFFSET);
    opacity.setValue(0);
    const motion = Animated.parallel([
      Animated.timing(x, {
        toValue: 0,
        duration: FACE_ENTER_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(opacity, {
        toValue: 1,
        duration: FACE_ENTER_MS * 0.6,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    ]);
    motion.start();
    return () => {
      motion.stop();
      x.setValue(0);
      opacity.setValue(1);
    };
    // Occurs only when the selected item changes; each reference in the list is new and not dependent on others.
  }, [selectedId]);
  return { x, opacity };
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden' },
  face: { position: 'absolute', left: 0 },
  headerVeil: { position: 'absolute', left: 0, top: 0 },
  abort: {
    position: 'absolute',
    top: VOICE_ABORT_INSET,
    right: VOICE_ABORT_INSET,
    width: VOICE_ABORT_SIZE,
    height: VOICE_ABORT_SIZE,
    borderRadius: VOICE_ABORT_SIZE / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
