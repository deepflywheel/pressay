import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { distDir, distHtmlFiles, readAbs, relToSrc, srcFiles } from '../support/site';

describe('品牌与版权', () => {
  // All the copy has been moved into `src/content/*.ts`. These blocklists must be scanned together with `.ts`.
  // Only scanning `.astro` is equivalent to scanning in air.
  const allSource = srcFiles().map((file) => ({ name: relToSrc(file), text: readAbs(file) }));

  it('公开联系方式只使用 Pressay 产品邮箱', () => {
    const joined = allSource.map((entry) => entry.text).join('\n');

    expect(joined).toContain('pressay@deepflywheel.com');
    expect(joined).not.toContain('support@pressay.ai');
    const companyAddresses = joined.match(/[\w.+-]+@deepflywheel\.com/giu) ?? [];
    expect([...new Set(companyAddresses)]).toEqual(['pressay@deepflywheel.com']);
  });

  it('全站不出现参考产品的品牌名', () => {
    // The replica is a product form, not a brand. Any remaining trace is a legal issue.
    // And it can easily slip in through reused copywriting—so both the source code and the multilingual output need to be scanned.
    const offenders = allSource
      .filter((entry) => /typeless/iu.test(entry.text))
      .map((entry) => entry.name);
    const inDist = distHtmlFiles()
      .filter((file) => /typeless/iu.test(readAbs(file)))
      .map((file) => path.relative(distDir, file));

    expect(offenders).toEqual([]);
    expect(inDist).toEqual([]);
  });

  it('对外链接只使用批准的域名和供应商政策 URL', () => {
    const providerPolicies = [
      'https://www.alibabacloud.com/help/en/model-studio/data-retention-policy',
      'https://docs.aws.amazon.com/bedrock/latest/userguide/abuse-detection.html',
    ];
    const offenders: string[] = [];
    for (const entry of allSource) {
      for (const match of entry.text.matchAll(/https?:\/\/([a-z0-9.-]+)(?:\/[^'"\s<>]*)?/giu)) {
        const host = (match[1] as string).toLowerCase();
        if (entry.name === 'content/legal.ts' && providerPolicies.includes(match[0])) continue;
        // Standard namespaces like schema.org are not part of our external links; store downloads are only allowed through official domain names.
        if (
          ([
            'components/home-privacy.astro',
            'components/header.astro',
            'components/home-page.astro',
          ].includes(entry.name) &&
            match[0] === 'https://github.com/deepflywheel/pressay') ||
          host.endsWith('schema.org') ||
          host.endsWith('w3.org') ||
          host === 'apps.apple.com' ||
          (entry.name === 'lib/downloads.ts' && host === 'testflight.apple.com') ||
          host === 'play.google.com' ||
          (entry.name === 'lib/google-login.ts' &&
            ['accounts.google.com', 'appleid.apple.com'].includes(host)) ||
          (entry.name === 'lib/analytics/controller.ts' && host === 'us.i.posthog.com') ||
          (entry.name === 'lib/analytics/region.ts' && host === 'cdn.delve.co') ||
          ['chatgpt.com', 'claude.ai', 'www.perplexity.ai', 'chat.deepseek.com'].includes(host)
        )
          continue;
        if (!host.endsWith('pressay.ai')) offenders.push(`${entry.name} → ${host}`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
