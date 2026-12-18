import icon from '../../../../packages/assets/brand/icon/app-icon.svg?raw';

export const GET = () => new Response(icon, { headers: { 'Content-Type': 'image/svg+xml' } });
