# Pressay brand assets

Use the artwork in [packages/assets/brand](../packages/assets/brand). All seven letters of the wordmark are outlines. The two strokes of A2 already form the P of Pressay. Keep the symbol and the remaining letters in a single color and preserve the shape of the final y.

| Use                                                                                | Asset                                                              | Canvas                           |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------ | -------------------------------- |
| Standalone symbol, sign-in and permissions                                         | [A2](../packages/assets/brand/logo/mark.svg)                       | 100 × 100                        |
| Left-aligned website, documentation, admin and email headers                       | [W1.6](../packages/assets/brand/logo/wordmark.svg)                 | 164 × 36                         |
| Centered wordmarks, desktop sidebar, onboarding, notifications and mobile keyboard | [W1.6 compact](../packages/assets/brand/logo/wordmark-compact.svg) | 144 × 36                         |
| macOS menu bar                                                                     | [A2 small optical size](../packages/assets/brand/logo/tray.svg)    | 16 × 16 inside an 18 pt template |
| Desktop application and installer illustrations                                    | [App icon](../packages/assets/brand/icon/app-icon.svg)             | 1024 × 1024 with a 100 px inset  |
| Browser tabs                                                                       | [Favicon](../packages/assets/brand/icon/favicon.svg)               | Full-bleed rounded plate         |

The compact file removes 20 units of trailing header space. It preserves the original outlines, scale, spacing and baseline. Assign one dimension and preserve the aspect ratio. Use the Discord foreground on each surface. Keep the system app icon plate separate from the transparent navigation artwork.

For a keyboard round trip on iOS, the native launch screen and the host display the same 82 pt app icon above the 112 × 28 pt wordmark, separated by 16 pt. The mobile home title is 24 pt high. The input method header uses an 80 × 20 pt wordmark. The tray uses a template on macOS and a 32 px icon with its own plate on Windows.

## Regenerate and verify

Update the approved source outlines in `logo/mark.svg`, `logo/tray.svg` and `logo/wordmark.svg` together. The initial path in the wordmark must match the standalone outline exactly. Run these commands from the workspace root after installing dependencies.

```sh
pnpm icons:generate
pnpm artwork:social
pnpm --filter @pressay/assets verify
pnpm exec vitest run --config config/vitest.product.config.mjs tests/brand-geometry.test.ts tests/retired-colors.test.ts
```

Run the icon generator on macOS to include all ICNS variants. It derives the compact SVG, browser icons, desktop profiles, tray images, mobile launch assets, keyboard masks and inline email PNG. The mobile keyboard uses the device foreground. The email has a text alternative for clients that block inline images. The social artwork command renders three share cards from the same wordmark. Rebuild the desktop permission illustrations and refresh affected visual baselines when the application artwork changes.

The geometry tests pin the approved masters and compare the P across exports. Review the entire wordmark at actual header and keyboard sizes before adopting a new fingerprint. Check foreground contrast in both appearances, the space between a and y, and the menu bar at both display densities.
