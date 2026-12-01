import { getContainerRenderer } from '@astrojs/react';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';

/**
 * Container used for rendering Astro templates in tests: Same React renderer as the site (HeroUI components rendered during build).
 * Any template containing the HeroUI component will fail due to a missing renderer when not registered.
 */
export async function createContainer(): Promise<AstroContainer> {
  const renderers = await loadRenderers([getContainerRenderer()]);
  return AstroContainer.create({ astroConfig: { site: 'https://pressay.ai' }, renderers });
}
