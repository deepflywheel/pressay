import { getRuntimeProfile } from '../runtime-profile.js';

import { profileInputCoordinator as development } from './development.js';
import { profileInputCoordinator as e2e } from './e2e.js';
import { profileInputCoordinator as production } from './production.js';
import type { ProfileInputCoordinator } from './types.js';

function current(): ProfileInputCoordinator {
  const kind = getRuntimeProfile().kind;
  if (kind === 'development') return development;
  if (kind === 'e2e') return e2e;
  return production;
}

export const profileInputCoordinator: ProfileInputCoordinator = {
  prepare: () => current().prepare(),
  monitor: (initiallyBlocked, controls) => current().monitor(initiallyBlocked, controls),
};
