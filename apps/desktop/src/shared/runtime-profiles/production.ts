import type { RuntimeProfileDefinition } from '../runtime-profile.js';

export const RUNTIME_PROFILE_DEFINITION: RuntimeProfileDefinition = {
  kind: 'production',
  displayName: 'Pressay',
  identifier: 'ai.pressay.desktop',
  persistentDataDirectoryName: 'Pressay',
  visualLabel: null,
  iconFileName: null,
  deepLinkProtocol: 'pressay',
  usesProductionApi: true,
  allowsLoginItem: true,
  allowsUpdater: true,
  syncsAuthUser: true,
  hostNeutral: false,
  apiBaseUrl: 'https://api.pressay.ai',
  allowsApiOverride: false,
};
