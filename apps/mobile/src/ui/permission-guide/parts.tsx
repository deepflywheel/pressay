import React, { useMemo, useState } from 'react';
import {
  Animated,
  Image,
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';

import keyboardHand from '../../keyboard/icons/hand.png';
import { Icon, type IconName } from '../Icon';
import { Text } from '../i18n';
import { darkTheme, lightTheme, useTheme, withAlpha, type Theme } from '../theme';
import { stepKeyframes, track } from './clock';

/**
 * Public component of the demonstration animation. The canvas is 312 wide, with the same outer frame and color values as the "SwitchKeyboardArt" diagram.
 * The first visible point inside the phone is y=49 in the scene coordinate system.
 */
export const ART_WIDTH = 312;
export const SCREEN_WIDTH = 246;
/** On the canvas, along the section of the phone that has been cut off (inner screen coordinates). */
export const SCREEN_TOP_CROP = 49;
export const CARD_X = 14;
export const CARD_WIDTH = 218;
export const ROW_HEIGHT = 40;
export const TOGGLE_CENTER_X = CARD_X + CARD_WIDTH - 12 - 17;

export type Animatable = number | Animated.AnimatedInterpolation<number>;
export type GuidePalette = ReturnType<typeof guidePalette>;

export function useGuidePalette(): GuidePalette {
  const theme = useTheme();
  return useMemo(() => guidePalette(theme), [theme]);
}

/**
 * The demonstration image shows a schematic of the system settings interface. All color values are derived from the HeroUI semantic colors (the same set as SwitchKeyboardArt).
 * No additional color values: Screen color set to `background`, grouped cards set to `surface`, text color set to the foreground color and its transparency file;
 * The "on" state of the switch is represented by `success` (green for system switches), and the slider remains white as it is in the system.
 */
function guidePalette(theme: Theme) {
  const dark = theme === darkTheme;
  const fg = theme.foreground;
  return {
    frame: dark ? theme.surfaceTertiary : theme.float,
    screen: theme.background,
    sheet: theme.surface,
    tile: withAlpha(fg, dark ? 0.1 : 0.07),
    pressed: theme.default,
    line: theme.border,
    track: withAlpha(fg, dark ? 0.2 : 0.14),
    knob: lightTheme.surface,
    foreground: fg,
    muted: theme.muted,
    faint: withAlpha(fg, dark ? 0.32 : 0.28),
    dim: withAlpha(theme.floatShadow, dark ? 0.45 : 0.28),
    finger: withAlpha(fg, dark ? 0.25 : 0.1),
    fingerRing: withAlpha(fg, dark ? 0.45 : 0.24),
    pill: withAlpha(fg, dark ? 0.12 : 0.07),
    success: theme.success,
  };
}

/** Mobile frame and canvas scaled by width; child elements positioned absolutely using inner screen coordinates. */
export function GuideFrame({
  height,
  label,
  children,
}: {
  height: number;
  label: string;
  children: React.ReactNode;
}): React.JSX.Element {
  const palette = useGuidePalette();
  const [scale, setScale] = useState(1);
  const onLayout = (event: LayoutChangeEvent) =>
    setScale(event.nativeEvent.layout.width / ART_WIDTH);
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="image"
      accessible
      onLayout={onLayout}
      style={[frameStyles.frame, { height: height * scale }]}
    >
      <View
        style={[
          frameStyles.canvas,
          { height, transform: [{ translateY: (height * scale - height) / 2 }, { scale }] },
        ]}
      >
        <View
          style={[
            frameStyles.phone,
            { height: height + 47, borderColor: palette.frame, backgroundColor: palette.screen },
          ]}
        >
          {children}
          <View style={[frameStyles.homeIndicator, { backgroundColor: palette.foreground }]} />
        </View>
        <View
          style={[
            frameStyles.fade,
            {
              experimental_backgroundImage: `linear-gradient(to bottom, ${palette.screen}, ${withAlpha(palette.screen, 0)})`,
            },
          ]}
        />
      </View>
    </View>
  );
}

