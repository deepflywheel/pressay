import { Accordion } from '@heroui/react';

import { useHydrated } from './hydrated';

export interface FaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

/**
 * Common issues on the pricing page: HeroUI Accordion default variant, causing the component to be displayed in the default layout when activated.
 * During the build phase, all Q&A are rendered (the collapsed answers remain in HTML and can be retrieved and searched within the page). They can only be expanded after the browser is activated.
 * Pre-activation issues remain disabled, clicks are not suppressed.
 */
export default function Faq({ items }: { readonly items: readonly FaqItem[] }) {
  const hydrated = useHydrated();
  return (
    <Accordion allowsMultipleExpanded isDisabled={!hydrated} data-faq>
      {items.map((item) => (
        <Accordion.Item key={item.id} id={item.id}>
          <Accordion.Heading>
            <Accordion.Trigger>
              {item.question}
              <Accordion.Indicator />
            </Accordion.Trigger>
          </Accordion.Heading>
          <Accordion.Panel>
            <Accordion.Body className="text-base leading-[1.7]">{item.answer}</Accordion.Body>
          </Accordion.Panel>
        </Accordion.Item>
      ))}
    </Accordion>
  );
}
