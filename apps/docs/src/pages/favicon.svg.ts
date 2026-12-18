import icon from '../../../../packages/assets/brand/icon/favicon.svg?raw';

export const GET = () => new Response(icon, { headers: { 'Content-Type': 'image/svg+xml' } });
