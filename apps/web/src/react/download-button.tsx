import { type LinkProps } from '@heroui/react';
import { LinkButton } from './links';

/** The platform downloads the reused HeroUI link button, and the download page uses a neutral long button uniformly. */
export function DownloadButton(props: Omit<LinkProps, 'className'>) {
  return (
    <LinkButton
      {...props}
      variant="primary"
      size="lg"
      fullWidth
      className="download-platform-button"
    />
  );
}
