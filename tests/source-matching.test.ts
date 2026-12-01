import { expect, it } from 'vitest';
import { sourcePattern } from './support/source-matching';

it('source assertions allow layout changes and still match the exact literal value', () => {
  const pattern = sourcePattern("render({ label: 'Home page', id: 'a.b' })");

  expect(pattern.test('render({\n  label: "Home page",\n  id: "a.b",\n});')).toBe(true);
  expect(pattern.test('render({ label: "Homepage", id: "a.b" });')).toBe(false);
  expect(pattern.test('render({ label: "Home page", id: "axb" });')).toBe(false);
});
