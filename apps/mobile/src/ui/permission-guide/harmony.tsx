import React from 'react';
import { View } from 'react-native';

import { translate, useLocale } from '../i18n';
import { pressKeyframes, track, useGuideClock } from './clock';
import {
  Card,
  Chevron,
  Finger,
  GuideFrame,
  GuideSteps,
  NavBar,
  Radio,
  Row,
  Scene,
  Toggle,
  TOGGLE_CENTER_X,
  guideColumn,
} from './parts';

/**
 * HarmonyOS permission page demonstration after the microphone was denied.
 *
 * On HarmonyOS 6 the "Go to Settings" button opens Settings → Apps & services → Pressay, and that page carries the
 * microphone switch directly: there is no "Permissions" entry and no three-way choice like on Android. The demo is
 * therefore one screen and one step, turning that switch on.
 */
const ART_HEIGHT = 256;
const CARD_Y = 96;
const START = { x: 180, y: 280 };
const MICROPHONE_TOGGLE = { x: TOGGLE_CENTER_X, y: CARD_Y + 24 };

export function HarmonyMicrophoneSettingsGuide(): React.JSX.Element {
  const locale = useLocale();
  const CYCLE = 4_300;
  const { time, still } = useGuideClock(CYCLE, 2_400);
  const on = track(time, [
    [1_200, 0],
    [1_500, 1],
    [3_500, 1],
    [3_501, 0],
  ]);
  const knobX = track(time, [
    [1_200, 0],
    [1_500, 14],
    [3_500, 14],
    [3_501, 0],
  ]);
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '开启「麦克风」')}>
        <Scene
          opacity={track(
            time,
            [
              [3_200, 1],
              [3_500, 0],
              [3_800, 1],
            ],
            false,
          )}
        >
          <NavBar localize={false} platform="android" title="Pressay" />
          <Card rows={1} top={CARD_Y}>
            <Row
              icon="mic"
              index={0}
              label="mobile.permission_guide.microphone"
              last
              strong
              trailing={<Toggle knobX={knobX} on={on} />}
            />
          </Card>
        </Scene>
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
            [300, START.x],
            [1_100, MICROPHONE_TOGGLE.x],
          ])}
          y={track(time, [
            [300, START.y],
            [1_100, MICROPHONE_TOGGLE.y],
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

/** HarmonyOS opens the Settings home page. Voice input requires full experience mode. */
export function HarmonyKeyboardGuide(): React.JSX.Element {
  const locale = useLocale();
  const cycle = 7_650;
  const { time, still } = useGuideClock(cycle, 6_600);
  const chooseInput = 1_600;
  const enable = 3_950;
  const chooseMode = 6_200;
  const second = 2_550;
  const third = 5_100;
  const inputRow = CARD_Y + 64;
  const enabled = track(time, [
    [enable, 0],
    [enable + 250, 1],
  ]);
  const selected = track(time, [
    [chooseMode, 0],
    [chooseMode + 200, 1],
  ]);
  const steps = [
    { label: 'mobile.permission_guide.harmony.choose_input_method', from: 0, to: second - 1 },
    { label: '开启「Pressay」', from: second, to: third - 1 },
    { label: 'mobile.permission_guide.harmony.choose_full_mode', from: third, to: cycle },
  ];
  return (
    <View style={guideColumn()}>
      <GuideFrame height={ART_HEIGHT} label={translate(locale, '启用 Pressay 键盘')}>
        <Scene
          opacity={track(
            time,
            [
              [second - 200, 1],
              [second, 0],
            ],
            false,
          )}
        >
          <NavBar platform="android" title="mobile.permission_guide.harmony.system" />
          <Card rows={2} top={CARD_Y}>
            <Row
              icon="globe"
              index={0}
              label="mobile.permission_guide.harmony.language_region"
              trailing={<Chevron />}
            />
            <Row
              icon="keyboard"
              index={1}
              label="mobile.permission_guide.harmony.input_method"
              last
              strong
              trailing={<Chevron />}
            />
          </Card>
        </Scene>
        <Scene
          opacity={track(
            time,
            [
              [second - 200, 0],
              [second, 1],
              [third - 200, 1],
              [third, 0],
            ],
            false,
          )}
        >
          <NavBar platform="android" title="mobile.permission_guide.harmony.input_method" />
          <Card rows={1} top={CARD_Y}>
            <Row
              index={0}
              label="Pressay"
              localize={false}
              last
              strong
              trailing={
                <Toggle
                  knobX={track(time, [
                    [enable, 0],
                    [enable + 250, 14],
                  ])}
                  on={enabled}
                />
              }
            />
          </Card>
        </Scene>
        <Scene
          opacity={track(
            time,
            [
              [third - 200, 0],
              [third, 1],
            ],
            false,
          )}
        >
          <NavBar platform="android" title="Pressay" localize={false} />
          <Card rows={2} top={CARD_Y}>
            <Row
              index={0}
              label="mobile.permission_guide.harmony.basic_mode"
              leading={
                <Radio
                  selected={track(time, [
                    [chooseMode, 1],
                    [chooseMode + 200, 0],
                  ])}
                />
              }
            />
            <Row
              index={1}
              label="mobile.permission_guide.harmony.full_mode"
              leading={<Radio selected={selected} />}
              last
              strong
            />
          </Card>
        </Scene>
        <Finger
          opacity={track(
            time,
            [
              [400, 0],
              [750, 1],
              [chooseInput + 300, 1],
              [second - 300, 0],
              [second + 200, 0],
              [second + 550, 1],
              [enable + 300, 1],
              [third - 300, 0],
              [third + 150, 0],
              [third + 450, 1],
              [chooseMode + 300, 1],
              [cycle - 450, 0],
            ],
            false,
          )}
          scale={track(time, pressKeyframes(chooseInput, enable, chooseMode))}
          x={track(time, [
            [400, START.x],
            [chooseInput, 200],
            [second - 300, 200],
            [second, START.x],
            [enable, TOGGLE_CENTER_X],
            [third - 300, TOGGLE_CENTER_X],
            [third, START.x],
            [chooseMode, 36],
          ])}
          y={track(time, [
            [400, START.y],
            [chooseInput, inputRow],
            [second - 300, inputRow],
            [second, START.y],
            [enable, CARD_Y + 24],
            [third - 300, CARD_Y + 24],
            [third, START.y],
            [chooseMode, inputRow],
          ])}
        />
      </GuideFrame>
      <GuideSteps cycleMs={cycle} still={still} steps={steps} time={time} />
    </View>
  );
}
