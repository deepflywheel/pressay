import React from 'react';
import { Animated, StyleSheet, View } from 'react-native';

import { Text, translate, useLocale } from '../i18n';
import { pressKeyframes, track, useGuideClock, type Keyframes } from './clock';
import {
  Card,
  Chevron,
  Dialog,
  Dim,
  Finger,
  GuideFrame,
  GuideSteps,
  NavBar,
  Row,
  Scene,
  SCREEN_WIDTH,
  SectionHeader,
  Toggle,
  TOGGLE_CENTER_X,
  guideColumn,
  useGuidePalette,
  type Animatable,
  type GuideStep,
} from './parts';

/**
 * iOS Permission Page Demonstration: Starting from "Settings → Pressay" (the page is opened by clicking the button on the page), the system text is displayed in the interface language as per iOS.
 * Three demonstrations occupy two screens—Pressay's settings page and the "Keyboard" page below it—along with the iOS system confirmation box.
 */
const ART_HEIGHT = 230;
const SETTINGS_CARD_Y = 108;
const KEYBOARDS_CARD_Y = 96;
const ALERT = { width: 190, height: 96, top: 118 };
const ALERT_LEFT = (SCREEN_WIDTH - ALERT.width) / 2;

const AT = {
  start: { x: 180, y: 280 },
  microphoneToggle: { x: TOGGLE_CENTER_X, y: SETTINGS_CARD_Y + 24 },
  keyboardsRow: { x: 140, y: SETTINGS_CARD_Y + 64 },
  pressayToggle: { x: TOGGLE_CENTER_X, y: KEYBOARDS_CARD_Y + 24 },
  fullAccessToggle: { x: TOGGLE_CENTER_X, y: KEYBOARDS_CARD_Y + 64 },
  alertAllow: { x: ALERT_LEFT + ALERT.width * 0.75, y: ALERT.top + 78 },
};

/** Switch from off to on: the same duration for track transparency and slider displacement. */
function switchOn(from: number, to: number, resetAt?: number): { on: Keyframes; knob: Keyframes } {
  const on: Array<readonly [number, number]> = [
    [from, 0],
    [to, 1],
  ];
  const knob: Array<readonly [number, number]> = [
    [from, 0],
    [to, 14],
  ];
  if (resetAt !== undefined) {
    on.push([resetAt, 1], [resetAt + 1, 0]);
    knob.push([resetAt, 14], [resetAt + 1, 0]);
  }
  return { on, knob };
}

/** Pressay's settings page: A line describing the microphone switch and entering the "keyboard". */
function SettingsScene({
  x,
  opacity,
  microphoneOn,
  microphoneKnob,
  keyboardsPressed,
}: {
  x?: Animatable;
  opacity?: Animatable;
  microphoneOn: Animatable;
  microphoneKnob: Animatable;
  keyboardsPressed?: Animatable;
}): React.JSX.Element {
  return (
    <Scene opacity={opacity} x={x}>
      <NavBar localize={false} platform="ios" title="Pressay" />
      <SectionHeader label="mobile.permission_guide.ios.settings_header" top={90} />
      <Card rows={2} top={SETTINGS_CARD_Y}>
        <Row
          icon="mic"
          index={0}
          label="mobile.permission_guide.microphone"
          trailing={<Toggle knobX={microphoneKnob} on={microphoneOn} />}
        />
        <Row
          icon="keyboard"
          index={1}
          label="mobile.permission_guide.ios.keyboards"
          last
          pressed={keyboardsPressed ?? 0}
          trailing={<Chevron />}
        />
      </Card>
    </Scene>
  );
}

