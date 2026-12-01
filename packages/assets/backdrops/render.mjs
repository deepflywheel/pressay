import { darkColors, lightColors } from './discord-colors.generated.ts';

/** Use Discord's preset light and dark background primary colors for shared materials in applications and releases. */
export const BACKDROP_VARIANTS = [
  { scheme: 'light', file: 'backdrop.webp', background: lightColors.background },
  { scheme: 'dark', file: 'backdrop-dark.webp', background: darkColors.background },
];

export function renderBackdrop(sharp, background) {
  return sharp({ create: { width: 888, height: 444, channels: 3, background } })
    .webp({ lossless: true })
    .toBuffer();
}
