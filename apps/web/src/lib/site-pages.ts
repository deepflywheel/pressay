import { PREFIXES, SITE_LOCALES, type SiteLocale, type SitePrefix } from './site-locale';

/**
 * Complete list of slugs for public content pages.
 *
 * This list originally had multiple handwritten copies in the repository (copy it again in the `SLUGS`, `getStaticPaths` for dynamic routing).
 * Two test files, modifying a page requires manual testing of every aspect.
 * Only this one copy exists; both routing and testing are imported from here.
 */
export const PAGE_SLUGS = [
  'download',
  'pricing',
  'help',
  'contact',
  'privacy',
  'trust',
  'data-controls',
  'terms',
  'cookies',
  'subscribe',
  'billing-subscription',
  'refund',
  'login',
  'login-complete',
  'desktop-login',
  'claim-pro',
  'updates',
  'status',
] as const;
export type PageSlug = (typeof PAGE_SLUGS)[number];

/**
 * Account page.
 * Trio isomorphism, but not included in navigation, sitemap, llms.txt, and search index; CloudFront sets them to no-store.
 */
export const ACCOUNT_PAGE_SLUGS = [
  'login',
  'login-complete',
  'desktop-login',
  'claim-pro',
  'subscribe',
  'billing-subscription',
] as const satisfies readonly PageSlug[];

/**
 * Path of the public content page after removing the language prefix (excluding the homepage; the prefix-less form of the homepage is the root gateway).
 * Build a prefix-free same-page gateway for each, and redirect to the same page in the visitor's language.
 */
export const UNPREFIXED_PAGE_PATHS: readonly string[] = [
  ...PAGE_SLUGS,
  'billing/return',
  'download/ready',
  'download/windows/ready',
];

/** URL Prefix → Interface Language. All three languages are treated equally; Simplified Chinese also has its own prefix, and no language-specific root path is used. */
export const LOCALE_BY_PREFIX = Object.fromEntries(
  SITE_LOCALES.map((locale) => [PREFIXES[locale], locale]),
) as Record<SitePrefix, SiteLocale>;

/** Three languages × Static path for all slugs; `getStaticPaths` only calls it, no need to copy a separate list. */
export function localizedPagePaths(): readonly {
  params: { locale: SitePrefix; slug: PageSlug };
  props: { locale: SiteLocale; slug: PageSlug };
}[] {
  return SITE_LOCALES.flatMap((locale) =>
    PAGE_SLUGS.map((slug) => ({
      params: { locale: PREFIXES[locale], slug },
      props: { locale, slug },
    })),
  );
}

/** Static path of the three-language homepage. */
export function localizedHomePaths(): readonly {
  params: { locale: SitePrefix };
  props: { locale: SiteLocale };
}[] {
  return SITE_LOCALES.map((locale) => ({
    params: { locale: PREFIXES[locale] },
    props: { locale },
  }));
}
