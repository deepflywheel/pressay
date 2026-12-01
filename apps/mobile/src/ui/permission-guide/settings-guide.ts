import type { DisplayLocale } from '@pressay/contracts';

import { translate } from '../i18n-core';

/**
 * Script for the settings pop-up window: The few screens that loop and display while the user is navigating to "Settings".
 * Each screen is a page in the "Settings" section—with a title, several lines of text, and exactly one line containing the key points of this step. The text is written in the interface language as it is on iOS.
 * Use the same wording as in the permission page demonstration. The native part is only responsible for drawing; what to draw is all here.
 */
export type SettingsGuideKind = 'network' | 'microphone' | 'keyboard' | 'fullAccess';

export type SettingsGuideControl =
  | 'toggle'
  | 'toggleOn'
  | 'toggleOff'
  | 'chevron'
  | 'check'
  | 'none';

export interface SettingsGuideRow {
  label: string;
  control: SettingsGuideControl;
  target?: boolean;
}

export interface SettingsGuideScene {
  title: string;
  caption: string;
  rows: SettingsGuideRow[];
}

export interface SettingsGuideScript {
  dark: boolean;
  scenes: SettingsGuideScene[];
}

export function settingsGuideScript(
  kind: SettingsGuideKind,
  locale: DisplayLocale,
  dark: boolean,
): SettingsGuideScript {
  const t = (key: string) => translate(locale, key);
  const keyboards = t('mobile.permission_guide.ios.keyboards');
  const microphone = t('mobile.permission_guide.microphone');
  const fullAccess = t('允许完全访问');
  const openKeyboards: SettingsGuideScene = {
    title: 'Pressay',
    caption: t('轻点「键盘」'),
    rows: [
      { label: microphone, control: 'toggleOn' },
      { label: keyboards, control: 'chevron', target: true },
    ],
  };
  switch (kind) {
    case 'network': {
      const wirelessData = t('mobile.permission_guide.ios.wireless_data');
      const wlanCellular = t('mobile.permission_guide.ios.wlan_cellular');
      return {
        dark,
        scenes: [
          {
            title: 'Pressay',
            caption: t('mobile.permission_guide.step.tap_wireless_data'),
            rows: [{ label: wirelessData, control: 'chevron', target: true }],
          },
          {
            title: wirelessData,
            caption: t('mobile.permission_guide.step.choose_wlan_cellular'),
            rows: [
              { label: t('mobile.permission_guide.ios.wireless_off'), control: 'none' },
              { label: 'WLAN', control: 'none' },
              { label: wlanCellular, control: 'check', target: true },
            ],
          },
        ],
      };
    }
    case 'microphone':
      return {
        dark,
        scenes: [
          {
            title: 'Pressay',
            caption: t('开启「麦克风」'),
            rows: [
              { label: microphone, control: 'toggle', target: true },
              { label: keyboards, control: 'chevron' },
            ],
          },
        ],
      };
    case 'keyboard':
      return {
        dark,
        scenes: [
          openKeyboards,
          {
            title: keyboards,
            caption: t('开启「Pressay」'),
            rows: [
              { label: 'Pressay', control: 'toggle', target: true },
              { label: fullAccess, control: 'toggleOff' },
            ],
          },
          {
            title: keyboards,
            caption: t('mobile.permission_guide.step.full_access_then_allow'),
            rows: [
              { label: 'Pressay', control: 'toggleOn' },
              { label: fullAccess, control: 'toggle', target: true },
            ],
          },
        ],
      };
    case 'fullAccess':
      return {
        dark,
        scenes: [
          openKeyboards,
          {
            title: keyboards,
            caption: t('mobile.permission_guide.step.full_access_then_allow'),
            rows: [
              { label: 'Pressay', control: 'toggleOn' },
              { label: fullAccess, control: 'toggle', target: true },
            ],
          },
        ],
      };
  }
}
