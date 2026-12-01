import type { RuntimeProfileDefinition } from '../runtime-profile.js';

export const RUNTIME_PROFILE_DEFINITION: RuntimeProfileDefinition = {
  kind: 'e2e',
  displayName: 'Pressay E2E',
  identifier: 'ai.pressay.desktop.e2e',
  persistentDataDirectoryName: null,
  visualLabel: 'E2E',
  iconFileName: 'appIconE2E.png',
  deepLinkProtocol: null,
  usesProductionApi: false,
  allowsLoginItem: false,
  allowsUpdater: false,
  syncsAuthUser: false,
  hostNeutral: true,
  apiBaseUrl: 'http://127.0.0.1:10040',
  allowsApiOverride: true,
};
