import type { ProfileInputCoordinator } from './types.js';

export const profileInputCoordinator: ProfileInputCoordinator = {
  async prepare() {
    return true;
  },
  monitor() {
    return null;
  },
};
