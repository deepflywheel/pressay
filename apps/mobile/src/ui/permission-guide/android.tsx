import React from 'react';
import { StyleSheet, View } from 'react-native';

import { Icon } from '../Icon';
import { Text, translate, useLocale } from '../i18n';
import { pressKeyframes, track, useGuideClock } from './clock';
import {
  Card,
  Chevron,
  Dialog,
  Dim,
  Finger,
  GuideFrame,
  GuideSteps,
  NavBar,
  Radio,
  Row,
  Scene,
  SCREEN_WIDTH,
  SectionHeader,
  Toggle,
  TOGGLE_CENTER_X,
  guideColumn,
  useGuidePalette,
  type GuideStep,
} from './parts';

/**
 * Demo of Android Permission Page: Creates a universal Android settings style (independent of manufacturers), with system text rendered according to the interface language as originally designed in AOSP.
 * The keyboard is activated from the system's keyboard management page (the page with the button opens this page); the microphone never asks for outdated demonstration system query boxes.
 * After refusal, demonstrate "Application Information → Permissions → Microphone".
 */
const ART_HEIGHT = 230;
const CARD_Y = 96;
const START = { x: 180, y: 280 };

/** Enable Keyboard: Open "Pressay" → click "OK" in the system warning. */
export function AndroidKeyboardGuide(): React.JSX.Element {
  const locale = useLocale();
  const palette = useGuidePalette();
  const CYCLE = 5_600;
  const { time, still } = useGuideClock(CYCLE, 4_200);
  // The box should be three lines high. There should be a space of one line between the main text and the buttons, so that the buttons do not touch the main text.
  const dialog = { left: 20, top: 92, width: 206, height: 128 };
  const toggle = { x: TOGGLE_CENTER_X, y: CARD_Y + 24 };
  const ok = { x: dialog.left + dialog.width - 27, y: dialog.top + 108 };
  // The system warning box is the only thing on this page that the user needs to read: the highlighted option "Click to confirm" will be visible for most of the time (about 1.6 seconds).
  // The finger first stops on "OK" and then presses it; the result screen after the switch is turned on only stays for 1 second, preventing "OK" from disappearing too quickly while the steps remain lit.
  const dialogOpacity = track(
    time,
    [
      [1_300, 0],
      [1_550, 1],
      [3_200, 1],
      [3_400, 0],
    ],
    false,
  );
  const steps: GuideStep[] = [
    { label: '开启「Pressay」', from: 0, to: 1_550 },
    { label: 'mobile.permission_guide.step.tap_ok', from: 1_551, to: CYCLE },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '启用 Pressay 键盘')}>
        <Scene
          opacity={track(
            time,
            [
              [4_600, 1],
              [4_900, 0],
              [5_200, 1],
            ],
            false,
          )}
        >
          <NavBar platform="android" title="mobile.permission_guide.android.keyboards_title" />
          <Card rows={1} top={CARD_Y}>
            <Row
              icon="keyboard"
              index={0}
              label="Pressay"
              last
              localize={false}
              strong
              trailing={
                <Toggle
                  knobX={track(time, [
                    [3_300, 0],
                    [3_600, 14],
                    [4_900, 14],
                    [4_901, 0],
                  ])}
                  on={track(time, [
                    [3_300, 0],
                    [3_600, 1],
                    [4_900, 1],
                    [4_901, 0],
                  ])}
                />
              }
            />
          </Card>
          <Dim opacity={dialogOpacity} />
          <Dialog
            height={dialog.height}
            left={dialog.left}
            opacity={dialogOpacity}
            scale={track(time, [
              [1_300, 1.06],
              [1_550, 1],
            ])}
            top={dialog.top}
            width={dialog.width}
          >
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              style={[styles.dialogTitle, { color: palette.foreground }]}
            >
              mobile.permission_guide.android.ime_warning_title
            </Text>
            <Text
              allowFontScaling={false}
              numberOfLines={3}
              style={[styles.dialogBody, { color: palette.muted }]}
            >
              mobile.permission_guide.android.ime_warning_body
            </Text>
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              style={[styles.textButton, { right: 70, color: palette.muted }]}
            >
              mobile.permission_guide.android.cancel
            </Text>
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              style={[
                styles.textButton,
                styles.textButtonStrong,
                { right: 16, color: palette.foreground },
              ]}
            >
              mobile.permission_guide.android.ok
            </Text>
          </Dialog>
        </Scene>
        <Finger
          opacity={track(
            time,
            [
              [300, 0],
              [600, 1],
              [3_400, 1],
              [3_650, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100, 2_900))}
          x={track(time, [
            [300, START.x],
            [1_100, toggle.x],
            [1_600, toggle.x],
            [2_300, ok.x],
          ])}
          y={track(time, [
            [300, START.y],
            [1_100, toggle.y],
            [1_600, toggle.y],
            [2_300, ok.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={CYCLE} still={still} steps={steps} time={time} />
    </View>
  );
}

export function AndroidMicrophoneGuide({ denied }: { denied: boolean }): React.JSX.Element {
  return denied ? <AndroidMicrophoneSettingsGuide /> : <AndroidMicrophonePromptGuide />;
}

/** Never asked: Click "Allow when using the app" in the system dialog box. */
function AndroidMicrophonePromptGuide(): React.JSX.Element {
  const locale = useLocale();
  const palette = useGuidePalette();
  const CYCLE = 3_800;
  const { time, still } = useGuideClock(CYCLE, 1_050);
  const dialog = { left: 18, top: 70, width: 210, height: 160 };
  const firstButton = { x: SCREEN_WIDTH / 2, y: dialog.top + 82 };
  // The finger moves horizontally from the right along the first button: entering from below will pass over "Not Allowed" and "Only This Time" in sequence, stopping the frame as if clicking on an incorrect button.
  const fingerStart = { x: SCREEN_WIDTH + 20, y: firstButton.y };
  const dialogOpacity = track(
    time,
    [
      [1_300, 1],
      [1_500, 0],
      [2_900, 0],
      [3_200, 1],
    ],
    false,
  );
  const buttons = [
    'mobile.permission_guide.android.while_using',
    'mobile.permission_guide.android.only_this_time',
    'mobile.permission_guide.android.dont_allow',
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '允许麦克风')}>
        <Scene>
          <Dim opacity={dialogOpacity} />
          <Dialog
            height={dialog.height}
            left={dialog.left}
            opacity={dialogOpacity}
            scale={1}
            top={dialog.top}
            width={dialog.width}
          >
            <Icon color={palette.muted} name="mic" size={14} style={styles.promptIcon} />
            <Text
              allowFontScaling={false}
              numberOfLines={2}
              style={[styles.promptTitle, { color: palette.foreground }]}
            >
              mobile.permission_guide.android.microphone_prompt
            </Text>
            {buttons.map((label, index) => (
              <View
                key={label}
                style={[styles.pill, { top: 70 + index * 28, backgroundColor: palette.pill }]}
              >
                <Text
                  allowFontScaling={false}
                  numberOfLines={1}
                  style={[
                    styles.pillText,
                    { color: palette.foreground },
                    index === 0 && styles.textButtonStrong,
                  ]}
                >
                  {label}
                </Text>
              </View>
            ))}
          </Dialog>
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
            [300, fingerStart.x],
            [1_000, firstButton.x],
          ])}
          y={track(time, [
            [300, fingerStart.y],
            [1_000, firstButton.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps
        cycleMs={CYCLE}
        still={still}
        steps={[{ label: 'mobile.permission_guide.step.tap_while_using', from: 0, to: CYCLE }]}
        time={time}
      />
    </View>
  );
}

/** Deny: Application Information → Permissions → Microphone → Select "Allow only when using this app". */
function AndroidMicrophoneSettingsGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 7_600;
  const { time, still } = useGuideClock(CYCLE, 5_200);
  const permissionsRow = { x: 140, y: CARD_Y + 64 };
  const microphoneRow = { x: 140, y: 108 + 24 };
  const whileUsingRow = { x: 110, y: CARD_Y + 24 };
  const allowSelected = track(
    time,
    [
      [4_000, 0],
      [4_200, 1],
      [6_600, 1],
      [6_601, 0],
    ],
    false,
  );
  const denySelected = track(
    time,
    [
      [4_000, 1],
      [4_200, 0],
      [6_600, 0],
      [6_601, 1],
    ],
    false,
  );
  const steps: GuideStep[] = [
    { label: 'mobile.permission_guide.step.tap_permissions', from: 0, to: 1_750 },
    { label: 'mobile.permission_guide.step.tap_microphone', from: 1_751, to: 3_150 },
    { label: '选择「仅在使用该应用时允许」', from: 3_151, to: CYCLE },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '允许麦克风访问')}>
        <Scene
          opacity={track(
            time,
            [
              [1_750, 1],
              [1_751, 0],
              [6_600, 0],
              [7_100, 1],
            ],
            false,
          )}
          x={track(time, [
            [1_350, 0],
            [1_750, -SCREEN_WIDTH],
            [6_599, -SCREEN_WIDTH],
            [6_600, 0],
          ])}
        >
          <NavBar platform="android" title="mobile.permission_guide.android.app_info" />
          <Card rows={2} top={CARD_Y}>
            <Row
              index={0}
              label="mobile.permission_guide.android.notifications"
              trailing={<Chevron />}
            />
            <Row
              index={1}
              label="mobile.permission_guide.android.permissions"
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
              [3_150, 1],
              [3_151, 0],
            ],
            false,
          )}
          x={track(time, [
            [1_350, SCREEN_WIDTH],
            [1_750, 0],
            [2_750, 0],
            [3_150, -SCREEN_WIDTH],
          ])}
        >
          <NavBar platform="android" title="mobile.permission_guide.android.app_permissions" />
          <SectionHeader label="mobile.permission_guide.android.not_allowed" top={90} />
          <Card rows={1} top={108}>
            <Row
              icon="mic"
              index={0}
              label="mobile.permission_guide.microphone"
              last
              pressed={track(time, [
                [2_500, 0],
                [2_600, 1],
                [3_150, 1],
                [3_151, 0],
              ])}
              trailing={<Chevron />}
            />
          </Card>
        </Scene>
        <Scene
          opacity={track(
            time,
            [
              [6_600, 1],
              [7_100, 0],
            ],
            false,
          )}
          x={track(time, [
            [2_750, SCREEN_WIDTH],
            [3_150, 0],
          ])}
        >
          <NavBar
            platform="android"
            title="mobile.permission_guide.android.microphone_permission"
          />
          <Card rows={3} top={CARD_Y}>
            <Row
              index={0}
              label="mobile.permission_guide.android.allow_while_using"
              leading={<Radio selected={allowSelected} />}
              strong
            />
            <Row
              index={1}
              label="mobile.permission_guide.android.ask_every_time"
              leading={<Radio selected={0} />}
            />
            <Row
              index={2}
              label="mobile.permission_guide.android.dont_allow"
              last
              leading={<Radio selected={denySelected} />}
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
              [2_750, 1],
              [2_850, 0],
              [3_200, 0],
              [3_400, 1],
              [4_300, 1],
              [4_550, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(1_100, 2_500, 3_900))}
          x={track(time, [
            [300, START.x],
            [1_100, permissionsRow.x],
            [1_750, permissionsRow.x],
            [1_751, START.x],
            [1_800, START.x],
            [2_500, microphoneRow.x],
            [3_150, microphoneRow.x],
            [3_151, START.x],
            [3_200, START.x],
            [3_900, whileUsingRow.x],
          ])}
          y={track(time, [
            [300, START.y],
            [1_100, permissionsRow.y],
            [1_750, permissionsRow.y],
            [1_751, START.y],
            [1_800, START.y],
            [2_500, microphoneRow.y],
            [3_150, microphoneRow.y],
            [3_151, START.y],
            [3_200, START.y],
            [3_900, whileUsingRow.y],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={CYCLE} still={still} steps={steps} time={time} />
    </View>
  );
}

const styles = StyleSheet.create({
  dialogTitle: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: 14,
    fontSize: 14,
    lineHeight: 19,
    fontWeight: '600',
  },
  dialogBody: {
    position: 'absolute',
    left: 16,
    right: 16,
    top: 38,
    fontSize: 10.5,
    lineHeight: 15,
  },
  textButton: { position: 'absolute', top: 99, fontSize: 12.5, lineHeight: 18 },
  textButtonStrong: { fontWeight: '600' },
  promptIcon: { position: 'absolute', left: 98, top: 12 },
  promptTitle: {
    position: 'absolute',
    left: 14,
    right: 14,
    top: 32,
    textAlign: 'center',
    fontSize: 12.5,
    lineHeight: 17,
    fontWeight: '600',
  },
  pill: {
    position: 'absolute',
    left: 14,
    right: 14,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillText: { fontSize: 11, lineHeight: 15 },
});
