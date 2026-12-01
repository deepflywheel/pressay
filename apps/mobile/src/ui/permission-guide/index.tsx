import React from 'react';
import { Platform } from 'react-native';

import { AndroidKeyboardGuide, AndroidMicrophoneGuide } from './android';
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
  return Platform.OS === 'ios' ? (
    <IosMicrophoneGuide denied={denied} />
  ) : (
    <AndroidMicrophoneGuide denied={denied} />
  );
}

export function KeyboardGuide(): React.JSX.Element {
  return Platform.OS === 'ios' ? <IosKeyboardGuide /> : <AndroidKeyboardGuide />;
}

/** Wireless data permission is available only on iOS (national models). */
export function NetworkGuide(): React.JSX.Element {
  return <IosWirelessDataGuide />;
}

export function FullAccessGuide(): React.JSX.Element {
  return <IosFullAccessGuide />;
}
