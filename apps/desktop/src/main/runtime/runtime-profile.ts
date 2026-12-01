import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';
import { resolveRuntimeProfileUserData } from '@runtime-profile-data-definition';

import type { RuntimeProfileDefinition, RuntimeProfileName } from '../../shared/runtime-profile.js';

export interface RuntimeProfile extends RuntimeProfileDefinition {
  readonly userDataDirectory: string;
}

export interface RuntimeProfileApplication {
  getPath(name: 'appData'): string;
  setPath(name: 'userData', value: string): void;
  setName(name: string): void;
  setAppUserModelId?(identifier: string): void;
}

interface ResolveRuntimeProfileOptions {
  readonly appDataDirectory: string;
  readonly environment?: NodeJS.ProcessEnv;
  readonly definition?: RuntimeProfileDefinition;
  readonly resolveUserData?: (appDataDirectory: string, environment: NodeJS.ProcessEnv) => string;
}

let activeProfile: RuntimeProfile | null = null;

/** The Profile is uniquely selected by the build entry; only the data root of this Profile is parsed here. */
export function resolveRuntimeProfile(options: ResolveRuntimeProfileOptions): RuntimeProfile {
  const definition = options.definition ?? RUNTIME_PROFILE_DEFINITION;
  const environment = options.environment ?? process.env;
  const resolveUserData = options.resolveUserData ?? resolveRuntimeProfileUserData;
  const userDataDirectory = resolveUserData(options.appDataDirectory, environment);

  return { ...definition, userDataDirectory };
}

export function configureRuntimeProfile(
  application: RuntimeProfileApplication,
  environment: NodeJS.ProcessEnv = process.env,
): RuntimeProfile {
  if (activeProfile) return activeProfile;
  const profile = resolveRuntimeProfile({
    appDataDirectory: application.getPath('appData'),
    environment,
  });
  application.setName(profile.displayName);
  application.setPath('userData', profile.userDataDirectory);
  application.setAppUserModelId?.(profile.identifier);
  activeProfile = profile;
  return profile;
}

export function getRuntimeProfile(): RuntimeProfile {
  if (!activeProfile) throw new Error('Runtime Profile 尚未在启动入口配置');
  return activeProfile;
}

export function resetRuntimeProfileForTesting(): void {
  activeProfile = null;
}

/** Host-exclusive escape valve: Only allows bringing neutral profiles back to the original host for Tier 3 contract testing. */
export const HOST_EXCLUSIVE_ENV = 'PRESSAY_HOST_EXCLUSIVE';

/**
 * Host-neutral execution status.
 *
 * The direction is one-way: When the Profile declaration is not neutral, no environmental variables can make it neutral.
 * Otherwise, a misconfigured environment variable can silently disable the official global voice shortcut keys and the screen writing function.
 * And this is precisely the product itself. Reverse release simply allows the e2e build to run the actual helper contract.
 */
export function isHostNeutralRuntime(environment: NodeJS.ProcessEnv = process.env): boolean {
  const profile = activeProfile ?? RUNTIME_PROFILE_DEFINITION;
  if (!profile.hostNeutral) return false;
  return environment[HOST_EXCLUSIVE_ENV] !== '1';
}

export type { RuntimeProfileName };