const frameStyles = StyleSheet.create({
  frame: { alignSelf: 'center', width: '100%', maxWidth: ART_WIDTH, overflow: 'hidden' },
  canvas: {
    position: 'absolute',
    left: '50%',
    top: 0,
    width: ART_WIDTH,
    marginLeft: -ART_WIDTH / 2,
  },
  phone: {
    position: 'absolute',
    left: 24,
    top: -SCREEN_TOP_CROP - 9,
    width: SCREEN_WIDTH + 18,
    borderWidth: 9,
    borderRadius: 45,
    overflow: 'hidden',
  },
  homeIndicator: {
    position: 'absolute',
    width: 86,
    bottom: 8,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    opacity: 0.64,
  },
  fade: { position: 'absolute', left: 0, right: 0, top: 0, height: 16 },
});

/** Both panning and fade-in/fade-out effects apply to it. */
export function Scene({
  x = 0,
  opacity = 1,
  children,
}: {
  x?: Animatable;
  opacity?: Animatable;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <Animated.View style={[partStyles.scene, { opacity, transform: [{ translateX: x }] }]}>
      {children}
    </Animated.View>
  );
}

/** Navigation bar: iOS titles are centered with a "‹", Android titles are left-aligned with a "←". */
export function NavBar({
  platform,
  title,
  localize = true,
}: {
  platform: 'ios' | 'android';
  title: string;
  localize?: boolean;
}): React.JSX.Element {
  const palette = useGuidePalette();
  const ios = platform === 'ios';
  return (
    <>
      <Icon color={palette.muted} name="chevron-left" size={14} style={partStyles.back} />
      <Text
        allowFontScaling={false}
        localize={localize}
        numberOfLines={1}
        style={[
          ios ? partStyles.navTitleIos : partStyles.navTitleAndroid,
          { color: palette.foreground },
        ]}
      >
        {title}
      </Text>
    </>
  );
}

/** Grouped cards; `rows` determines the height, and the rows are placed by the caller using `Row`. */
export function Card({
  top,
  rows,
  children,
}: {
  top: number;
  rows: number;
  children: React.ReactNode;
}): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <View
      style={[
        partStyles.card,
        { top, height: rows * ROW_HEIGHT + 8, backgroundColor: palette.sheet },
      ]}
    >
      {children}
    </View>
  );
}

/** A line in the card: Optional icons or header components, title and subtitle, footer components; `pressed` is the transparency of the background color when pressed. */
export function Row({
  index,
  icon,
  leading,
  label,
  sublabel,
  strong = false,
  localize = true,
  trailing,
  pressed,
  last = false,
}: {
  index: number;
  icon?: IconName;
  leading?: React.ReactNode;
  label: string;
  sublabel?: string;
  strong?: boolean;
  localize?: boolean;
  trailing?: React.ReactNode;
  pressed?: Animatable;
  last?: boolean;
}): React.JSX.Element {
  const palette = useGuidePalette();
  const top = 4 + index * ROW_HEIGHT;
  const labelLeft = icon || leading ? 44 : 12;
  return (
    <>
      {pressed === undefined ? null : (
        <Animated.View
          style={[partStyles.pressed, { top, opacity: pressed, backgroundColor: palette.pressed }]}
        />
      )}
      <View style={[partStyles.row, { top }]}>
        {icon ? (
          <View style={[partStyles.tile, { backgroundColor: palette.tile }]}>
            <Icon color={palette.muted} name={icon} size={13} />
          </View>
        ) : null}
        {leading}
        <Text
          allowFontScaling={false}
          localize={localize}
          numberOfLines={1}
          style={[
            partStyles.rowLabel,
            {
              left: labelLeft,
              top: sublabel ? 5 : 11,
              right: trailing ? 56 : 12,
              color: palette.foreground,
            },
            strong && partStyles.strong,
          ]}
        >
          {label}
        </Text>
        {sublabel ? (
          <Text
            allowFontScaling={false}
            numberOfLines={1}
            style={[partStyles.rowSublabel, { left: labelLeft, color: palette.muted }]}
          >
            {sublabel}
          </Text>
        ) : null}
        {trailing}
      </View>
      {last ? null : (
        <View
          style={[
            partStyles.separator,
            { top: top + ROW_HEIGHT, left: labelLeft, backgroundColor: palette.line },
          ]}
        />
      )}
    </>
  );
}

