// HarmonyOS has no native QuickCrypto implementation; dictation context is sealed by native sealContext instead
// (encrypt-context.ts). Any call fails as "crypto module unavailable", and callers take their existing failure
// branch.
throw new Error('react-native-quick-crypto is unavailable on HarmonyOS');
