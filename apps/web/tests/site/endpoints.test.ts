import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GET as getAssociation,
  prerender as prerenderAssociation,
} from '../../src/pages/.well-known/apple-app-site-association';
import { GET as getRobots, prerender as prerenderRobots } from '../../src/pages/robots.txt';

afterEach(() => vi.unstubAllEnvs());

describe('生产端点', () => {
  it('robots.txt 返回可索引策略与 sitemap', async () => {
    expect(prerenderRobots).toBe(true);

    const response = await getRobots({} as never);

    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await response.text()).toBe(
      'User-agent: *\nAllow: /\nSitemap: https://pressay.ai/sitemap-index.xml\nSitemap: https://pressay.ai/docs/sitemap-index.xml\n',
    );
  });

  it('Apple Universal Link 端点返回键盘恢复边界', async () => {
    const appId = 'A1B2C3D4E5.com.example.pressay';
    vi.stubEnv('PRESSAY_IOS_ASSOCIATED_APP_ID', appId);
    expect(prerenderAssociation).toBe(true);

    const response = await getAssociation({} as never);

    expect(response.headers.get('content-type')).toBe('application/json');
    expect(await response.json()).toEqual({
      applinks: {
        apps: [],
        details: [
          {
            appIDs: [appId],
            components: [{ '/': '/keyboard/*', comment: '从 Pressay 键盘恢复语音待命' }],
          },
        ],
      },
    });
  });

  it('omits app associations when no app ID is configured', async () => {
    vi.stubEnv('PRESSAY_IOS_ASSOCIATED_APP_ID', undefined);
    const response = await getAssociation({} as never);
    expect(await response.json()).toEqual({ applinks: { apps: [], details: [] } });
  });
});
