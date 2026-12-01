import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'vitest';
import { sourcePattern } from '../../../../tests/support/source-matching';

export { expectSourceToContain } from '../../../../tests/support/source-matching';

export const mobileRoot = path.resolve(import.meta.dirname, '../..');

export function read(relativePath: string): string {
  return readFileSync(path.join(mobileRoot, relativePath), 'utf8');
}

/** Sequential assertion should be proven to exist on both ends to avoid -1 in `indexOf`, allowing missing code to appear as correct order. */
export function expectAppearsBefore(source: string, left: string, right: string): void {
  const leftIndex = source.search(sourcePattern(left));
  const rightIndex = source.search(sourcePattern(right));
  expect(leftIndex, `缺少顺序左端：${left}`).toBeGreaterThanOrEqual(0);
  expect(rightIndex, `缺少顺序右端：${right}`).toBeGreaterThanOrEqual(0);
  expect(leftIndex).toBeLessThan(rightIndex);
}

/**
 * The name of the disabled interface should be included in the comment explaining "why it is not used".
 * Otherwise, the access control system will consider the document as a violation. All content except for the entire line `//` and block comments should be retained.
 * Therefore, the `scheme://` literal in the code will not be accidentally deleted.
 */
export function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*\/\//.test(line))
    .join('\n');
}

export function hostIdentityM(): string {
  return read('ios/PressayKeyboard/PressayHostIdentity.m');
}

/** All source files with specified suffixes under a certain target, sorted by file name and concatenated. */
export function sourcesIn(dir: string, suffixes: string[]): string[] {
  return readdirSync(path.join(mobileRoot, dir))
    .filter((name) => suffixes.some((suffix) => name.endsWith(suffix)))
    .sort()
    .map((name) => `${dir}/${name}`);
}

/**
 * The keyboard extension is split into multiple files according to its original responsibilities.
 * The assertion of whether a piece of code exists or not in the extension refers to the entire target, not a specific file.
 * The access control for a single file becomes red every time I move, so what's monitored is no longer the behavior but the file name.
 */
export function keyboardSources(): string {
  return sourcesIn('ios/PressayKeyboard', ['.swift']).map(read).join('\n');
}

/** Unique RN keyboard surface at both ends: The interface asserts that it is the object, not the native code on either side. */
export function surfaceSources(): string {
  return [
    ...sourcesIn('src/keyboard', ['.ts', '.tsx']).filter((file) => !/\.test\.tsx?$/u.test(file)),
    'index.keyboard.js',
  ]
    .map(read)
    .join('\n');
}
