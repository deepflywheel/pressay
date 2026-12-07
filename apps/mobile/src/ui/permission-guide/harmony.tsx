import React from 'react';
import { View } from 'react-native';

import { translate, useLocale } from '../i18n';
import { pressKeyframes, track, useGuideClock } from './clock';
import {
  Card,
  Finger,
  GuideFrame,
  GuideSteps,
  NavBar,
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
const ART_HEIGHT = 230;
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