/** Group title above the card. */
export function SectionHeader({ top, label }: { top: number; label: string }): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <Text
      allowFontScaling={false}
      numberOfLines={1}
      style={[partStyles.sectionHeader, { top, color: palette.muted }]}
    >
      {label}
    </Text>
  );
}

export function Chevron(): React.JSX.Element {
  const palette = useGuidePalette();
  return <Icon color={palette.faint} name="chevron-right" size={12} style={partStyles.chevron} />;
}

/** Switch: `on` is the transparency of the green track, `knobX` is the slider displacement (0 off, 14 on). */
export function Toggle({ on, knobX }: { on: Animatable; knobX: Animatable }): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <View style={[partStyles.toggle, { backgroundColor: palette.track }]}>
      <Animated.View
        style={[partStyles.toggleTrack, { backgroundColor: palette.success, opacity: on }]}
      />
      <Animated.View
        style={[
          partStyles.knob,
          { backgroundColor: palette.knob, transform: [{ translateX: knobX }] },
        ]}
      />
    </View>
  );
}

/** Radio button: `selected` is the transparency of the selected option; placed at the beginning of the line, with line numbers starting from 44. */
export function Radio({ selected }: { selected: Animatable }): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <View style={[partStyles.radio, { borderColor: palette.faint }]}>
      <Animated.View
        style={[partStyles.radioOn, { backgroundColor: palette.foreground, opacity: selected }]}
      >
        <View style={[partStyles.radioDot, { backgroundColor: palette.sheet }]} />
      </Animated.View>
    </View>
  );
}

/** Dark layer overlay on one screen, used when a system pop-up appears. */
export function Dim({ opacity }: { opacity: Animatable }): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <Animated.View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, { backgroundColor: palette.dim, opacity }]}
    />
  );
}

/** Shell of system pop-up; content is arranged by the caller according to the platform. */
export function Dialog({
  left,
  top,
  width,
  height,
  opacity,
  scale,
  children,
}: {
  left: number;
  top: number;
  width: number;
  height: number;
  opacity: Animatable;
  scale: Animatable;
  children: React.ReactNode;
}): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <Animated.View
      style={[
        partStyles.dialog,
        {
          left,
          top,
          width,
          height,
          backgroundColor: palette.sheet,
          opacity,
          transform: [{ scale }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** Click instruction: The position is the inner screen coordinates of the center of the circle. */
export function Finger({
  x,
  y,
  opacity,
  scale,
}: {
  x: Animatable;
  y: Animatable;
  opacity: Animatable;
  scale: Animatable;
}): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        partStyles.finger,
        {
          backgroundColor: palette.finger,
          borderColor: palette.fingerRing,
          opacity,
          transform: [{ translateX: x }, { translateY: y }, { scale }],
        },
      ]}
    >
      <View style={[partStyles.tap, { backgroundColor: palette.fingerRing }]} />
      <Image
        source={keyboardHand}
        style={[partStyles.hand, { tintColor: palette.foreground, shadowColor: palette.sheet }]}
      />
    </Animated.View>
  );
}

export interface GuideStep {
  label: string;
  /** The interval highlighted on the timeline in milliseconds. */
  from: number;
  to: number;
  /** Demonstrate the moment of returning to the first screen at the end of the loop: only the first step is highlighted from this moment onwards until the end of the loop. */
  resumeAt?: number;
}

