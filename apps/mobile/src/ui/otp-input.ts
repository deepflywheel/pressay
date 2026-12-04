import { StyleSheet, type TextInputProps } from 'react-native';

import { IS_HARMONY } from '../native/platform';

/**
 * Extra `textInputProps` for HeroUI `InputOTP`.
 *
 * InputOTP draws the six slots itself and lays a real TextInput over them, hidden with a
 * `Platform.select({ ios, android })` style. HarmonyOS matches neither key, so the input stays visible: the typed
 * string and the caret show up over the first slot. `textInputProps` is spread last and replaces InputOTP's own
 * style, so the absolute fill has to be restated together with the hiding.
 */
export const OTP_INPUT_PLATFORM_PROPS: Partial<TextInputProps> = IS_HARMONY
  ? {
      style: [StyleSheet.absoluteFill, { opacity: 0, color: 'transparent' }],
      caretHidden: true,
    }
  : {};
