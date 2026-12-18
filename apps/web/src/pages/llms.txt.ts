import type { APIRoute } from 'astro';

import { SOURCE_CODE_URL } from '../content/chrome';
import { HOME_COMMAND, HOME_DEVICES, HOME_META, HOME_MODES, HOME_PRIVACY } from '../content/home';
import { SEO_ENTITY as entity, SEO_PUBLISHER as publisher } from '../lib/seo';
import { ACCOUNT_PAGE_SLUGS, PAGE_SLUGS } from '../lib/site-pages';

export const prerender = true;

// Entity tables provide identity and address information, while the homepage presents capabilities and boundaries. No secondary product copy is maintained.
const content = `# ${entity.names.en.name}

> ${HOME_META.description['en-US']}

## Canonical sources
- Official website (English): ${entity.homepages.en}
- Official website (Simplified Chinese): ${entity.homepages['zh-hans']}
- Official website (Traditional Chinese): ${entity.homepages['zh-hant']}
- Publisher: ${publisher.names.en.name}, ${publisher.origin}

## ${HOME_MODES.title['en-US']}
${HOME_MODES.cards.map((mode) => `- ${mode.title['en-US']}: ${mode.body['en-US']}`).join('\n')}

## ${HOME_COMMAND.editTitle['en-US']}
${HOME_COMMAND.editBody['en-US']}

## ${HOME_COMMAND.fieldTitle['en-US']}
${HOME_COMMAND.fieldBody['en-US']}

## ${HOME_COMMAND.createTitle['en-US']}
${HOME_COMMAND.createBody['en-US']}

## ${HOME_COMMAND.screenTitle['en-US']}
${HOME_COMMAND.screenBody['en-US']}

## ${HOME_PRIVACY.label['en-US']}
${HOME_PRIVACY.openSource['en-US']}
- Source code: ${SOURCE_CODE_URL}
- How data flows: ${entity.homepages.en}/trust/
${HOME_PRIVACY.points.map((point) => `- **${point.title['en-US']}** ${point.body['en-US']}`).join('\n')}

## Platform scope
${HOME_DEVICES.body['en-US']}

## Availability and further reading
- Current platform availability and downloads: ${entity.homepages.en}/download/
- Public pages: ${PAGE_SLUGS.filter(
  (slug) => !(ACCOUNT_PAGE_SLUGS as readonly string[]).includes(slug),
)
  .map((slug) => `${entity.homepages.en}/${slug}/`)
  .join(', ')}

This file is a supplementary discovery aid. The localized HTML pages and their canonical metadata are the authoritative public sources.
`;

export const GET: APIRoute = () =>
  new Response(content, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
