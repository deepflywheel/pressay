import type { RuntimeProfileDefinition } from '../runtime-profile.js';

export const RUNTIME_PROFILE_DEFINITION: RuntimeProfileDefinition = {
  kind: 'development',
  displayName: 'Pressay Dev',
  identifier: 'ai.pressay.desktop.dev',
  persistentDataDirectoryName: 'Pressay Dev',
  visualLabel: 'DEV',
  iconFileName: 'appIconDev.png',
  deepLinkProtocol: 'pressay-dev',
  usesProductionApi: false,
  allowsLoginItem: false,
  allowsUpdater: false,
  syncsAuthUser: true,
  hostNeutral: false,
  apiBaseUrl: 'http://127.0.0.1:10040',
  allowsApiOverride: true,
};
