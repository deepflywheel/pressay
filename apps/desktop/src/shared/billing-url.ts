import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';
import { localizedWebUrl } from './i18n.js';
import type { DisplayLocale } from '@pressay/contracts';
import type { RuntimeProfileDefinition } from './runtime-profile.js';

/** The Billing interface must never direct Dev identities to the official billing site; unsupported Realms should be closed off from the interface. */
export function billingWebsiteOrigin(
  profile: RuntimeProfileDefinition,
  publicOverride?: string,
): string | null {
  if (profile.kind === 'production')
    return profile.apiBaseUrl === 'https://api.pressay.ai' ? 'https://pressay.ai' : null;
  try {
    const origin = new URL(publicOverride || 'http://127.0.0.1:10041');
    if (
      origin.protocol !== 'http:' ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) ||
      origin.username ||
      origin.password ||
      origin.pathname !== '/' ||
      origin.search ||
      origin.hash
    )
      return null;
    return origin.origin;
  } catch {
    return null;
  }
}

export function localizedBillingUrl(
  locale: DisplayLocale,
  page: 'pricing' | 'billing',
): string | null {
  const origin = billingWebsiteOrigin(
    RUNTIME_PROFILE_DEFINITION,
    import.meta.env['VITE_PRESSAY_BILLING_WEBSITE_ORIGIN'],
  );
  return origin
    ? new URL(
        new URL(localizedWebUrl(locale, `/${page === 'billing' ? 'billing-subscription' : page}`))
          .pathname,
        origin,
      ).href
    : null;
}
