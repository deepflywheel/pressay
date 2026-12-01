import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { URL } from 'node:url';
import { expect, it } from 'vitest';

const require = createRequire(import.meta.url);

it('React Native 禁用透明度与 HeroUI 同值', () => {
  const entry = require.resolve('heroui-native/package.json');
  const source = readFileSync(join(dirname(entry), 'src', 'styles', 'variables.css'), 'utf8');
  const theme = /^@theme \{([\s\S]*?)^\}/mu.exec(source)?.[1];
  const opacity = /--opacity-disabled:\s*([^;]+);/u.exec(theme ?? '')?.[1];

  const keyboard = readFileSync(new URL('./theme.ts', import.meta.url), 'utf8');
  const keyboardOpacity = /const KEYBOARD_DISABLED_OPACITY = ([^;]+);/u.exec(keyboard)?.[1];

  expect(opacity).toBeDefined();
  expect(keyboardOpacity).toBe(opacity?.trim());
});
