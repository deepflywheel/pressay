import { describe, expect, it } from 'vitest';

import {
  HOME_COMMAND,
  HOME_DEVICES,
  HOME_META,
  HOME_MODES,
  HOME_PRIVACY,
} from '../../src/content/home';
import {
  ORGANIZATION_ID,
  SEO_ENTITY,
  SEO_PUBLISHER,
  SOFTWARE_ID,
  WEBSITE_ID,
  entityLocale,
  renderJsonLd,
  sameAsLinks,
  siteStructuredData,
  softwareStructuredData,
  webPageStructuredData,
} from '../../src/lib/seo';
import { GET as getLlms, prerender as prerenderLlms } from '../../src/pages/llms.txt';
import { SITE_LOCALES } from '../../src/lib/site-locale';

describe('实体表驱动的结构化数据', () => {
  it('站点节点从实体表与发布者取名称与权威 URL', () => {
    for (const locale of SITE_LOCALES) {
      const [organization, website] = siteStructuredData(locale);
      expect(organization).toMatchObject({
        '@id': ORGANIZATION_ID,
        name: SEO_PUBLISHER.names.en.name,
      });
      expect(website).toMatchObject({
        '@id': WEBSITE_ID,
        name: SEO_ENTITY.names[entityLocale(locale)].name,
        url: `${SEO_ENTITY.origin}/`,
        publisher: { '@id': ORGANIZATION_ID },
      });
    }
  });

  it('首页三语简介都以该语言的品牌口号开头', () => {
    for (const locale of SITE_LOCALES) {
      const tagline = SEO_ENTITY.tagline[entityLocale(locale)];
      const software = softwareStructuredData(locale, HOME_META.description[locale]);
      expect(software.description.startsWith(tagline)).toBe(true);
    }
  });

  it('产品节点只在有商店或站外链接时输出 sameAs', () => {
    expect(sameAsLinks([], [])).toEqual({});
    expect(
      sameAsLinks([{ url: 'https://apps.apple.com/app/id1' }], ['https://github.com/deepflywheel']),
    ).toEqual({ sameAs: ['https://apps.apple.com/app/id1', 'https://github.com/deepflywheel'] });
    const software = softwareStructuredData('en-US', 'Press, say it. Written.');

    expect(software).toMatchObject({
      '@type': 'SoftwareApplication',
      '@id': SOFTWARE_ID,
      applicationCategory: SEO_ENTITY.category,
      operatingSystem: SEO_ENTITY.operatingSystems,
    });
    expect('sameAs' in software).toBe(SEO_ENTITY.stores.length > 0 || SEO_ENTITY.sameAs.length > 0);
  });

  it('网页节点按需挂 about，JSON-LD 序列化转义 < 防止提前闭合 script', () => {
    const base = {
      canonical: 'https://pressay.ai/en/',
      title: 'T',
      description: 'D',
      locale: 'en-US' as const,
    };

    expect(webPageStructuredData(base)).not.toHaveProperty('about');
    expect(webPageStructuredData({ ...base, about: SOFTWARE_ID })).toMatchObject({
      about: { '@id': SOFTWARE_ID },
    });
    const rendered = renderJsonLd([{ name: '</script><b>' }]);

    expect(rendered).not.toContain('</script>');
    expect(JSON.parse(rendered)).toEqual({
      '@context': 'https://schema.org',
      '@graph': [{ name: '</script><b>' }],
    });
  });
});

describe('llms.txt', () => {
  it('从实体表生成名称、三语官网与公开页清单，不含登录与账户页', async () => {
    expect(prerenderLlms).toBe(true);

    const response = await getLlms({} as never);

    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');

    const text = await response.text();

    expect(text.startsWith(`# ${SEO_ENTITY.names.en.name}\n`)).toBe(true);
    for (const homepage of Object.values(SEO_ENTITY.homepages)) expect(text).toContain(homepage);

    expect(text).toContain(SEO_PUBLISHER.origin);
    expect(text).toContain(`${SEO_ENTITY.homepages.en}/download/`);
    expect(text).not.toContain('/login/');
    expect(text).not.toContain('/account/');
  });

  it('口述、改写、两种翻译与隐私说明复用首页当前文案', async () => {
    const text = await (await getLlms({} as never)).text();
    for (const point of HOME_PRIVACY.points) {
      expect(text).toContain(`**${point.title['en-US']}** ${point.body['en-US']}`);
    }
    for (const copy of [
      HOME_META.description,
      HOME_MODES.title,
      ...HOME_MODES.cards.map((mode) => mode.body),
      HOME_DEVICES.body,
      HOME_COMMAND.createBody,
      HOME_COMMAND.editBody,
      HOME_COMMAND.fieldBody,
      HOME_COMMAND.screenBody,
      HOME_PRIVACY.openSource,
      ...HOME_PRIVACY.points.map((point) => point.body),
    ]) {
      expect(text).toContain(copy['en-US']);
    }
  });
});
