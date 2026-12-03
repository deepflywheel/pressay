import type { APIRoute } from 'astro';

export const prerender = true;

export const GET: APIRoute = () => {
  return new Response(
    'User-agent: *\nAllow: /\nSitemap: https://pressay.ai/sitemap-index.xml\nSitemap: https://pressay.ai/docs/sitemap-index.xml\n',
    { headers: { 'content-type': 'text/plain; charset=utf-8' } },
  );
};
