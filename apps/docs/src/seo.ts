import { defineRouteMiddleware } from '@astrojs/starlight/route-data';

export const onRequest = defineRouteMiddleware((context) => {
  const { entry, head, lang, locale } = context.locals.starlightRoute;
  const url = new URL(context.url.pathname, context.site ?? context.url);
  const image = new URL(`/artwork/social/${locale || 'en'}.png`, url).href;
  const data = {
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: entry.data.title,
    description: entry.data.description,
    inLanguage: lang,
    url: url.href,
  };
  head.push(
    { tag: 'meta', attrs: { property: 'og:image', content: image } },
    {
      tag: 'script',
      attrs: { type: 'application/ld+json' },
      content: JSON.stringify(data).replaceAll('<', '\\u003c'),
    },
  );
});
