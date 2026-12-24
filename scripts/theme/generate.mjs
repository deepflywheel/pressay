import { readFileSync, writeFileSync } from 'node:fs';

import { formatHex, parse } from 'culori';

const official = readFileSync(new URL('../../theme/discord.css', import.meta.url), 'utf8');
const [light, dark] = [
  ...official.matchAll(/\[data-design-theme="discord"\][^{]+\{([^}]+)\}/gu),
].map((match) =>
  Object.fromEntries(
    [...match[1].matchAll(/^\s*--([\w-]+):\s*(.*);$/gmu)].map(([, name, value]) => [name, value]),
  ),
);

if (
  !light?.background ||
  !dark?.background ||
  Object.keys(light).join() !== Object.keys(dark).join()
) {
  throw new Error('Discord 预设缺少浅色、深色或两套声明不一致');
}

// The native interface only reads specific color values. The radius and browser chart expressions are kept in their respective style entries.
const hexColors = (values) =>
  Object.fromEntries(
    Object.entries(values)
      .filter(([name]) => name !== 'radius' && !name.startsWith('chart-'))
      .map(([name, value]) => {
        const color = parse(value);
        if (!color) throw new Error(`无法投影 Discord 颜色 ${name}：${value}`);
        return [name, formatHex(color)];
      }),
  );

// The floating surface uses Discord's dark semantic color in any host appearance.
const overlay = {
  float: dark.surface,
  'float-foreground': dark.foreground,
  'float-wave': dark['accent-foreground'],
  'float-success': dark.success,
  'float-warning': dark.warning,
  'float-danger': dark.danger,
  'float-shadow': dark.background,
};
const lightHex = hexColors(light);
const darkHex = hexColors(dark);
const overlayHex = hexColors(overlay);
const header = '/* Generated from theme/discord.css. Run pnpm theme:generate to update. */\n';

const select = (colors, names) =>
  Object.fromEntries(
    names.map((name) => {
      if (!colors[name]) throw new Error(`Discord 预设缺少颜色：${name}`);
      return [name, colors[name]];
    }),
  );
const colorModule = (lightColors, darkColors) =>
  header +
  `export const lightColors = ${JSON.stringify(lightColors, null, 2)} as const;\n` +
  (darkColors
    ? `export const darkColors = ${JSON.stringify(darkColors, null, 2)} as const;\n`
    : '');
const background = ['background'];
const artwork = ['background', 'accent', 'surface', 'foreground', 'border', 'muted'];
const overlayCss =
  header +
  '@theme {\n' +
  Object.entries(overlay)
    .map(([name, value]) => `  --color-${name}: ${value};\n`)
    .join('') +
  '}\n';

// Keep the upstream preset intact for web and admin. Client actions invert with appearance.
const clientPalette = (colors) => ({
  ...colors,
  accent: colors.foreground,
  'accent-foreground': colors.surface,
  focus: colors.foreground,
});
const client = { light: clientPalette(light), dark: clientPalette(dark) };

const targets = {
  'apps/admin/src/discord-colors.generated.ts': colorModule(
    select(lightHex, background),
    select(darkHex, background),
  ),
  'apps/desktop/src/shared/discord-colors.generated.ts': colorModule(
    select(lightHex, background),
    select(darkHex, background),
  ),
  'apps/desktop/src/renderer/shared/discord-overlay.generated.css': overlayCss,
  'apps/mobile/src/ui/discord-colors.generated.json':
    JSON.stringify(
      {
        lightColors: { ...hexColors(client.light), ...overlayHex },
        darkColors: { ...hexColors(client.dark), ...overlayHex },
      },
      null,
      2,
    ) + '\n',
  'apps/server/src/integrations/email/discord-colors.generated.ts': colorModule(
    select(lightHex, ['background', 'surface', 'foreground', 'muted', 'border', 'default']),
  ),
  'apps/web/src/styles/discord-colors.generated.ts': colorModule(
    select(lightHex, ['background', 'foreground', 'surface', 'accent', 'surface-secondary']),
    select(darkHex, ['background', 'foreground', 'surface']),
  ),
  'apps/web/src/styles/discord-overlay.generated.css': overlayCss,
  'packages/assets/backdrops/discord-colors.generated.ts': colorModule(
    select(lightHex, background),
    select(darkHex, background),
  ),
  'scripts/artwork/discord-colors.generated.ts': colorModule(
    select(lightHex, artwork),
    select(darkHex, ['background', 'surface', 'foreground']),
  ),
  'apps/desktop/src/renderer/shared/discord-first-paint.generated.css':
    header +
    `html, body { margin: 0; height: 100%; background: ${lightHex.background}; overflow: hidden; }\n` +
    `@media (prefers-color-scheme: dark) {\n  html, body { background: ${darkHex.background}; }\n}\n`,
  'apps/mobile/src/discord.generated.css':
    header +
    '@layer theme {\n  :root {\n' +
    Object.entries(client)
      .map(
        ([scheme, values]) =>
          `    @variant ${scheme} {\n` +
          Object.entries(values)
            .filter(([name]) => !name.startsWith('chart-'))
            .map(([name, value]) => `      --${name}: ${value};\n`)
            .join('') +
          '    }\n',
      )
      .join('') +
    '  }\n}\n',
};

const [option, ...extra] = process.argv.slice(2);
if (extra.length || (option && option !== '--check')) throw new Error('只接受 --check');
const check = option === '--check';

for (const [file, expected] of Object.entries(targets)) {
  const target = new URL(`../../${file}`, import.meta.url);
  if (check) {
    if (readFileSync(target, 'utf8') !== expected) {
      throw new Error(`Discord 生成文件已过期：${file}`);
    }
  } else {
    writeFileSync(target, expected);
  }
}

const { generateNativeSources } =
  await import('../../apps/mobile/scripts/generate-native-sources.mjs');
await generateNativeSources({ check, scope: 'colors' });
