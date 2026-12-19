import type { ReactNode } from 'react';
import type { LinkProps } from '@heroui/react';
import { LinkButton } from './links';

/** Only the platform chooser distinguishes a file download from a store link. */
export function DownloadButton({
  children,
  actionIcon,
  ...props
}: Omit<LinkProps, 'className' | 'children'> & { actionIcon?: boolean; children: ReactNode }) {
  return (
    <LinkButton
      {...props}
      variant="outline"
      size="lg"
      fullWidth
      className="download-platform-button"
    >
      {children}
      {actionIcon && (
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path
            d={
              props.download
                ? 'M12 3v12m-5-5 5 5 5-5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3'
                : 'M6 18 18 6M7 6h11v11'
            }
          />
        </svg>
      )}
    </LinkButton>
  );
}
