import type { GetSpeechProvidersResponse } from '@pressay/contracts';
import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';

export const RUNTIME_PROFILE_QUERY_PARAMETER = 'runtimeProfile';

export type RuntimeProfileName = 'production' | 'development' | 'e2e';

export interface RuntimeProfileDefinition {
  readonly kind: RuntimeProfileName;
  readonly displayName: string;
  readonly identifier: string;
  readonly persistentDataDirectoryName: string | null;
  readonly visualLabel: 'DEV' | 'E2E' | null;
  readonly iconFileName: string | null;
  readonly deepLinkProtocol: string | null;
  readonly usesProductionApi: boolean;
  readonly allowsLoginItem: boolean;
  readonly allowsUpdater: boolean;
  readonly syncsAuthUser: boolean;
  /**
   * Keep the host independent. Leave machine-wide resources such as foreground focus and global input hooks available,
   * Clipboard, system authorization, and real injection target. It determines whether automation can share a machine with humans.
   * See `the verification rules`.
   */
  readonly speechDirectoryFixture?: GetSpeechProvidersResponse;
  readonly hostNeutral: boolean;
  readonly apiBaseUrl: string;
  readonly allowsApiOverride: boolean;
}

/** The URL only conveys the display facts of the current build and cannot split the renderer into another Profile. */
export function runtimeProfileFromSearch(search: string): RuntimeProfileName {
  // Reading parameters is necessary for diagnosing the window URL; the return value is always determined by the current build.
  void new URLSearchParams(search).get(RUNTIME_PROFILE_QUERY_PARAMETER);
  return RUNTIME_PROFILE_DEFINITION.kind;
}

export function runtimeProfileLabel(): 'DEV' | 'E2E' | null {
  return RUNTIME_PROFILE_DEFINITION.visualLabel;
}
