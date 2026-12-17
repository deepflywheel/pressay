import { Button, Card, CloseButton } from '@heroui/react';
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
