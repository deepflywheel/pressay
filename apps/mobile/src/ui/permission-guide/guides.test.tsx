import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({
  Animated: { View: 'AnimatedView' },
  Image: 'Image',
  StyleSheet: { absoluteFill: {}, create: <T,>(styles: T) => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light',
}));

// Inspect the reduced-motion frame of each real system demo, including its synchronized steps.
vi.mock('./clock', async () => ({
  ...(await import('./keyframes')),
  useGuideClock: (_cycle: number, stillMs: number) => ({ time: stillMs, still: true }),
  track: (time: number, points: Array<[number, number]>) =>
    points.reduce((current, [ms, value]) => (ms <= time ? value : current), points[0]![1]),
}));

import { LocaleProvider } from '../i18n';
import { AndroidKeyboardGuide, AndroidMicrophoneGuide } from './android';
import { HarmonyKeyboardGuide, HarmonyMicrophoneSettingsGuide } from './harmony';
import {
  IosFullAccessGuide,
  IosKeyboardGuide,
  IosMicrophoneGuide,
  IosWirelessDataGuide,
} from './ios';
import { GuideFrame, GuideSteps, Radio, Scene } from './parts';

describe('Permission demonstrations', () => {
  const pages = [
    <IosWirelessDataGuide key="network" />,
    <IosKeyboardGuide key="keyboard" />,
    <IosFullAccessGuide key="full-access" />,
    <IosMicrophoneGuide key="mic" denied={false} />,
    <IosMicrophoneGuide key="mic-denied" denied />,
    <AndroidKeyboardGuide key="android-keyboard" />,
    <AndroidMicrophoneGuide key="android-mic" denied={false} />,
    <AndroidMicrophoneGuide key="android-mic-denied" denied />,
    <HarmonyKeyboardGuide key="harmony-keyboard" />,
    <HarmonyMicrophoneSettingsGuide key="harmony-mic-denied" />,
  ];
  it.each(['zh-CN', 'zh-TW', 'en-US'] as const)(
    'renders all numbered instructions and system labels in %s with motion disabled',
    (locale) => {
      for (const page of pages) {
        let render!: ReactTestRenderer;
        act(() => {
          render = create(<LocaleProvider locale={locale}>{page}</LocaleProvider>);
        });
        const root = render.root;
        const frame = root.findByType(GuideFrame);
        const steps = root.findByType(GuideSteps);
        expect(steps.props.still).toBe(true);
        expect(steps.props.steps.length).toBeGreaterThan(0);
        expect(
          steps
            .findAll((node) => String(node.type) === 'AnimatedView')
            .map((node) => node.props.style[1].opacity),
        ).toEqual(steps.props.steps.map(() => 1));
        const copy = root
          .findAll((node) => String(node.type) === 'Text')
          .map((node) => node.props.children)
          .join('');
        expect(copy, String(page.key)).not.toContain('mobile.');
        expect(frame.props.label).not.toContain('mobile.');
        if (locale === 'en-US') expect(copy, String(page.key)).not.toMatch(/\p{Script=Han}/u);
        if (page.key === 'harmony-keyboard') {
          const scenes = frame.findAllByType(Scene);
          expect(scenes.map((scene) => scene.props.opacity)).toEqual([0, 0, 1]);
          expect(scenes[2]!.findAllByType(Radio).map((radio) => radio.props.selected)).toEqual([
            0, 1,
          ]);
        }
        act(() => render.unmount());
      }
    },
  );
});
