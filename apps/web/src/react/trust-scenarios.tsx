import { Accordion, Link } from '@heroui/react';
import { useLayoutEffect } from 'react';

import { pick } from '../content/locale-copy';
import { TRUST_COPY, TRUST_SCENARIOS } from '../content/trust';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { useHydrated } from './hydrated';

const fields = ['sent', 'recipient', 'retention'] as const;
const keys = TRUST_SCENARIOS.map((_, index) => String(index));

export default function TrustScenarios({ locale }: { readonly locale: SiteLocale }) {
  const hydrated = useHydrated();
  // Activation collapses every panel but the first, which shortens the page above later
  // sections. Re-align a linked section such as #third-party-services so it stays in view.
  useLayoutEffect(() => {
    if (!hydrated || location.hash.length < 2) return;
    document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
  }, [hydrated]);
  return (
    <Accordion
      key={hydrated ? 'interactive' : 'static'}
      allowsMultipleExpanded
      defaultExpandedKeys={hydrated ? keys.slice(0, 1) : keys}
      isDisabled={!hydrated}
      data-trust-scenarios
    >
      {TRUST_SCENARIOS.map((scenario, index) => (
        <Accordion.Item key={keys[index]} id={keys[index]}>
          <Accordion.Heading>
            <Accordion.Trigger className="min-h-14">
              <span className="flex flex-col gap-1">
                <span className="font-medium">{pick(locale, scenario.title)}</span>
                <span className="text-sm font-normal">{pick(locale, scenario.summary)}</span>
              </span>
              <Accordion.Indicator />
            </Accordion.Trigger>
          </Accordion.Heading>
          <Accordion.Panel>
            <Accordion.Body>
              <dl className="grid gap-3 pb-2 md:grid-cols-3 md:gap-6">
                {fields.map((field) => (
                  <div key={field}>
                    <dt className="mb-1 text-sm font-medium">{pick(locale, TRUST_COPY[field])}</dt>
                    <dd className="text-sm leading-[1.7]">
                      {pick(locale, scenario[field])}
                      {field === 'retention' && scenario.link && (
                        <Link
                          className="mt-1 text-sm"
                          href={localizedPath(scenario.link.path, locale)}
                        >
                          {pick(locale, scenario.link.label)}
                        </Link>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </Accordion.Body>
          </Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}