/** "Keyboard" page: The Pressay switch and the "Allow Full Access" switch are indicated on this screen. */
function KeyboardsScene({
  x,
  opacity,
  pressayOn,
  pressayKnob,
  fullAccessOn,
  fullAccessKnob,
  alertOpacity,
  alertScale,
}: {
  x?: Animatable;
  opacity?: Animatable;
  pressayOn: Animatable;
  pressayKnob: Animatable;
  fullAccessOn: Animatable;
  fullAccessKnob: Animatable;
  alertOpacity: Animatable;
  alertScale: Animatable;
}): React.JSX.Element {
  return (
    <Scene opacity={opacity} x={x}>
      <NavBar platform="ios" title="mobile.permission_guide.ios.keyboards" />
      <Card rows={2} top={KEYBOARDS_CARD_Y}>
        <Row
          index={0}
          label="Pressay"
          localize={false}
          trailing={<Toggle knobX={pressayKnob} on={pressayOn} />}
        />
        <Row
          icon="keyboard"
          index={1}
          label="允许完全访问"
          last
          strong
          trailing={<Toggle knobX={fullAccessKnob} on={fullAccessOn} />}
        />
      </Card>
      <Dim opacity={alertOpacity} />
      <IosAlert
        opacity={alertOpacity}
        scale={alertScale}
        title="mobile.permission_guide.ios.full_access_alert"
        top={ALERT.top}
      />
    </Scene>
  );
}

function IosAlert({
  title,
  top,
  opacity,
  scale,
}: {
  title: string;
  top: number;
  opacity: Animatable;
  scale: Animatable;
}): React.JSX.Element {
  const palette = useGuidePalette();
  return (
    <Dialog
      height={ALERT.height}
      left={ALERT_LEFT}
      opacity={opacity}
      scale={scale}
      top={top}
      width={ALERT.width}
    >
      <View style={styles.alertTitleBox}>
        <Text
          allowFontScaling={false}
          numberOfLines={2}
          style={[styles.alertTitle, { color: palette.foreground }]}
        >
          {title}
        </Text>
      </View>
      <View style={[styles.alertDivider, { backgroundColor: palette.line }]} />
      <View style={[styles.alertButtonDivider, { backgroundColor: palette.line }]} />
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        style={[styles.alertButton, { left: 0, color: palette.muted }]}
      >
        mobile.permission_guide.dont_allow
      </Text>
      <Text
        allowFontScaling={false}
        numberOfLines={1}
        style={[
          styles.alertButton,
          styles.alertButtonStrong,
          { left: ALERT.width / 2, color: palette.foreground },
        ]}
      >
        mobile.permission_guide.allow
      </Text>
    </Dialog>
  );
}

