import { RUNTIME_PROFILE_DEFINITION as production } from './production.js';

/** The acceptance package only uses the strategy source for testing with local signature upgrades. */
export const RUNTIME_PROFILE_DEFINITION = { ...production, apiBaseUrl: 'http://127.0.0.1:48219' };
