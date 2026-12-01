module.exports = {
  presets: ['module:@react-native/babel-preset'],
  // The animations for HeroUI Native are run on Reanimated 4; the worklets plugin must be placed last.
  plugins: ['react-native-worklets/plugin'],
};
