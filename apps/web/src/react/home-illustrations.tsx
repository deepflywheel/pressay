import { Button, Card, CloseButton, Tabs } from '@heroui/react';
import { type ReactNode } from 'react';

/**
 * In the home page feature illustration, the interface of Pressay itself is shown: All controls of Pressay use HeroUI components.
 * Illustration is non-operable: The control is removed from the Tab sequence and hidden from accessibility technologies, serving only as a visual representation of "this looks like this"; the host interface and floating surfaces are not included.
 */

export interface NoticeCardProps {
  readonly label: string;
  readonly title: string;
  readonly body: string;
  readonly copy: string;
  /** The Pressay symbol in the upper left corner of the result window is rendered by the Brand component of Astro and passed in. */
  readonly children?: ReactNode;
}

/** Screen selection result window: HeroUI Card. The close button in the top right corner and the "Copy" button at the bottom are both HeroUI controls. */
export function NoticeCard({ label, title, body, copy, children }: NoticeCardProps) {
  return (
    <Card role="group" aria-label={label} className="translation-result">
      <Card.Header className="result-header">
        <div className="result-title">
          {children}
          <span>{title}</span>
        </div>
        <CloseButton excludeFromTabOrder aria-hidden="true" />
      </Card.Header>
      <Card.Content>
        <p>{body}</p>
      </Card.Content>
      <Card.Footer className="justify-center">
        <Button size="sm" variant="tertiary" excludeFromTabOrder aria-hidden="true">
          {copy}
        </Button>
      </Card.Footer>
    </Card>
  );
}

export interface DictionaryCardProps {
  readonly label: string;
  readonly terms: readonly string[];
  readonly all: string;
  readonly auto: string;
  readonly manual: string;
}

/** Synonymous source graphics from the desktop dictionary; drawn by the website, not referenced across apps and not running in runtime code. */
function DictionarySource({ learned }: { learned: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width="18"
      height="18"
      aria-hidden="true"
      className="dictionary-source-mark"
      fill={learned ? 'currentColor' : 'none'}
      stroke={learned ? 'none' : 'currentColor'}
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {learned ? (
        <>
          <path d="M10 6c.6 4.2 3.8 7.4 8 8-4.2.6-7.4 3.8-8 8-.6-4.2-3.8-7.4-8-8 4.2-.6 7.4-3.8 8-8Z" />
          <path d="M18.5 2c.3 1.9 1.6 3.2 3.5 3.5-1.9.3-3.2 1.6-3.5 3.5-.3-1.9-1.6-3.2-3.5-3.5 1.9-.3 3.2-1.6 3.5-3.5Z" />
        </>
      ) : (
        <>
          <path d="M20 4C13 4.3 7.6 8.4 6.5 15.5L6 18l2.5-.5C15.6 16.4 19.7 11 20 4Z" />
          <path d="M4 20 13.5 10.5" />
        </>
      )}
    </svg>
  );
}

/** Static high-fidelity illustration of the desktop content area, maintaining the actual information hierarchy and HeroUI control layout. */
export function DictionaryCard({ label, terms, all, auto, manual }: DictionaryCardProps) {
  return (
    <div className="dictionary-preview" inert aria-hidden="true">
      <div className="dictionary-toolbar">
        <Tabs selectedKey="all" className="w-fit shrink-0">
          <Tabs.ListContainer>
            <Tabs.List aria-label={label}>
              {[
                { id: 'all', label: all },
                { id: 'auto', label: auto },
                { id: 'manual', label: manual },
              ].map((item) => (
                <Tabs.Tab key={item.id} id={item.id} className="gap-1.5 whitespace-nowrap">
                  {item.id !== 'all' && <DictionarySource learned={item.id === 'auto'} />}
                  {item.label}
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
      </div>
      <div className="dictionary-preview-grid">
        {terms.map((term, index) => (
          <Card key={term} className="dictionary-row shadow-none">
            <DictionarySource learned={index % 3 !== 0} />
            <span className="dictionary-term">{term}</span>
          </Card>
        ))}
      </div>
    </div>
  );
}
