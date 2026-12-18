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
            <Accordion.Trigger className="min-h-14 items-start gap-5 py-5">
              <span className="flex flex-col gap-1">
                <span className="text-xl font-medium tracking-tight">
                  {pick(locale, scenario.title)}
                </span>
                <span className="text-base leading-[1.6] font-normal text-pretty text-muted">
                  {pick(locale, scenario.summary)}
                </span>
              </span>
              <Accordion.Indicator />
            </Accordion.Trigger>
          </Accordion.Heading>
          <Accordion.Panel>
            <Accordion.Body>
              <dl className="grid gap-4 pb-2">
                {fields.map((field) => (
                  <div key={field} className="grid gap-x-5 gap-y-1 sm:grid-cols-[136px_1fr]">
                    <dt className="text-[15px] leading-[1.7] font-medium">
                      {pick(locale, TRUST_COPY[field])}
                    </dt>
                    <dd className="text-[15px] leading-[1.7]">
                      {pick(locale, scenario[field])}
                      {field === 'retention' && scenario.link && (
                        <Link
                          className="mt-1 inline-flex min-h-11 items-center gap-2 text-[15px] font-medium"
                          href={localizedPath(scenario.link.path, locale)}
                        >
                          {pick(locale, scenario.link.label)}
                          <span aria-hidden="true">→</span>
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
