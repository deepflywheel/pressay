import { Link, buttonVariants, type ButtonVariants, type LinkProps } from '@heroui/react';

type StaticClass = { className?: string };
type LinkButtonProps = Omit<LinkProps, 'className'> & ButtonVariants & StaticClass;

/**
 * Jumping Button: HeroUI `Link` Set `buttonVariants`, which is the term used in the HeroUI documentation for "Link-shaped Buttons"
 * (The link.css file for styles has a special rule reserved as `.link.button`). `.link.button` resets the spacing to zero.
 * The default `gap-2` icon and text spacing for the back button here are consistent with HeroUI `Button`.
 */
export function LinkButton({
  variant,
  size,
  fullWidth,
  isIconOnly,
  className,
  ...props
}: LinkButtonProps) {
  return (
    <Link
      {...props}
      className={buttonVariants({
        variant,
        size,
        fullWidth,
        isIconOnly,
        className: ['gap-2', className].filter(Boolean).join(' '),
      })}
    />
  );
}

/**
 * In-line link in sentence: HeroUI `Link` default style (underline only when foregrounded or hovered), only the layout is changed to in-line. Multi-word links need to be indented in the sentence.
 * The underlined text that appears in the permanent text sections belongs only to `Typography.Prose`. This text is created by Prose itself.
 */
export function InlineLink({ className, ...props }: Omit<LinkProps, 'className'> & StaticClass) {
  return <Link {...props} className={['inline', className].filter(Boolean).join(' ')} />;
}
