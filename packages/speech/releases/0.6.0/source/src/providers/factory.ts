import { BailianSession } from './bailian.js';
import type { ProviderSession, ProviderSessionConfig } from './protocol.js';
import { SonioxSession } from './soniox.js';

export function createProviderSession(
  config: ProviderSessionConfig,
): ProviderSession {
  switch (config.provider) {
    case 'soniox':
      return new SonioxSession(config);
    case 'bailian':
      return new BailianSession(config);
  }
}
