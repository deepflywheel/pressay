import { Platform } from 'react-native';

/**
 * HarmonyOS (React Native for OpenHarmony): `Platform.OS` is `'harmony'`, a value RN's built-in types do not
 * include. The product shape matches Android (a system input method that owns its voice channel), so every
 * branch with "input method platform" semantics follows Android.
 */
export const IS_HARMONY = (Platform.OS as string) === 'harmony';

/**
 * Input method platform shape: iOS is a keyboard extension with the main app recording on its behalf; Android and
 * HarmonyOS are system input methods that own their voice channel.
 */
export const KEYBOARD_PLATFORM: 'ios' | 'android' = Platform.OS === 'ios' ? 'ios' : 'android';
