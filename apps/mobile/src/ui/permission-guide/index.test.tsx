import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({ os: 'harmony', harmony: true }));
vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return platform.os;
    },
  },
}));
vi.mock('../../native/platform', () => ({
  get IS_HARMONY() {
    return platform.harmony;
  },
}));
vi.mock('./android', () => ({
  AndroidKeyboardGuide: () => 'android-keyboard',
  AndroidMicrophoneGuide: ({ denied }: { denied: boolean }) => `android-microphone:${denied}`,
}));
vi.mock('./ios', () => ({
  IosFullAccessGuide: () => 'ios-full-access',
  IosKeyboardGuide: () => 'ios-keyboard',
  IosMicrophoneGuide: ({ denied }: { denied: boolean }) => `ios-microphone:${denied}`,
  IosWirelessDataGuide: () => 'ios-wireless-data',
}));
vi.mock('./harmony', () => ({
  HarmonyMicrophoneSettingsGuide: () => 'harmony-microphone-settings',
  HarmonyKeyboardGuide: () => 'harmony-keyboard',
}));

import { KeyboardGuide, MicrophoneGuide } from './index';

let renderer: ReactTestRenderer | null = null;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
});

function rendered(denied: boolean): unknown {
  act(() => {
    renderer = create(<MicrophoneGuide denied={denied} />);
  });
  return renderer!.toJSON();
}

describe('MicrophoneGuide', () => {
  it('shows the HarmonyOS app details switch once the microphone was denied', () => {
    platform.os = 'harmony';
    platform.harmony = true;
    expect(rendered(true)).toBe('harmony-microphone-settings');
  });

  it('follows the two-button prompt on HarmonyOS before it was asked', () => {
    platform.os = 'harmony';
    platform.harmony = true;
    expect(rendered(false)).toBe('ios-microphone:false');
  });

  it.each([
    ['android', false, 'android-microphone:true'],
    ['ios', false, 'ios-microphone:true'],
  ])('keeps the %s settings path after a denial', (os, harmony, expected) => {
    platform.os = os;
    platform.harmony = harmony;
    expect(rendered(true)).toBe(expected);
  });
});

describe('KeyboardGuide', () => {
  it.each([
    ['harmony', true, 'harmony-keyboard'],
    ['android', false, 'android-keyboard'],
    ['ios', false, 'ios-keyboard'],
  ] as const)('demonstrates the path from the %s settings entry point', (os, harmony, expected) => {
    platform.os = os;
    platform.harmony = harmony;
    act(() => {
      renderer = create(<KeyboardGuide />);
    });
    expect(renderer!.toJSON()).toBe(expected);
  });
});
