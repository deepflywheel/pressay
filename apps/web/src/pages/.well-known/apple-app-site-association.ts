import type { APIRoute } from 'astro';

export const prerender = true;

export const GET: APIRoute = () => {
  const appId = process.env.PRESSAY_IOS_ASSOCIATED_APP_ID?.trim();
  return new Response(
    JSON.stringify({
      applinks: {
        apps: [],
        details: appId
          ? [
              {
                appIDs: [appId],
                components: [
                  {
                    '/': '/keyboard/*',
                    comment: '从 Pressay 键盘恢复语音待命',
                  },
                ],
              },
            ]
          : [],
      },
    }),
    {
      headers: {
        'Content-Type': 'application/json',
      },
    },
  );
};
