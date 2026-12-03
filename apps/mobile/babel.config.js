/**
 * The HarmonyOS bundle uses the Worklets runtime that matches the RNOH native port
 * (react-native-worklets-harmony, see metro.harmony.config.js), and the Babel plugin must come from
 * the same version. The plugin is chosen from the platform that Metro passes in, so iOS and Android
 * are unaffected.
 */
module.exports = (api) => {
  const harmony = api.caller((caller) => caller?.platform === 'harmony');
  return {
    presets: ['module:@react-native/babel-preset'],
    // The animations for HeroUI Native are run on Reanimated 4; the worklets plugin must be placed last.
    plugins: [
      '@babel/plugin-transform-export-namespace-from',
      harmony ? 'react-native-worklets-harmony/plugin' : 'react-native-worklets/plugin',
    ],
  };
};
