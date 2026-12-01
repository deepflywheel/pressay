import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

async function sourceFiles(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory()
      ? sourceFiles(target)
      : entry.name.endsWith('.ts') ? [target] : [];
  }));
  return nested.flat();
}

describe('billing package architecture', () => {
  it('does not depend on product code, PostgreSQL, or product SQL', async () => {
    const files = await sourceFiles(path.resolve(import.meta.dirname, '../src'));
    const source = (
      await Promise.all(files.map((file) => readFile(file, 'utf8')))
    ).join('\n');
    expect(source).not.toMatch(/(?:from|import)\s*['"](?:[^'"]*\/products\/|@(?!deepflywheel\/))/u);
    expect(source).not.toMatch(/from ['"]pg['"]/u);
    expect(source).not.toMatch(/\bpublic\.[a-z_]+/u);
    expect(source).not.toMatch(/\b(?:client|pool|database)\.query\s*\(/u);
    expect(source).not.toMatch(
      /one_time_service_period|wechat_pay|strp_|UUID_PATTERN/iu,
    );
  });

  it('keeps provider capabilities out of the neutral root entrypoint', async () => {
    const rootSource = await readFile(
      path.resolve(import.meta.dirname, '../src/index.ts'),
      'utf8',
    );
    const root = await import('../src/index.js');
    const revenueCat = await import('../src/revenuecat.js');
    const stripe = await import('../src/adapters/stripe.js');

    expect(rootSource).not.toMatch(/revenuecat|RevenueCat/u);
    expect(Object.keys(root)).not.toContain('RevenueCatProvider');
    expect(revenueCat).toHaveProperty('RevenueCatProvider');
    expect(revenueCat).toHaveProperty('RevenueCatWebhookAdapter');
    expect(revenueCat).toHaveProperty('ingestRevenueCatWebhook');
    expect(revenueCat).toHaveProperty('convergeEntitlementActivation');
    expect(stripe).toHaveProperty('StripeBillingAdapter');
    expect(stripe).toHaveProperty('STRIPE_WEBHOOK_EVENT_TYPES');
  });
});
