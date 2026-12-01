import colors from '../src/ui/discord-colors.generated.json' with { type: 'json' };

const { darkColors, lightColors } = colors;

/**
 * List of native projection tokens.
 *
 * The group of floating surfaces are dark objects provided by Pressay; the system's Chrome does not support them.
 * `accent` is a prominent blue color that emphasizes the inner border of the items selected by the keyboard focus ring and the switch bar, and is projected together with them.
 * `background` Provides a background area for the system bar and input method under the full-screen Android interface, integrating with the interface background color.
 */
const NATIVE_TOKENS = [
  'background',
  'float',
  'float-foreground',
  'float-success',
  'float-warning',
  'float-danger',
  'accent',
] as const;

const nativeName = (name: string): string =>
  name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

function hexChannels(value: string): readonly [number, number, number] {
  const hex = value;
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

function swiftColor(value: string): string {
  const [red, green, blue] = hexChannels(value);
  return `UIColor(red: ${red}/255, green: ${green}/255, blue: ${blue}/255, alpha: 1)`;
}

function kotlinColor(value: string): string {
  return `0xff${value.slice(1)}.toInt()`;
}

const NATIVE_HEADER =
  'Generated from the Discord preset. Run pnpm run generate:native-sources from the mobile directory to update.';

/** iOS native color projection; system Chrome color still provided by UIKit. */
export function buildNativeColorsSwift(): string {
  const definitions = NATIVE_TOKENS.map((name) => {
    const light = lightColors[name];
    const dark = darkColors[name];
    const identifier = nativeName(name);
    if (light === dark) {
      return `  static let ${identifier} = ${swiftColor(light)}`;
    }
    return [
      `  static let ${identifier} = UIColor { traits in`,
      '    traits.userInterfaceStyle == .dark',
      `      ? ${swiftColor(dark)}`,
      `      : ${swiftColor(light)}`,
      '  }',
    ].join('\n');
  });
  return `/* ${NATIVE_HEADER} */\nimport UIKit\n\nenum PressayDesignColors {\n${definitions.join('\n')}\n}\n`;
}

/**
 * Color resource for the Android startup window background: The theme's `windowBackground` references it, with the dark color covered by `values-night`.
 * Before the first frame of RN, the system draws this background first; using HeroUI `background`, start the frame with the same color as the App page, without flickering.
 */
export function buildAndroidColorResources(scheme: 'light' | 'dark'): string {
  const value = scheme === 'light' ? lightColors.background : darkColors.background;
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- ${NATIVE_HEADER} -->\n<resources>\n    <color name="pressay_background">${value}</color>\n</resources>\n`;
}

/** Android native color projection; system Chrome colors still provided by theme attributes. */
export function buildNativeColorsKotlin(): string {
  const definitions = NATIVE_TOKENS.map((name) => {
    const light = lightColors[name];
    const dark = darkColors[name];
    const identifier = nativeName(name);
    if (light === dark) {
      return `  val ${identifier}: Int = ${kotlinColor(light)}`;
    }
    return [
      `  fun ${identifier}(dark: Boolean): Int =`,
      `    if (dark) ${kotlinColor(dark)} else ${kotlinColor(light)}`,
    ].join('\n');
  });
  return `/* ${NATIVE_HEADER} */\npackage com.deepflywheel.pressay\n\nobject PressayDesignColors {\n${definitions.join('\n')}\n}\n`;
}
