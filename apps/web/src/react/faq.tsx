import { Accordion } from '@heroui/react';

import { useHydrated } from './hydrated';

export interface FaqItem {
  readonly id: string;
  readonly question: string;
  readonly answer: string;
}

// Keep answers readable without JavaScript. Collapse only once the controls work.
export default function Faq({ items }: { readonly items: readonly FaqItem[] }) {
  const hydrated = useHydrated();
  return (
    <Accordion
      key={hydrated ? 'interactive' : 'static'}
      allowsMultipleExpanded
      defaultExpandedKeys={hydrated ? [] : items.map((item) => item.id)}
      isDisabled={!hydrated}
      data-faq
    >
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