/** Enable full access: Click "Keyboard" → Open "Allow Full Access" → In the confirmation box, click "Allow". */
export function IosFullAccessGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 6_800;
  // Demonstrate returning to the first screen at this moment: highlight the steps and return to the first step, so that the last step does not remain highlighted against the first screen.
  const RESET = 5_800;
  const { time, still } = useGuideClock(CYCLE, 4_800);
  const fullAccess = switchOn(3_850, 4_150);
  const steps: GuideStep[] = [
    { label: '轻点「键盘」', from: 0, to: 1_750, resumeAt: RESET },
    { label: '开启「允许完全访问」', from: 1_751, to: 2_950 },
    { label: 'mobile.permission_guide.step.tap_allow', from: 2_951, to: RESET - 1 },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '开启「允许完全访问」')}>
        <SettingsScene
          keyboardsPressed={track(time, [
            [1_100, 0],
            [1_200, 1],
            [1_750, 1],
            [1_751, 0],
          ])}
          microphoneKnob={14}
          microphoneOn={1}
          opacity={track(
            time,
            [
              [1_750, 1],
              [1_751, 0],
              [5_800, 0],
              [6_300, 1],
            ],
            false,
          )}
          x={track(time, [
            [1_350, 0],
            [1_750, -SCREEN_WIDTH],
            [5_799, -SCREEN_WIDTH],
            [5_800, 0],
          ])}
        />
        <KeyboardsScene
          alertOpacity={track(
            time,
            [
              [2_700, 0],
              [2_950, 1],
              [3_750, 1],
              [3_950, 0],
            ],
            false,
          )}
          alertScale={track(time, [
            [2_700, 1.08],
            [2_950, 1],
          ])}
          fullAccessKnob={track(time, fullAccess.knob)}
          fullAccessOn={track(time, fullAccess.on)}
          opacity={track(
            time,
            [
              [5_800, 1],
              [6_300, 0],
            ],
            false,
          )}
          pressayKnob={14}
          pressayOn={1}
          x={track(time, [
            [1_350, SCREEN_WIDTH],
            [1_750, 0],
          ])}
        />
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [1_350, 1],
              [1_450, 0],
              [1_800, 0],
              [2_000, 1],
              [3_950, 1],
              [4_200, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100, 2_500, 3_550))}
          x={track(time, [
            [300, AT.start.x],
            [1_100, AT.keyboardsRow.x],
            [1_750, AT.keyboardsRow.x],
            [1_751, AT.start.x],
            [1_800, AT.start.x],
            [2_500, AT.fullAccessToggle.x],
            [2_950, AT.fullAccessToggle.x],
            [3_550, AT.alertAllow.x],
          ])}
          y={track(time, [
            [300, AT.start.y],
            [1_100, AT.keyboardsRow.y],
            [1_750, AT.keyboardsRow.y],
            [1_751, AT.start.y],
            [1_800, AT.start.y],
            [2_500, AT.fullAccessToggle.y],
            [2_950, AT.fullAccessToggle.y],
            [3_550, AT.alertAllow.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={CYCLE} still={still} steps={steps} time={time} />
    </View>
  );
}

/** Add Keyboard: Click "Keyboard" → Open "Pressay" → Turn on "Full Access Allowed" and click "Allow" in the confirmation box. */
export function IosKeyboardGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 7_700;
  // Demonstrate returning to the first screen at this moment: highlight the steps and return to the first step, so that the last step does not remain highlighted against the first screen.
  const RESET = 6_700;
  const { time, still } = useGuideClock(CYCLE, 5_600);
  const pressay = switchOn(2_600, 2_900);
  const fullAccess = switchOn(4_800, 5_100);
  const steps: GuideStep[] = [
    { label: '轻点「键盘」', from: 0, to: 1_750, resumeAt: RESET },
    { label: '开启「Pressay」', from: 1_751, to: 2_950 },
    { label: 'mobile.permission_guide.step.full_access_then_allow', from: 2_951, to: RESET - 1 },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '设置 Pressay 键盘')}>
        <SettingsScene
          keyboardsPressed={track(time, [
            [1_100, 0],
            [1_200, 1],
            [1_750, 1],
            [1_751, 0],
          ])}
          microphoneKnob={14}
          microphoneOn={1}
          opacity={track(
            time,
            [
              [1_750, 1],
              [1_751, 0],
              [6_700, 0],
              [7_200, 1],
            ],
            false,
          )}
          x={track(time, [
            [1_350, 0],
            [1_750, -SCREEN_WIDTH],
            [6_699, -SCREEN_WIDTH],
            [6_700, 0],
          ])}
        />
        <KeyboardsScene
          alertOpacity={track(
            time,
            [
              [3_650, 0],
              [3_900, 1],
              [4_700, 1],
              [4_900, 0],
            ],
            false,
          )}
          alertScale={track(time, [
            [3_650, 1.08],
            [3_900, 1],
          ])}
          fullAccessKnob={track(time, fullAccess.knob)}
          fullAccessOn={track(time, fullAccess.on)}
          opacity={track(
            time,
            [
              [6_700, 1],
              [7_200, 0],
            ],
            false,
          )}
          pressayKnob={track(time, pressay.knob)}
          pressayOn={track(time, pressay.on)}
          x={track(time, [
            [1_350, SCREEN_WIDTH],
            [1_750, 0],
          ])}
        />
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [1_350, 1],
              [1_450, 0],
              [1_800, 0],
              [2_000, 1],
              [4_900, 1],
              [5_150, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100, 2_500, 3_450, 4_500))}
          x={track(time, [
            [300, AT.start.x],
            [1_100, AT.keyboardsRow.x],
            [1_750, AT.keyboardsRow.x],
            [1_751, AT.start.x],
            [1_800, AT.start.x],
            [2_500, AT.pressayToggle.x],
            [3_900, AT.fullAccessToggle.x],
            [4_500, AT.alertAllow.x],
          ])}
          y={track(time, [
            [300, AT.start.y],
            [1_100, AT.keyboardsRow.y],
            [1_750, AT.keyboardsRow.y],
            [1_751, AT.start.y],
            [1_800, AT.start.y],
            [2_500, AT.pressayToggle.y],
            [2_950, AT.pressayToggle.y],
            [3_450, AT.fullAccessToggle.y],
            [3_900, AT.fullAccessToggle.y],
            [4_500, AT.alertAllow.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={CYCLE} still={still} steps={steps} time={time} />
    </View>
  );
}

/**
 * Allow wireless data: Select "Wireless Data" → choose "WLAN and Cellular Data".
 * Only in the "Settings → Pressay" section of the Nationalline iPhone is this line present. The system text is written as it is.
 */
export function IosWirelessDataGuide(): React.JSX.Element {
  const locale = useLocale();
  const palette = useGuidePalette();
  const CYCLE = 5_600;
  // Demonstrate returning to the first screen at this moment: highlight the steps and return to the first step, so that the last step does not remain highlighted against the first screen.
  const RESET = 4_600;
  const { time, still } = useGuideClock(CYCLE, 3_600);
  const optionRow = { x: 140, y: KEYBOARDS_CARD_Y + 104 };
  const steps: GuideStep[] = [
    {
      label: 'mobile.permission_guide.step.tap_wireless_data',
      from: 0,
      to: 1_750,
      resumeAt: RESET,
    },
    { label: 'mobile.permission_guide.step.choose_wlan_cellular', from: 1_751, to: RESET - 1 },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, 'mobile.network.title')}>
        <Scene
          opacity={track(
            time,
            [
              [1_750, 1],
              [1_751, 0],
              [4_600, 0],
              [5_100, 1],
            ],
            false,
          )}
          x={track(time, [
            [1_350, 0],
            [1_750, -SCREEN_WIDTH],
            [4_599, -SCREEN_WIDTH],
            [4_600, 0],
          ])}
        >
          <NavBar localize={false} platform="ios" title="Pressay" />
          <SectionHeader label="mobile.permission_guide.ios.settings_header" top={90} />
          <Card rows={1} top={SETTINGS_CARD_Y}>
            <Row
              index={0}
              label="mobile.permission_guide.ios.wireless_data"
              last
              pressed={track(time, [
                [1_100, 0],
                [1_200, 1],
                [1_750, 1],
                [1_751, 0],
              ])}
              trailing={<Chevron />}
            />
          </Card>
        </Scene>
        <Scene
          opacity={track(
            time,
            [
              [4_600, 1],
              [5_100, 0],
            ],
            false,
          )}
          x={track(time, [
            [1_350, SCREEN_WIDTH],
            [1_750, 0],
          ])}
        >
          <NavBar platform="ios" title="mobile.permission_guide.ios.wireless_data" />
          <Card rows={3} top={KEYBOARDS_CARD_Y}>
            <Row index={0} label="mobile.permission_guide.ios.wireless_off" />
            <Row index={1} label="WLAN" localize={false} />
            <Row
              index={2}
              label="mobile.permission_guide.ios.wlan_cellular"
              last
              pressed={track(time, [
                [2_700, 0],
                [2_800, 1],
                [3_100, 1],
                [3_300, 0],
              ])}
              strong
              trailing={
                <Animated.Text
                  allowFontScaling={false}
                  style={[
                    styles.check,
                    {
                      color: palette.foreground,
                      opacity: track(time, [
                        [2_800, 0],
                        [3_000, 1],
                      ]),
                    },
                  ]}
                >
                  ✓
                </Animated.Text>
              }
            />
          </Card>
        </Scene>
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [1_350, 1],
              [1_450, 0],
              [1_800, 0],
              [2_000, 1],
              [3_300, 1],
              [3_600, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100, 2_700))}
          x={track(time, [
            [300, AT.start.x],
            [1_100, AT.keyboardsRow.x],
            [1_750, AT.keyboardsRow.x],
            [1_751, AT.start.x],
            [1_800, AT.start.x],
            [2_600, optionRow.x],
          ])}
          y={track(time, [
            [300, AT.start.y],
            [1_100, SETTINGS_CARD_Y + 24],
            [1_750, SETTINGS_CARD_Y + 24],
            [1_751, AT.start.y],
            [1_800, AT.start.y],
            [2_600, optionRow.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={CYCLE} still={still} steps={steps} time={time} />
    </View>
  );
}

/**
 * Microphone: Never ask about outdated settings. In the demonstration system, click "Allow" in the query box. After refusal, the system will no longer ask.
 * Demonstrate opening the "Microphone" in "Settings → Pressay".
 */
export function IosMicrophoneGuide({ denied }: { denied: boolean }): React.JSX.Element {
  return denied ? <IosMicrophoneSettingsGuide /> : <IosMicrophonePromptGuide />;
}

function IosMicrophoneSettingsGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 4_300;
  const { time, still } = useGuideClock(CYCLE, 2_400);
  const microphone = switchOn(1_200, 1_500, 3_500);
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '开启「麦克风」')}>
        <SettingsScene
          microphoneKnob={track(time, microphone.knob)}
          microphoneOn={track(time, microphone.on)}
          opacity={track(
            time,
            [
              [3_200, 1],
              [3_500, 0],
              [3_800, 1],
            ],
            false,
          )}
        />
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [1_500, 1],
              [1_800, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100))}
          x={track(time, [
            [300, AT.start.x],
            [1_100, AT.microphoneToggle.x],
          ])}
          y={track(time, [
            [300, AT.start.y],
            [1_100, AT.microphoneToggle.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps
        cycleMs={CYCLE}
        still={still}
        steps={[{ label: '开启「麦克风」', from: 0, to: CYCLE }]}
        time={time}
      />
    </View>
  );
}

function IosMicrophonePromptGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 3_800;
  const { time, still } = useGuideClock(CYCLE, 1_050);
  const alertOpacity = track(
    time,
    [
      [1_300, 1],
      [1_500, 0],
      [2_900, 0],
      [3_200, 1],
    ],
    false,
  );
  const allow = { x: ALERT_LEFT + ALERT.width * 0.75, y: 110 + 78 };
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '允许麦克风')}>
        <Scene>
          <NavBar localize={false} platform="ios" title="Pressay" />
          <Dim opacity={alertOpacity} />
          <IosAlert
            opacity={alertOpacity}
            scale={1}
            title="mobile.permission_guide.ios.microphone_alert"
            top={110}
          />
        </Scene>
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [1_400, 1],
              [1_650, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100))}
          x={track(time, [
            [300, AT.start.x],
            [1_000, allow.x],
          ])}
          y={track(time, [
            [300, AT.start.y],
            [1_000, allow.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps
        cycleMs={CYCLE}
        still={still}
        steps={[{ label: 'mobile.permission_guide.step.tap_allow', from: 0, to: CYCLE }]}
        time={time}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  alertTitleBox: {
    position: 'absolute',
    left: 14,
    right: 14,
    top: 0,
    height: 60,
    justifyContent: 'center',
  },
  alertTitle: { textAlign: 'center', fontSize: 12, lineHeight: 16, fontWeight: '600' },
  alertDivider: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 60,
    height: StyleSheet.hairlineWidth,
  },
  alertButtonDivider: {
    position: 'absolute',
    left: ALERT.width / 2,
    top: 60,
    bottom: 0,
    width: StyleSheet.hairlineWidth,
  },
  alertButton: {
    position: 'absolute',
    top: 69,
    width: ALERT.width / 2,
    textAlign: 'center',
    fontSize: 12.5,
    lineHeight: 18,
  },
  alertButtonStrong: { fontWeight: '600' },
  check: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
});
