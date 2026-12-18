import React from 'react';
import { Platform } from 'react-native';

import { IS_HARMONY } from '../../native/platform';
import { AndroidKeyboardGuide, AndroidMicrophoneGuide } from './android';
import { HarmonyKeyboardGuide, HarmonyMicrophoneSettingsGuide } from './harmony';
import {
  IosFullAccessGuide,
  IosKeyboardGuide,
  IosMicrophoneGuide,
  IosWirelessDataGuide,
} from './ios';

/**
 * Demonstration animation and synchronization steps for the permission page: Configure the system settings according to the platform.
 * The permission pages for guidance and the homepage share the same group. Full access is only available on iOS.
 */
export function MicrophoneGuide({ denied }: { denied: boolean }): React.JSX.Element {
  if (IS_HARMONY) {
    // HarmonyOS asks with two buttons (Don't allow / Allow), like iOS, not Android's three-way prompt. After a
    // denial its app details page has the microphone switch right on it, with no "Permissions" page in between.
    return denied ? <HarmonyMicrophoneSettingsGuide /> : <IosMicrophoneGuide denied={false} />;
  }
  return Platform.OS === 'ios' ? (
    <IosMicrophoneGuide denied={denied} />
  ) : (
    <AndroidMicrophoneGuide denied={denied} />
  );
}

export function KeyboardGuide(): React.JSX.Element {
  if (IS_HARMONY) return <HarmonyKeyboardGuide />;
  return Platform.OS === 'ios' ? <IosKeyboardGuide /> : <AndroidKeyboardGuide />;
}

/** Wireless data permission is available only on iOS (national models). */
export function NetworkGuide(): React.JSX.Element {
  return <IosWirelessDataGuide />;
}

export function FullAccessGuide(): React.JSX.Element {
  return <IosFullAccessGuide />;
}