/** Step number, highlight the current step synchronously with the animation; all steps are highlighted when the animation effect is reduced. */
export function GuideSteps({
  steps,
  time,
  still,
  cycleMs,
}: {
  steps: readonly GuideStep[];
  time: Animated.Value;
  still: boolean;
  cycleMs: number;
}): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <View style={partStyles.steps}>
      {steps.map((step, index) => (
        <Animated.View
          key={step.label}
          style={[
            partStyles.step,
            {
              opacity: still
                ? 1
                : track(
                    time,
                    stepKeyframes(step.from, step.to, cycleMs, 0.58, step.resumeAt),
                    false,
                  ),
            },
          ]}
        >
          <View style={[partStyles.stepIndex, { backgroundColor: palette.foreground }]}>
            <Text localize={false} style={[partStyles.stepIndexText, { color: palette.sheet }]}>
              {String(index + 1)}
            </Text>
          </View>
          <Text style={[partStyles.stepText, { color: palette.foreground }]}>{step.label}</Text>
        </Animated.View>
      ))}
    </View>
  );
}

export function guideColumn(style?: StyleProp<ViewStyle>): StyleProp<ViewStyle> {
  return [partStyles.column, style];
}

const partStyles = StyleSheet.create({
  column: { flexGrow: 1, justifyContent: 'center', gap: 33 },
  scene: { position: 'absolute', left: 0, top: 0, width: SCREEN_WIDTH, bottom: 0 },
  back: { position: 'absolute', left: 12, top: 60 },
  navTitleIos: {
    position: 'absolute',
    left: 40,
    right: 40,
    top: 58,
    textAlign: 'center',
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  navTitleAndroid: {
    position: 'absolute',
    left: 34,
    right: 16,
    top: 57,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  sectionHeader: {
    position: 'absolute',
    left: 26,
    right: 26,
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: '500',
    letterSpacing: 0.2,
  },
  card: {
    position: 'absolute',
    left: CARD_X,
    width: CARD_WIDTH,
    borderRadius: 14,
    overflow: 'hidden',
  },
  pressed: { position: 'absolute', left: 0, right: 0, height: ROW_HEIGHT },
  row: { position: 'absolute', left: 0, width: CARD_WIDTH, height: ROW_HEIGHT },
  tile: {
    position: 'absolute',
    left: 12,
    top: 9,
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowLabel: { position: 'absolute', fontSize: 13, lineHeight: 18 },
  rowSublabel: { position: 'absolute', right: 56, top: 22, fontSize: 9.5, lineHeight: 12 },
  strong: { fontWeight: '600' },
  separator: { position: 'absolute', right: 0, height: StyleSheet.hairlineWidth },
  chevron: { position: 'absolute', right: 12, top: 14 },
  toggle: {
    position: 'absolute',
    right: 12,
    top: 10,
    width: 34,
    height: 20,
    borderRadius: 10,
    overflow: 'hidden',
  },
  toggleTrack: { ...StyleSheet.absoluteFill, borderRadius: 10 },
  knob: { position: 'absolute', left: 2, top: 2, width: 16, height: 16, borderRadius: 8 },
  radio: {
    position: 'absolute',
    left: 13,
    top: 11,
    width: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 2,
  },
  radioOn: {
    position: 'absolute',
    left: -2,
    top: -2,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioDot: { width: 7, height: 7, borderRadius: 4 },
  dialog: { position: 'absolute', borderRadius: 16, overflow: 'hidden' },
  finger: {
    position: 'absolute',
    left: -16,
    top: -16,
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tap: { width: 22, height: 22, borderRadius: 11 },
  hand: {
    position: 'absolute',
    width: 52,
    height: 52,
    top: 1,
    left: -9,
    transformOrigin: [25, 15, 0],
    transform: [{ rotate: '-20deg' }],
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 1,
  },
  steps: { gap: 15, minHeight: 60 },
  step: { flexDirection: 'row', alignItems: 'center', gap: 11 },
  stepIndex: {
    minWidth: 25,
    minHeight: 25,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepIndexText: { fontSize: 13, fontWeight: '600' },
  stepText: { flex: 1, fontSize: 15, lineHeight: 23, fontWeight: '500' },
});
