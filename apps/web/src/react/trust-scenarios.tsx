import { Accordion, Link } from '@heroui/react';
import { useLayoutEffect } from 'react';

import { pick } from '../content/locale-copy';
import { TRUST_COPY, TRUST_SCENARIOS } from '../content/trust';
import { localizedPath, type SiteLocale } from '../lib/site-locale';
import { useHydrated } from './hydrated';

const fields = ['sent', 'recipient', 'retention'] as const;
const keys = TRUST_SCENARIOS.map((_, index) => String(index));
const symbols = [
  'M3 11v2m4.5-6v10M12 3v18m4.5-14v10m4.5-7v4',
  'M3 5v5h5M3 10a9 9 0 1 1 2 8m7-11v5l3 2',
  'M4 5h16M4 10h12M4 15h8M4 20h5m6 0 5-5 2 2-5 5h-2z',
  'M5 18V5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1 0-4h12M9 8h6m-6 4h4',
  'M20 14a4 4 0 0 1-4 4H9l-5 3v-4a4 4 0 0 1-1-3V8a4 4 0 0 1 4-4h9a4 4 0 0 1 4 4zM8 9h7m-7 4h4',
];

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
            <Accordion.Trigger className="items-start gap-3 sm:gap-4">
              <svg
                className="mt-0.5 shrink-0"
                viewBox="0 0 24 24"
                width="23"
                height="23"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d={symbols[index]} />
              </svg>
              <span className="flex flex-1 flex-col gap-1.5">
                <span className="text-lg font-medium tracking-tight sm:text-xl">
                  {pick(locale, scenario.title)}
                </span>
                <span className="text-[15px] leading-[1.65] font-normal text-pretty text-muted sm:text-base">
                  {pick(locale, scenario.summary)}
                </span>
              </span>
              <Accordion.Indicator />
            </Accordion.Trigger>
          </Accordion.Heading>
          <Accordion.Panel>
            <Accordion.Body className="px-0">
              <dl className="ms-[35px] grid gap-4 pb-2 sm:ms-[39px]">
                {fields.map((field) => (
                  <div
                    key={field}
                    className="grid gap-x-5 gap-y-1 sm:grid-cols-[8em_1fr] sm:[&:lang(zh)]:grid-cols-[5em_1fr]"
                  >
                    <dt className="text-[15px] leading-[1.7] font-medium">
                      {pick(locale, TRUST_COPY[field])}
                    </dt>
                    <dd className="text-[15px] leading-[1.7]">
                      {pick(locale, scenario[field])}
                      {field === 'retention' && scenario.link && (
                        <Link
                          className="mt-1 flex w-fit text-[15px]"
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
