import { test as base } from '@playwright/test';
export { expect, type BrowserContext } from '@playwright/test';

// Intercept same-origin analytics by default so browser regression tests never write counts to any environment.
export const test = base.extend({
  context: async ({ context }, use) => {
    await context.route('**/api/v1/website-traffic', (route) => route.fulfill({ status: 204 }));
    await use(context);
  },
});
