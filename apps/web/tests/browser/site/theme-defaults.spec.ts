import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { expect, test } from '../fixtures';

// The control group only loaded the CSS for the native buttons installed with HeroUI, and the Shadow DOM isolated the selectors and utility classes from the website.
// @apply is a tool for layout, sizing, and focus; the browser ignores it, which does not affect the color declarations used here.
const upstreamButtonCss = readFileSync(
  join(
    dirname(createRequire(import.meta.url).resolve('@heroui/styles/package.json')),
    'dist/components/button.css',
  ),
  'utf8',
);

for (const width of [390, 1440])
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`HeroUI 默认控件配色 ${width}px ${colorScheme}：普通、悬停与按下均与上游一致`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height: 900 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const path of ['/en/', '/en/login/', '/en/pricing/']) {
        await page.goto(path);
        if (path === '/en/login/')
          await expect(page.locator('.button--primary:visible').first()).toBeVisible();
        else {
          const action = page.locator('.site-ink-action:visible').first();
          await expect(action).toBeVisible();
          await expect(action).toHaveClass(/\blink\b/u);
          const [ink, paper] = await action.evaluate((node) => {
            const reference = document.createElement('span');
            reference.style.cssText = 'color:var(--foreground); background-color:var(--background)';
            node.after(reference);
            const style = getComputedStyle(reference);
            const colors = [style.color, style.backgroundColor];
            reference.remove();
            return colors;
          });
          await expect(action).toHaveCSS('background-color', ink!);
          await expect(action).toHaveCSS('color', paper!);
        }
        const failures = await page.evaluate((upstream) => {
          const host = document.createElement('div');
          document.body.append(host);
          const shadow = host.attachShadow({ mode: 'open' });
          const style = document.createElement('style');
          style.textContent = upstream;
          shadow.append(style);
          const failures: unknown[] = [];
          // Compare the product capsule against the same upstream dark preset even on a light page.
          const capsuleTheme = document.createElement('div');
          capsuleTheme.dataset.designTheme = 'discord';
          capsuleTheme.dataset.theme = 'dark';
          document.body.append(capsuleTheme);
          // Buttons on actual pages are also compared to prevent bypassing checks due to className, inline styles, or ancestor local overrides.
          const actual = [...document.querySelectorAll<HTMLElement>('.button')];
          const fixtures: HTMLElement[] = [];
          for (const variant of [
            'primary',
            'secondary',
            'tertiary',
            'ghost',
            'outline',
            'danger',
            'danger-soft',
          ]) {
            const button = document.createElement('button');
            button.className = `button button--${variant}`;
            document.body.append(button);
            fixtures.push(button);
          }
          const palette = (element: HTMLElement) => {
            const css = getComputedStyle(element);
            return [css.backgroundColor, css.color];
          };
          for (const element of [...actual, ...fixtures]) {
            const capsule = element.closest('.voice-capsule');
            if (
              capsule &&
              (capsule.getAttribute('data-design-theme') !== 'discord' ||
                capsule.getAttribute('data-theme') !== 'dark')
            )
              failures.push('Missing dark Discord capsule');
            (capsule ? capsuleTheme : document.body).append(host);
            const reference = document.createElement('button');
            reference.className = [...element.classList]
              .filter((name) => name === 'button' || name.startsWith('button--'))
              .join(' ');
            shadow.append(reference);
            for (const state of ['rest', 'hovered', 'pressed']) {
              for (const node of [element, reference]) {
                node.removeAttribute('data-hovered');
                node.removeAttribute('data-pressed');
                if (state !== 'rest') node.setAttribute(`data-${state}`, 'true');
                node.style.transition = 'none';
              }
              // Sharing the ancestor semantics with the original control, isolated only by component style overrides.
              host.style.color = getComputedStyle(element.parentElement!).color;
              const expected = palette(reference);
              const received = palette(element);
              if (JSON.stringify(received) !== JSON.stringify(expected))
                failures.push({ classes: element.className, state, expected, received });
            }
            element.removeAttribute('data-hovered');
            element.removeAttribute('data-pressed');
            reference.remove();
          }
          fixtures.forEach((node) => node.remove());
          host.remove();
          capsuleTheme.remove();
          return failures;
        }, upstreamButtonCss);
        expect(failures, path).toEqual([]);
        if (path === '/en/')
          await page.screenshot({
            path: info.outputPath(`home-${colorScheme}.png`),
            animations: 'disabled',
          });
      }
    });
  }
