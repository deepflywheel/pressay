// The oral context sealing in iOS is handled by the system's Security and CryptoKit (ios/Shared/PressayContextSealer.swift).
// Do not link the pre-compiled OpenSSL provided with QuickCrypto (App Review third-party SDK privacy list and signature requirements); continue to use it in Android.
module.exports = {
  dependencies: {
    'react-native-quick-crypto': { platforms: { ios: null } },
    // Harmony Metro uses this alias for its JavaScript runtime only. Android and iOS link the regular Worklets package.
    'react-native-worklets-harmony': { platforms: { android: null, ios: null } },
  },
};
